/**
 * dashboard-pages.mjs · HTML for the role dashboards.
 *
 * Purpose: Render dashboard read models.
 * Must never: decide permissions or write data.
 * Dependencies: helpers from app.mjs. Consumers: app.mjs.
 */
export const dashboardTitles = {
  admin: 'Main Admin',
  distributor: 'Product Distributor',
  provider: 'Service Provider',
  customer: 'Customer Dashboard',
}

const cityModes = { closed:'Closed', invite:'Invite only', open:'Open to scoped sandbox customers', paused:'Paused' }
const status = value => String(value ?? '').replaceAll('_',' ')

export function dashboardPages({ escape, form, money, date }) {
  const section = (title, content) => `<section class="dash-section"><h2>${title}</h2>${content}</section>`
  const links = items => items.length ? `<div class="links dash-links">${items.map(([href,label]) =>
    `<a href="${escape(href)}">${escape(label)}</a>`).join('')}</div>` : ''
  const summary = items => `<dl class="dash-summary">${items.map(([label,count]) =>
    `<div><dt>${escape(label)}</dt><dd>${count}</dd></div>`).join('')}</dl>`
  const list = (rows, empty) => rows.length ? `<ul class="dash-list">${rows.map(row => `<li>${row}</li>`).join('')}</ul>` : `<p>${empty}</p>`
  const input = (label,name,value = '',max = 100) => `<label>${label}<input name="${name}" value="${escape(value)}" maxlength="${max}" required></label>`
  const select = (label,name,choices,value) => `<label>${label}<select name="${name}">${choices.map(([option,caption]) =>
    `<option value="${escape(option)}"${option === value ? ' selected' : ''}>${escape(caption)}</option>`).join('')}</select></label>`
  const toggle = (label,name,value) => select(label,name,[['1','Enabled'],['0','Disabled']],String(value))

  function queue(rows, empty, withMoney = true) {
    return list(rows.map(row => `<div><a href="${escape(row.href)}">${escape(row.title || 'Order')} · ${escape(row.id.slice(0,8))}</a>
      <p>${escape(row.city)}${row.start_ms ? ' · ' + date(row.start_ms) : ''}${withMoney ? ' · ' + money(row.amount,row.currency) : ''}</p></div>
      <div class="dash-state"><strong>${escape(status(row.state))}</strong>
      ${row.safety ? '<p>Safety hold</p>' : ''}${row.issues ? `<p>${row.issues} open cases</p>` : ''}
      ${row.returns ? `<p>${row.returns} open returns</p>` : ''}${row.payout ? `<p>Payout ${escape(status(row.payout))}</p>` : ''}</div>`),empty)
  }

  function cityPolicy(session,p) {
    const command = (action,label,controls='',fields={}) =>
      form('/rollout-action',session,controls,label,{ action, city:p.city_id, ...fields })
    const off = ['closed','paused'].includes(p.mode)
    const fields = p.canOperate && off
      ? command('save_policy','Save city policy',
        input('Coverage zone','zone',p.zone,70) + toggle('Product intake','products',p.products) + toggle('Service intake','services',p.services) +
        select('Support owner','owner',p.operators.map(a => [a.id,a.name]),p.support_owner) +
        input('Support hours','hours',p.support_hours) + input('Preflight rehearsal reference','evidence',p.evidence,250), { version:p.policy_version }) : ''
    const roster = p.canOperate ? list(p.customers.map(customer => `<div><strong>${escape(customer.name)}</strong>
      <p>${customer.invited ? 'Invited' : 'Not invited'}</p></div>${command(customer.invited ? 'remove_invite' : 'invite_customer',
      customer.invited ? 'Remove invite' : 'Invite customer','',{ customer:customer.id })}`), 'No customers in scope.') : ''
    const actions = [
      p.canOperate && !p.requested_mode && p.mode !== 'open'
        ? command('request_rollout', p.mode === 'invite' ? 'Request wider sandbox intake' : 'Request invite-only intake') : '',
      p.requested_mode && p.canApprove ? command('approve_rollout','Approve ' + (p.requested_mode === 'invite' ? 'invite-only intake' : 'wider sandbox intake')) : '',
      p.canOperate && p.mode === 'invite' ? command('invite_rehearsal','Record completed invite rehearsal',input('Rehearsal reference','note','',250)) : '',
      p.canOperate && (!off || p.requested_mode) ? command('pause','Pause intake',input('Pause reason','note','',250)) : '',
    ].join('')
    const history = list(p.history.map(e => `<div><strong>${escape(status(e.action))}</strong>
      <p>${escape(e.name)} · Policy v${e.policy_version} · ${escape(e.created_at)} UTC</p></div><p>${escape(e.action === 'save_policy' ? 'Coverage, categories and support policy updated' : e.detail)}</p>`),
    'No rollout changes recorded yet.')
    return section(p.name + ' rollout',`<p><strong>${escape(cityModes[p.mode])}</strong> · Policy v${p.policy_version}
      · ${escape(p.zone)} · ${escape(p.currency)}</p><p>Support ${escape(p.support_hours)}</p>
      ${p.requested_mode ? `<p role="status">Awaiting approval for ${escape(status(p.requested_mode))} intake</p>` : ''}
      <h3>Readiness checklist</h3><ul class="checks">${p.checks.map(item => `<li><b>${item.passed ? 'Ready' : 'Pending'}</b> · ${escape(item.label)}</li>`).join('')}</ul>
      ${fields}${actions}${roster ? '<h3>Invite cohort</h3>' + roster : ''}<h3>Policy history</h3>${history}`)
  }

  function admin(session,data) {
    const { duties, product, services, legacy, approvals, rollouts, displayedCities } = data
    const combined = [...product,...services]
    const finance = duties.includes('finance')
    const trust = duties.includes('trust')
    const cityControls = displayedCities.filter(c => c.canOperate && !c.managed).map(c => `<li><div><strong>${escape(c.name)}</strong>
      <p>${c.enabled ? 'Open' : 'Paused'}</p></div>${form('/city',session,'',c.enabled ? 'Pause new intake' : 'Open sandbox intake',
      { city:c.id, enabled:c.enabled ? '0' : '1', dashboard:'1' })}</li>`).join('')
    return links([
      ...(duties.includes('operator') || finance ? [['/product-desk','Product operations']] : []),
      ...(duties.includes('operator') || finance || trust ? [['/service-desk',trust && !finance && !duties.includes('operator') ? 'Safety queue' : 'Service operations']] : []),
    ]) + summary([['Visible product orders',product.length],['Visible service bookings',services.length],['Pending partner reviews',approvals.length]]) +
      (approvals.length ? section('Partner approvals',list(approvals.map(row =>
        `<a href="${escape(row.href)}">${escape(row.name)}</a><p>${escape(row.kind)} · ${escape(row.city)}</p>`), 'No reviews awaiting action.')) : '') +
      section('Exceptions',queue(combined.filter(row => row.issues || row.returns || row.safety || row.payout === 'mismatch'),
        'No open exceptions in this view.', !trust || finance || duties.includes('operator'))) +
      section('Product operations queue',queue(product,'No product orders in scope.')) +
      section('Service operations queue',queue(services,'No service bookings in scope.', !trust || finance || duties.includes('operator'))) +
      rollouts.map(policy => cityPolicy(session,policy)).join('') +
      (cityControls ? section('Existing city controls','<ul class="dash-list">' + cityControls + '</ul>') : '') +
      (legacy.length ? section('Earlier transactions',queue(legacy,'No earlier transactions.')) : '')
  }

  function distributor(data) {
    const { product, inventory, legacy } = data
    return links([['/product-desk','Manage listings, stock and fulfillment']]) +
      summary([['Visible product orders',product.length],['Visible listings',inventory.length],['Open returns',product.reduce((sum,row) => sum+row.returns,0)]]) +
      section('Inventory',list(inventory.map(row => `<div><strong>${escape(row.name)}</strong><p>${escape(row.city)} ·
        ${row.published ? 'Published' : 'Hidden'}</p></div><p>${row.units} available</p>`),'No product listings in this scope.')) +
      section('Orders, returns and payouts',queue(product,'No product orders in this scope.')) +
      (legacy.length ? section('Earlier orders',queue(legacy,'No earlier orders.')) : '')
  }

  function provider(data) {
    const { services, upcoming, legacy } = data
    return links([['/service-desk','Manage provider profile and availability']]) +
      summary([['Visible assigned visits',services.length],['Visible upcoming slots',upcoming.length],['Safety holds',services.filter(row => row.safety).length]]) +
      section('Assigned visits',queue(services,'No visits are assigned to you in this scope.')) +
      section('Upcoming availability',list(upcoming.map(row => `<div><strong>${escape(row.name)}</strong>
        <p>${escape(row.city)} · ${date(row.start_ms)}</p></div><p>${row.units ? 'Available' : 'Reserved'}</p>`),
      'No upcoming availability. Use the service workspace to publish a slot.')) +
      (legacy.length ? section('Earlier visits',queue(legacy,'No earlier visits.')) : '')
  }

  function customer(data) {
    const query = data.city ? '?city=' + encodeURIComponent(data.city) : ''
    return links([['/products'+query,'Shop products'],['/services'+query,'Book services'],['/cart','Open cart']]) +
      section('Your product orders',queue(data.product,'You have no product orders in this view.')) +
      section('Your service bookings',queue(data.services,'You have no service bookings in this view.')) +
      (data.legacy.length ? section('Earlier activity',queue(data.legacy,'No earlier activity.')) : '')
  }

  return {
    chooser: choices => links(choices.map(key => ['/dashboard/'+key,dashboardTitles[key]])),
    render(session,data,choices) {
      const { persona, city, cities } = data
      const switches = choices.length > 1 ? links(choices.filter(key => key !== persona).map(key => ['/dashboard/'+key,dashboardTitles[key]])) : ''
      const filter = cities.length > 1 ? `<form method="get" action="/dashboard/${persona}">
        ${select('City','city',[['','All my cities'],...cities.map(c => [c.id,c.name])],city)}<button>Apply filter</button></form>` : ''
      const content = persona === 'admin' ? admin(session,data) : { distributor,provider,customer }[persona](data)
      return '<div class="dashboard">' + switches + filter + content + form('/sign-out',session,'','Sign out') + '</div>'
    },
  }
}
