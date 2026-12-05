import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, Linking, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import * as SecureStore from 'expo-secure-store'
import { randomUUID } from 'expo-crypto'
import { createMobileClient, detailPath, parseReturnLink } from './api.mjs'

const vault = {
  get: SecureStore.getItemAsync, remove: SecureStore.deleteItemAsync,
  set: (key,value) => SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
}
const client = createMobileClient({ origin: 'http://127.0.0.1:18981', vault, uuid: randomUUID })
const tabs = [['/products','Shop'],['/services','Services'],['/cart','Cart'],['/activity','Activity'],['/account','Account']]
const routes = Object.fromEntries(tabs)
const inr = (minor, currency = 'INR') => new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(minor / 100)
const label = value => String(value ?? '').replaceAll('_', ' ')
const formatDate = value => new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(value))

function Button({ title, onPress, quiet = false, disabled = false }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, quiet && styles.quiet, (disabled || pressed) && styles.faded]}>
    <Text style={[styles.buttonText, quiet && styles.quietText]}>{title}</Text>
  </Pressable>
}

function Field({ title, value, onChangeText, secureTextEntry = false, numeric = false, maxLength = 200 }) {
  return <View style={styles.field}><Text style={styles.fieldLabel}>{title}</Text>
    <TextInput value={value} accessibilityLabel={title} autoCapitalize="none" maxLength={maxLength}
      secureTextEntry={secureTextEntry} keyboardType={numeric ? 'number-pad' : 'default'} onChangeText={onChangeText} style={styles.input} />
  </View>
}

function Card({ title, children }) {
  return <View style={styles.card}><Text accessibilityRole="header" style={styles.heading}>{title}</Text>{children}</View>
}
const Body = ({ children }) => <Text style={styles.body}>{children}</Text>

function NoteAction({ title, onSubmit, disabled, maxQuantity }) {
  const [note, setNote] = useState('')
  const [quantity, setQuantity] = useState('1')
  const validQuantity = !maxQuantity || (/^[1-9]\d*$/.test(quantity) && Number(quantity) <= maxQuantity)
  return <View style={styles.group}>
    <Field title={title + ' reason'} value={note} onChangeText={setNote} />
    {maxQuantity ? <Field title={'Return quantity (1–' + maxQuantity + ')'} value={quantity}
      onChangeText={setQuantity} numeric maxLength={2} /> : null}
    <Button title={title} disabled={disabled || !note.trim() || !validQuantity}
      onPress={() => onSubmit(note.trim(), quantity)} quiet />
  </View>
}

function Listing({ item, send, disabled }) {
  const [quantity, setQuantity] = useState('1')
  const product = item.kind === 'product'
  return <Card title={item.name}>
    <Body>{item.description}</Body><Body>{item.partner} · {item.zone}</Body>
    {item.slot_start ? <Body>{formatDate(item.slot_start)}</Body> : null}
    <Body>{inr(item.price,item.currency)}{product ? ' per unit' : ''}</Body>
    {!item.available ? <Body>Currently unavailable</Body> : product ? <>
      <Field title="Quantity" value={quantity} onChangeText={setQuantity} numeric maxLength={2} />
      <Button title="Add to cart" disabled={disabled || !/^[1-9]\d*$/.test(quantity)}
        onPress={() => send('/product-action', { action: 'cart_item', listing: item.id, quantity })} />
    </> : item.servicePilot ?
      <Button title={'Hold appointment in ' + item.zone} disabled={disabled}
        onPress={() => send('/service-action', { action: 'reserve', slot: item.id, amount: String(item.price), zone: item.zone })} /> :
      <Button title={'Book with simulated payment in ' + item.zone} disabled={disabled}
        onPress={() => send('/checkout', { listing: item.id, expectedPrice: String(item.price), zone: item.zone })} />}
  </Card>
}

function CartLine({ row, send, disabled }) {
  const [quantity, setQuantity] = useState(String(row.quantity))
  return <Card title={row.name}>
    <Body>{inr(row.price,row.currency)} each · {row.quantity} in cart</Body>
    {row.price !== row.current_price ? <Body>New price {inr(row.current_price,row.currency)}. Update quantity to accept it.</Body> : null}
    <Field title={'Quantity for ' + row.name} value={quantity} onChangeText={setQuantity} numeric maxLength={2} />
    <View style={styles.wrap}>
      <Button title="Update quantity" disabled={disabled || !/^[1-9]\d*$/.test(quantity)}
        onPress={() => send('/product-action', { action: 'cart_item', listing: row.id, quantity })} />
      <Button title="Remove item" quiet disabled={disabled} onPress={() => send('/product-action',
        { action:'cart_item', listing:row.id, quantity:'0' })} />
    </View>
  </Card>
}

function ProductOrder({ data, send, disabled }) {
  const { order, lines, payout, timeline, cases } = data
  const act = (action, fields = {}) => send('/product-action', { action, order: order.id, ...fields })
  return <>
    <Card title="Order summary"><Body>{label(order.state)} · {order.zone}</Body><Body>{inr(order.amount,order.currency)}</Body>
      {order.state === 'held' ? <>
        <Body>Payment hold expires {formatDate(order.hold_until)}. Operations can simulate payment in the private workspace.</Body>
        <Button title="Cancel unpaid order" quiet disabled={disabled} onPress={() => act('cancel_hold')} />
      </> : null}
      {payout ? <Body>Settlement {label(payout.state)}</Body> : null}
    </Card>
    {lines.map(line => {
      const delivered = line.shipments.filter(s => s.state === 'delivered').reduce((total,s) => total+s.quantity,0)
      const returnable = delivered - line.returns.filter(r => r.state !== 'declined').reduce((total,r) => total+r.quantity,0)
      return <Card title={line.name} key={line.id}>
        <Body>{line.quantity} ordered · {delivered} delivered</Body>
        {line.shipments.map(s => <Body key={s.id}>{s.tracking} · {s.quantity} · {s.state}</Body>)}
        {line.returns.map(r => <Body key={r.id}>{r.quantity} returned · {r.state}</Body>)}
        {!payout && returnable > 0 ? <NoteAction title="Request line return" disabled={disabled} maxQuantity={returnable}
          onSubmit={(note, quantity) => act('request_return', { line: line.id, quantity, note })} /> : null}
      </Card>
    })}
    <Card title="Order support">
      {cases.map(c => <Body key={c.id}>{c.reason} · {c.state}</Body>)}
      <NoteAction title="Open support case" disabled={disabled} onSubmit={note => act('open_case', { note })} />
    </Card>
    <Card title="Order timeline">{timeline.map((e,index) => <Body key={index}>{label(e.action)}</Body>)}</Card>
  </>
}

function ServiceBooking({ data, send, disabled }) {
  const { booking, current, alternatives, hold, past, issues, extras, payout, events } = data
  const act = (action, fields = {}) => send('/service-action', { action, booking: booking.id, ...fields })
  const moving = ['pending_assignment','assigned','accepted'].includes(booking.state)
  const canRework = ['completed','no_show'].includes(booking.state) && !payout && issues.some(i => i.kind !== 'safety' && i.state === 'open')
  return <>
    <Card title={current.name}>
      <Body>{formatDate(current.start_ms)} · {booking.zone} · Visit {booking.visit}</Body>
      <Body>{label(booking.state)} · {inr(booking.amount,booking.currency)}</Body>
      {hold ? <Body>Safety hold · Awaiting trust review</Body> : null}
      {booking.state === 'held' ? <><Body>Hold expires {formatDate(booking.hold_until)}. Operations can simulate payment.</Body>
        <Button title="Cancel unpaid booking" quiet disabled={disabled} onPress={() => act('cancel_hold')} /></> : null}
      {payout ? <Body>Settlement {label(payout.state)}</Body> : null}
    </Card>
    {!hold && alternatives.length && ((moving && !past) || canRework) ? <Card title={canRework ? 'Choose a replacement visit' : 'Reschedule'}>
      {alternatives.map(s => <Button key={s.listing_id} title={formatDate(s.start_ms) + ' · ' + s.professional} quiet disabled={disabled}
        onPress={() => act(canRework ? 'accept_rework_slot' : 'reschedule', { slot: s.listing_id })} />)}
    </Card> : null}
    {extras.length > 0 ? <Card title="Quoted extras">{extras.map(item => <View style={styles.group} key={item.id}>
      <Body>{item.description} · {inr(item.amount,booking.currency)} · {item.state}</Body>
      {item.state === 'offered' && !hold ? <View style={styles.wrap}>
        <Button title={'Accept ' + inr(item.amount,booking.currency)} disabled={disabled}
          onPress={() => act('decide_extra', { extra: item.id, decision: 'accepted' })} />
        <Button title="Decline extra" quiet disabled={disabled} onPress={() => act('decide_extra', { extra: item.id, decision: 'declined' })} />
      </View> : null}
    </View>)}</Card> : null}
    <Card title="Support and safety">
      {issues.map(i => <Body key={i.id}>{label(i.kind)} · {i.state} · {i.note}</Body>)}
      <NoteAction title="Open support case" disabled={disabled} onSubmit={note => act('support', { note })} />
      {(moving || ['arrived','completed'].includes(booking.state)) ? <NoteAction title="Report a safety incident" disabled={disabled}
        onSubmit={note => act('safety', { note })} /> : null}
    </Card>
    <Card title="Visit timeline">{events.map((e,index) => <Body key={index}>{label(e.action)} · {formatDate(e.created)}</Body>)}</Card>
  </>
}

function Sandbox() {
  const [account, setAccount] = useState(null)
  const [boot, setBoot] = useState(true)
  const [actors, setActors] = useState([])
  const [accessMode, setAccessMode] = useState('')
  const [login, setLogin] = useState('')
  const [actor, setActor] = useState('')
  const [code, setCode] = useState('')
  const [path, setPath] = useState('/products')
  const [city, setCity] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [data, setData] = useState(null)
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const [alerts, setAlerts] = useState(false)
  const [returnPath, setReturnPath] = useState(null)
  const lock = useRef(false)
  const reload = () => setRefresh(value => value + 1)
  function navigate(next) {
    setData(null)
    setNotice('')
    setPath(next)
    reload()
  }

  useEffect(() => {
    let alive = true
    const receive = url => {
      const target = parseReturnLink(url)
      if (target && alive) setReturnPath(target)
    }
    Linking.getInitialURL().then(receive).catch(() => {})
    const linking = Linking.addEventListener('url', event => receive(event.url))
    const visibility = AppState.addEventListener('change', state => { if (state === 'active') reload() })
    client.restore().catch(error => { if (alive) setNotice(error.message) }).finally(() => {
      if (alive) { setAccount(client.account); setBoot(false) }
    })
    return () => { alive = false; linking.remove(); visibility.remove() }
  }, [])

  useEffect(() => {
    if (!account || !returnPath) return
    navigate(returnPath)
    setReturnPath(null)
  }, [account, returnPath])

  useEffect(() => {
    if (boot) return
    let alive = true
    setReading(true)
    const query = ['/products','/services'].includes(path) && city ? '?city=' + encodeURIComponent(city) : ''
    const read = account
      ? Promise.all([path === '/account' ? client.alertsPreference() : client.get(path + query), client.pending()])
      : client.accounts()
    read.then(result => {
      if (!alive) return
      if (account) {
        setPending(Boolean(result[1]))
        if (path === '/account') setAlerts(result[0])
        else setData({ path, value: result[0] })
      } else {
        setActors(result.actors ?? [])
        setAccessMode(result.enabled ? result.accessMode ?? 'demo' : '')
        setActor(value => value || result.actors?.[0]?.id || '')
        if (!result.enabled) setNotice('Sandbox sign-in is disabled on the server.')
      }
    }).catch(error => {
      if (alive) {
        setNotice(error.message)
        if (account && !client.account) setAccount(null)
      }
    }).finally(() => { if (alive) setReading(false) })
    return () => { alive = false }
  }, [path, city, refresh, boot, account])

  async function run(action, finish) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setNotice('')
    try {
      const result = await action()
      if (finish) finish(result)
      else {
        const next = result?.location ?? (result?.id ? detailPath('legacy', result.id) : null)
        if (next) navigate(next)
        else reload()
      }
    } catch (error) {
      setNotice(error.message)
      if (!client.account) setAccount(null)
      else {
        setPending(Boolean(await client.pending().catch(() => true)))
        if (error.status === 409) reload()
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const send = (endpoint, fields) => run(() => client.command(endpoint, fields))
  const blocked = busy || pending
  const content = data?.path === path ? data.value : null
  const detail = !Object.hasOwn(routes, path)
  const title = routes[path] ?? (path.startsWith('/listing/') ? 'Listing' : path.startsWith('/service-bookings/') ? 'Booking' : 'Order')

  return <SafeAreaView style={styles.safe}>
    <View style={styles.header}><Text accessibilityRole="header" style={styles.brand}>Get It All</Text><Text style={styles.caption}>Private sandbox</Text></View>
    {account ? <View style={styles.nav}>{tabs.map(([route,name]) => <Pressable key={route} accessibilityRole="tab"
      accessibilityState={{ selected: route === path }} onPress={() => navigate(route)} style={[styles.tab,route === path && styles.selected]}>
      <Text style={[styles.tabText,route === path && styles.selectedText]}>{name}</Text></Pressable>)}</View> : null}
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <Text accessibilityRole="header" style={styles.title}>{account ? title : 'Sign in'}</Text>
      {notice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text> : null}
      {boot || reading || busy ? <ActivityIndicator accessibilityLabel="Loading" color="#22583C" /> : null}
      {pending && account ? <Card title="Action awaiting confirmation">
        <Body>Retry reuses the same request reference so the server can confirm its outcome safely.</Body>
        <Button title="Retry saved action" disabled={busy} onPress={() => run(() => client.retry())} />
      </Card> : null}
      {!account && !boot ? <Card title={accessMode === 'account' ? 'Named account' : 'Sandbox access'}>
        {accessMode === 'account' ? <Field title="Login name" value={login} onChangeText={setLogin} maxLength={48} /> :
          <View style={styles.wrap}>{actors.map(a => <Button key={a.id} title={a.name} quiet={a.id !== actor} onPress={() => setActor(a.id)} />)}</View>}
        {accessMode ? <>
          <Field title={accessMode === 'account' ? 'Passphrase' : 'Sandbox access code'} value={code} onChangeText={setCode} secureTextEntry maxLength={256} />
          <Button title="Sign in" disabled={busy || !(accessMode === 'account' ? login.trim() : actor) || !code}
            onPress={() => run(() => client.signIn(accessMode === 'account' ? login.trim() : actor,code,accessMode), user => {
              setCode(''); setAccount(user); navigate('/products')
            })} />
        </> : null}
        <Button title="Retry connection" quiet disabled={reading} onPress={() => { setNotice(''); reload() }} />
      </Card> : null}
      {account && detail ? <Button title={path.startsWith('/listing/') ? 'Back to catalog' : 'Back to activity'} quiet
        onPress={() => navigate(path.startsWith('/listing/') ? (content?.kind === 'service' ? '/services' : '/products') : '/activity')} /> : null}
      {account && ['/products','/services'].includes(path) && content ? <>
        <View style={styles.wrap}>{content.cities.map(item => <Button key={item.id} title={item.name}
          quiet={item.id !== content.city.id} onPress={() => { if (city !== item.id) { setData(null); setCity(item.id) } }} />)}</View>
        {!content.listings.length ? <Body>No listings in this city.</Body> : null}
        {content.listings.map(item => <Card title={item.name} key={item.id}>
          <Body>{inr(item.price,item.currency)} · {item.zone} · {item.available ? 'Available' : 'Unavailable'}</Body>
          {item.slot_start ? <Body>{formatDate(item.slot_start)}</Body> : null}
          <Button title={'View ' + item.name} quiet onPress={() => navigate('/listing/' + item.id)} />
        </Card>)}
      </> : null}
      {content && path.startsWith('/listing/') ? <Listing key={path} item={content} send={send} disabled={blocked} /> : null}
      {path === '/cart' && content ? <>
        {!content.rows.length ? <Body>Your cart is empty.</Body> : null}
        {content.rows.map(row => <CartLine key={row.id} row={row} send={send} disabled={blocked} />)}
        {content.rows.length ? <Card title={'Total ' + inr(content.total,content.rows[0].currency)}>
          <Body>Delivery zone {content.rows[0].zone}</Body>
          <Button title="Reserve stock for 10 minutes" disabled={blocked} onPress={() => send('/product-action',
            { action:'hold_cart', quote:content.quote, zone:content.rows[0].zone, key:randomUUID() })} />
        </Card> : null}
      </> : null}
      {path === '/activity' && content ? <>
        {!content.items.length ? <Body>No orders or bookings yet.</Body> : null}
        {content.items.map(item => <Card key={item.kind + item.id} title={item.title}>
          <Body>{label(item.state)} · {inr(item.amount,item.currency)}</Body>
          <Button title={'View ' + item.title} quiet onPress={() => navigate(detailPath(item.kind,item.id))} />
        </Card>)}
      </> : null}
      {content && path.startsWith('/product-orders/') ? <ProductOrder key={path} data={content} send={send} disabled={blocked} /> : null}
      {content && path.startsWith('/service-bookings/') ? <ServiceBooking key={path} data={content} send={send} disabled={blocked} /> : null}
      {content && path.startsWith('/activity/') ? <Card title={content.sale.description}>
        <Body>{label(content.sale.state)} · {inr(content.sale.amount,content.sale.currency)}</Body>
        {content.timeline.map((e,index) => <Body key={index}>{label(e.action)}</Body>)}
      </Card> : null}
      {account && path === '/account' ? <Card title={account.name}>
        <View style={styles.wrap}><Body>Save preference for future notifications</Body>
          <Switch accessibilityLabel="Allow future marketplace notifications" value={alerts} disabled={busy}
            onValueChange={value => run(() => client.setAlertsPreference(value), () => setAlerts(value))} /></View>
        <Body>The sandbox stores your preference on this device. It sends no push notifications.</Body>
        <Button title="Sign out" disabled={busy} onPress={() => run(() => client.signOut(), revoked => {
          setAccount(null); setPending(false); setData(null); navigate('/products')
          if (!revoked) setNotice('Signed out on this device. The private server session expires on its own.')
        })} />
      </Card> : null}
      {account && !reading ? <Button title="Refresh" quiet onPress={() => { setNotice(''); reload() }} /> : null}
    </ScrollView>
  </SafeAreaView>
}

export default function App() {
  return <SafeAreaProvider><Sandbox /></SafeAreaProvider>
}

const styles = StyleSheet.create({
  safe: { flex:1, backgroundColor:'#F3F6F1' },
  header: { paddingHorizontal:16, paddingVertical:10, backgroundColor:'#183B2A' },
  brand: { color:'#FFFFFF', fontWeight:'700', fontSize:22 },
  caption: { color:'#D9E9D8', fontSize:13 },
  nav: { flexDirection:'row', flexWrap:'wrap', backgroundColor:'#FFFFFF', paddingHorizontal:8, borderBottomWidth:1, borderColor:'#CCD9CB' },
  tab: { paddingHorizontal:8, paddingVertical:12, minHeight:44, justifyContent:'center', borderBottomWidth:3, borderColor:'transparent' },
  selected: { borderColor:'#2D633F' },
  tabText: { fontSize:14, fontWeight:'600', color:'#334A3A' },
  selectedText: { color:'#133F27', fontWeight:'800' },
  scroll: { padding:16, gap:10, paddingBottom:32 },
  title: { fontSize:28, fontWeight:'800', color:'#142E21' },
  heading: { fontSize:17, fontWeight:'700', color:'#142E21' },
  card: { backgroundColor:'#FFFFFF', borderColor:'#CCD9CB', borderWidth:1, borderRadius:10, padding:12, gap:7 },
  group: { gap:6 },
  wrap: { flexDirection:'row', flexWrap:'wrap', alignItems:'center', gap:8 },
  body: { fontSize:15, color:'#30483A', lineHeight:22 },
  field: { gap:4 },
  fieldLabel: { fontSize:14, color:'#30483A', fontWeight:'600' },
  input: { minHeight:46, borderWidth:1, borderColor:'#728878', borderRadius:7, paddingHorizontal:10, color:'#142E21', fontSize:16 },
  button: { backgroundColor:'#24593A', borderRadius:7, minHeight:46, paddingHorizontal:12, paddingVertical:10, alignSelf:'flex-start', justifyContent:'center' },
  buttonText: { color:'#FFFFFF', fontWeight:'700', fontSize:15 },
  quiet: { backgroundColor:'#E6EFE4' },
  quietText: { color:'#183B2A' },
  faded: { opacity:0.55 },
  notice: { backgroundColor:'#FFF0D7', color:'#563B18', borderRadius:7, padding:9, fontSize:15 },
})
