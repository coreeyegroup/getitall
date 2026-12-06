/**
 * service-pages.mjs · HTML for the service workspace and booking pages.
 *
 * Purpose: Render forms that post idempotent service commands.
 * Must never: decide permissions (service-pilot.mjs enforces).
 * Dependencies: helpers from app.mjs. Consumers: app.mjs.
 */
import { randomUUID } from 'node:crypto'

const moving = ['pending_assignment','assigned','accepted']
const words = key => key.replaceAll('_', ' ')

export function servicePages({ escape, form, money, date }) {
  const command = (session, action, label, controls, fields = {}) =>
    form('/service-action', session, controls, label, { action, commandId: randomUUID(), ...fields })
  const input = (label, name, value = '', type = 'text') =>
    `<label>${label}<input name="${name}" value="${escape(value)}" type="${type}" required></label>`
  const select = (label, name, values) => `<label>${label}<select name="${name}" required><option value="">Choose</option>
    ${values.map(([value, caption]) => `<option value="${escape(value)}">${escape(caption)}</option>`).join('')}</select></label>`
  const slotSelect = values => select('Appointment', 'slot', values.map(s => [s.listing_id, date(s.start_ms) + ' · ' + s.professional]))

  function desk(session, record) {
    const reviews = record.reviews.map(r => {
      const fields = { city: r.city_id, org: r.org_id, provider: r.actor_id }
      const own = r.actor_id === session.actor_id
      const packages = record.packages.filter(p => p.city_id === r.city_id && p.org_id === r.org_id)
      return `<li><h2>${escape(r.name)}</h2><p>${escape(r.city_id)} · ${escape(words(r.state))}</p>
        ${r.note ? `<p>${escape(r.note)}</p>` : ''}
        ${own && ['draft','declined'].includes(r.state) ? '<p>Before approval, complete <a href="/partner">business verification</a> (PAN, GST, bank account, documents).</p>' + command(session, 'apply_provider', 'Submit provider profile', input('Synthetic qualification summary', 'note'), fields) : ''}
        ${r.can_review && r.state === 'submitted' ? command(session, 'review_provider', 'Review provider',
          select('Decision', 'decision', [['approved','Approve'],['declined','Decline']]), fields) : ''}
        ${own && r.state === 'approved' ? command(session, 'publish_package', 'Create package',
          input('Package name','name') + input('Description','note') +
          select('Service category','category',(record.categories ?? []).map(c => [c.id, c.path])) + input('Price in paise','price','','number') +
          input('Duration in minutes','minutes','60','number'), fields) : ''}
        ${own && r.state === 'approved' && packages.length ? command(session, 'publish_slot', 'Publish availability',
          select('Service package','package',packages.map(p => [p.id,p.name])) + input('Start time (India)','start','','datetime-local'), fields) : ''}
        ${own && r.state === 'approved' ? command(session, 'publish_window', 'Publish working window',
          input('From (India time)','start','','datetime-local') + input('To (India time)','end','','datetime-local'), fields) : ''}</li>`
    }).join('')
    const slots = record.slots.map(s => `<li>${escape(s.name)} · ${date(s.start_ms)} · ${s.units ? 'Open' : 'Reserved'}
      ${s.units ? command(session, 'withdraw_slot', 'Withdraw open slot', '', { city: s.city_id, org: s.org_id, slot: s.listing_id }) : ''}</li>`).join('')
    const bookings = record.bookings.map(b => `<li><a href="/service-bookings/${escape(b.id)}">${escape(b.name)} · ${escape(b.id.slice(0,8))}</a>
      · ${date(b.start_ms)} · ${escape(words(b.state))}${b.safety_hold ? ' · Safety hold' : ''}</li>`).join('')
    const windows = (record.windows ?? []).map(w => `<li>${date(w.start_ms)} to ${date(w.end_ms)}
      ${command(session, 'withdraw_window', 'Withdraw window', '', { city: w.city_id, org: w.org_id, window: w.id })}</li>`).join('')
    return `<section><h2>Appointments</h2>${bookings ? '<ul>' + bookings + '</ul>' : '<p>No service bookings in your scope.</p>'}</section>
      ${reviews ? '<section><h2>Provider profiles and packages</h2><ul class="cards">' + reviews + '</ul></section>' : ''}
      ${windows ? '<section><h2>My working windows</h2><p>Customers can book any open time inside these windows.</p><ul>' + windows + '</ul></section>' : ''}
      ${slots ? '<section><h2>My appointments and single slots</h2><ul>' + slots + '</ul></section>' : ''}`
  }

  // One line per visit (DEC-16): who, when, and whether they were on time.
  function visitList(visits) {
    if (!visits.length) return ''
    const step = (label, at) => at ? ` · ${label} ${date(at)}` : ''
    return `<section><h2>Visits</h2><ol>${visits.map(v => `<li>Visit ${v.visit} · ${escape(words(v.state))} · ${date(v.start_ms)}
      ${v.provider_id ? ' · ' + escape(v.provider_id) : ''}${step('assigned', v.assigned_ms)}${step('accepted', v.accepted_ms)}${step('arrived', v.arrived_ms)}
      ${step('finished', v.finished_ms)}${v.late ? ' · <strong>late</strong>' : ''}</li>`).join('')}</ol></section>`
  }

  // Package page: open times from providers' windows and published slots.
  function packagePage(session, pkg) {
    if (!pkg.times.length) return '<p>No open times in the next two weeks.</p>'
    const choices = pkg.times.map(item => [item.slot ? 'slot:' + item.slot : 'time:' + item.start_ms, date(item.start_ms, pkg.timezone)])
    return `<p class="intro">${escape(pkg.description)}</p><dl><dt>Partner</dt><dd>${escape(pkg.partner)}</dd>
      <dt>Duration</dt><dd>${pkg.minutes} minutes</dd><dt>Total</dt><dd>${money(pkg.price, pkg.currency)}</dd>
      <dt>Coverage</dt><dd>${escape(pkg.zone)}</dd></dl>
      ${session ? form('/service-action', session, select('Start time', 'choice', choices) + select('Service zone', 'zone', [[pkg.zone, pkg.zone]]),
        'Hold appointment for 10 minutes', { action: 'reserve_choice', commandId: randomUUID(), package: pkg.id, amount: pkg.price })
        : '<p><a href="/sign-in">Sign in to book</a></p>'}`
  }

  function bookingPage(session, record) {
    const { booking: b, roles, current, alternatives, issues, extras, payout, journal, reports, events, hold, past, reworkSlot } = record
    const act = (action, label, controls = '', fields = {}) => command(session, action, label, controls, { booking: b.id, ...fields })
    const paymentFields = amount => ({ reference: randomUUID(), amount, currency: b.currency })
    const choices = alternatives.filter(s => s.listing_id !== b.slot_id)
    const sameTime = choices.filter(s => s.start_ms === current.start_ms && s.provider_id !== current.provider_id)
    const supportIssue = issues.some(item => item.kind !== 'safety')
    const returnedWork = ['completed','no_show'].includes(b.state) && !payout && supportIssue
    const operator = roles.operator && !hold ? [
      ['held','expired','cancelled'].includes(b.state) ? act('capture_payment', 'Simulate booking payment', '', paymentFields(b.amount)) : '',
      b.state === 'pending_assignment' && !past ? act('assign', 'Assign slot provider') : '',
      moving.includes(b.state) && !past && sameTime.length ? act('reassign', 'Reassign at the same time', slotSelect(sameTime)) : '',
      moving.includes(b.state) && past ? act('no_show', 'Record a no-show', select('Absent party','decision',[['customer','Customer'],['provider','Provider']]) + input('Incident summary','note')) : '',
      returnedWork && reworkSlot && choices.some(s => s.listing_id === reworkSlot) ? act('rework', 'Schedule consented rework', '', { slot: reworkSlot }) : '',
    ].join('') : ''
    const buyer = roles.customer && !hold ? [
      b.state === 'held' ? act('cancel_hold', 'Cancel unpaid hold') : '',
      moving.includes(b.state) && !past && choices.length ? act('reschedule', 'Reschedule', slotSelect(choices)) : '',
      returnedWork && choices.length ? act('accept_rework_slot', 'Choose replacement slot', slotSelect(choices)) : '',
    ].join('') : ''
    const provider = roles.provider && !hold ? [
      b.state === 'assigned' ? act('accept', 'Accept assignment') + act('decline', 'Decline assignment') : '',
      b.state === 'accepted' ? act('arrive', 'Record arrival') : '',
      b.state === 'arrived' ? act('complete', 'Complete visit', input('Restricted synthetic completion note','note')) +
        act('quote_extra', 'Quote an extra', input('Extra scope','note') + input('Price in paise','amount','','number')) : '',
    ].join('') : ''
    const actions = operator + buyer + provider
    const addSafety = (roles.customer || roles.provider) && [...moving,'arrived','completed'].includes(b.state)
    const issueList = issues.map(item => `<li>${escape(item.kind)} · ${escape(item.state)} · ${escape(item.note)}
      ${item.state === 'open' && (item.kind === 'safety' ? roles.trust : roles.operator) ?
        act('resolve_issue', 'Resolve issue', input('Resolution','note'), { issue: item.id }) : ''}</li>`).join('')
    const extrasList = extras.map(item => `<li>${escape(item.description)} · ${money(item.amount,b.currency)} · ${escape(item.state)}
      ${roles.customer && !hold && item.state === 'offered' ? act('decide_extra', 'Confirm extra decision',
        select('Decision','decision',[['accepted','Accept cost'],['declined','Decline extra']]), { extra: item.id }) : ''}
      ${roles.operator && !hold && item.state === 'accepted' ? act('capture_payment', 'Simulate extra payment', '',
        { ...paymentFields(item.amount), extra: item.id }) : ''}</li>`).join('')
    let finance = ''
    if (roles.finance && !hold) {
      if (returnedWork) finance += act('refund_service', 'Refund service in sandbox')
      if (!payout && b.state === 'completed') finance += act('prepare_payout', 'Prepare provider payout')
      if (payout?.state === 'prepared' && payout.maker !== session.actor_id) finance += act('approve_payout', 'Approve provider payout')
      if (payout && ['submitted','mismatch'].includes(payout.state)) finance += act('reconcile_payout', 'Compare payout report',
        input('Reported reference','reference') + input('Reported amount in paise','amount','','number') + input('Currency','currency',b.currency))
      if (payout && payout.maker !== session.actor_id && ['submitted','mismatch','reconciled'].includes(payout.state)) {
        finance += act('reverse_payout', 'Reverse simulated payout', input('Reversed payout reference','reference'))
      }
    }
    const financeDetail = payout?.reference ? `<p>Expected report: ${escape(payout.reference)} · ${payout.amount} paise · ${escape(b.currency)}</p>` : ''
    const reportRows = reports.map(r => `<li>${escape(r.reference)} · ${r.amount} paise · ${escape(r.currency)} · ${r.matched ? 'Matched' : 'Mismatch'}</li>`).join('')
    const ledger = journal.map(j => `<li>${escape(j.operation)} · ${escape(j.debit)} → ${escape(j.credit)} · ${money(j.amount,b.currency)}</li>`).join('')
    const timeline = events.map(e => `<li>${escape(words(e.action))} · ${date(e.created)}${e.action === 'complete' && e.detail ? ' · ' + escape(e.detail) : ''}</li>`).join('')
    return `<p><strong>${escape(words(b.state))}</strong> · ${escape(b.zone)} · ${date(current.start_ms)} · ${money(b.amount,b.currency)} · Visit ${b.visit}</p>
      ${hold ? '<p role="status"><strong>Safety hold</strong> · Awaiting trust review</p>' : ''}
      ${b.state === 'held' ? `<p>Payment hold expires ${date(b.hold_until)}.</p>` : ''}${actions}
      ${extrasList ? '<section><h2>Quoted extras</h2><ul>' + extrasList + '</ul></section>' : ''}
      ${issueList || roles.customer || addSafety ? `<section><h2>Support and safety</h2>${issueList ? '<ul>' + issueList + '</ul>' : ''}
        ${roles.customer ? act('support', 'Open support case', input('Issue','note')) : ''}
        ${addSafety ? act('safety', 'Report a restricted safety incident', input('Synthetic safety note','note')) : ''}</section>` : ''}
      ${payout || finance || ledger ? `<section><h2>Settlement</h2>${payout ? `<p>${escape(words(payout.state))}</p>` : ''}
        ${financeDetail}${finance}${reportRows ? '<ul>' + reportRows + '</ul>' : ''}${ledger ? '<ul>' + ledger + '</ul>' : ''}</section>` : ''}
      ${visitList(record.visits ?? [], b.currency)}
      <section><h2>Booking history</h2><ol>${timeline}</ol></section>`
  }

  return {
    desk, bookingPage, packagePage,
    reserve: (session, listing) => command(session, 'reserve', 'Hold appointment for 10 minutes',
      select('Service zone', 'zone', [[listing.zone, listing.zone]]), { slot: listing.id, amount: listing.price }),
  }
}
