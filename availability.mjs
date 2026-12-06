/**
 * availability.mjs · Provider working windows and the bookable times customers choose from.
 *
 * Why: up to 0.10.x every bookable time was a listing row that a provider published one by one (gap G-04), so the
 *   customer browse page was a list of individual slots and a provider had to publish each hour separately.
 * Purpose: a provider publishes a working window (for example 09:00–13:00 on a day); customers choose a service
 *   package and then a start time inside any approved provider's window. The appointment (a service_slot with its
 *   listing row, which older releases and the booking flow still need) is created only when a customer books.
 * Responsibilities: publish_window and withdraw_window; computing open times per package (30-minute grid, no overlap
 *   with the provider's other appointments or older-release bookings); creating the appointment for reserve_time.
 * Must never: take money, hold stock or create a booking (service-pilot.mjs does, in the same transaction); offer a
 *   time for a provider who is not approved and granted in that city and organisation; offer a time in the past.
 * Dependencies: store helpers. Consumers: service-pilot.mjs, store.mjs, app.mjs.
 * Position: domain module "availability".
 */
import { randomUUID } from 'node:crypto'

const minute = 60000
const STEP = 30 * minute
const HORIZON = 14 * 86400000
// Local time "YYYY-MM-DDTHH:MM" in India Standard Time (pilot cities). Same rule as publish_slot.
const parseLocal = (value, fail) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value ?? '')) fail(400, 'Enter a local date and time.')
  const ms = Date.parse(value + ':00+05:30')
  if (!Number.isFinite(ms) || new Date(ms + 19800000).toISOString().slice(0, 16) !== value) fail(400, 'Enter a valid local date and time.')
  return ms
}

export function createAvailability({ get, all, run, fail, now, has }) {
  const busy = (provider, start, end) => get(`SELECT 1 FROM service_slot s JOIN listing l ON l.id=s.listing_id
      WHERE s.provider_id=? AND s.active=1 AND s.start_ms<? AND s.end_ms>?
      UNION ALL SELECT 1 FROM sale WHERE kind='service' AND assignee=? AND state IN ('assigned','accepted','arrived')
      AND unixepoch(slot_start)*1000<? AND unixepoch(slot_end)*1000>?`, provider, end, start, provider, end, start)

  function publish(actor, { city, org, start, end }) {
    const from = parseLocal(start, fail)
    const to = parseLocal(end, fail)
    if (to <= from || to - from > 86400000) fail(400, 'A window ends after it starts and lasts at most 24 hours.')
    if (from <= now() || from > now() + 90 * 86400000) fail(400, 'Choose a future window within 90 days.')
    if (get("SELECT 1 FROM service_availability WHERE provider_id=? AND state='active' AND start_ms<? AND end_ms>?", actor, to, from)) {
      fail(409, 'This window overlaps one you already published.')
    }
    const id = randomUUID()
    run("INSERT INTO service_availability VALUES (?,?,?,?,?,?,'active',?)", id, actor, city, org, from, to, now())
    return id
  }

  function withdraw(actor, { window }) {
    if (!run("UPDATE service_availability SET state='withdrawn' WHERE id=? AND provider_id=? AND state='active'", window ?? '', actor).changes) {
      fail(404, 'Active window not found.')
    }
  }

  const windows = actor => all(`SELECT * FROM service_availability WHERE provider_id=? AND state='active' AND end_ms>?
    ORDER BY start_ms LIMIT 100`, actor, now())

  // Approved, granted providers of the package's organisation with an active window covering [start, end).
  const coveringProviders = (pkg, start, end) => all(`SELECT DISTINCT w.provider_id FROM service_availability w
    JOIN service_provider_review r ON r.actor_id=w.provider_id AND r.city_id=w.city_id AND r.org_id=w.org_id AND r.state='approved'
    JOIN grant_scope g ON g.actor_id=w.provider_id AND g.role='provider' AND g.city_id=w.city_id AND g.org_id=w.org_id
    WHERE w.city_id=? AND w.org_id=? AND w.state='active' AND w.start_ms<=? AND w.end_ms>=? ORDER BY w.provider_id`,
  pkg.city_id, pkg.org_id, start, end).map(row => row.provider_id)

  // Open start times for a package, earliest first. The first is at least one grid step from now.
  function times(pkg, limit = 40) {
    const length = pkg.minutes * minute
    const earliest = Math.ceil((now() + STEP) / STEP) * STEP
    const found = new Map()
    const rows = all(`SELECT w.* FROM service_availability w
      JOIN service_provider_review r ON r.actor_id=w.provider_id AND r.city_id=w.city_id AND r.org_id=w.org_id AND r.state='approved'
      JOIN grant_scope g ON g.actor_id=w.provider_id AND g.role='provider' AND g.city_id=w.city_id AND g.org_id=w.org_id
      WHERE w.city_id=? AND w.org_id=? AND w.state='active' AND w.end_ms>? AND w.start_ms<? ORDER BY w.start_ms`,
    pkg.city_id, pkg.org_id, earliest, now() + HORIZON)
    for (const window of rows) {
      // Windows may start off the grid (for example 09:15): begin at the next grid point inside the window.
      for (let start = Math.ceil(Math.max(window.start_ms, earliest) / STEP) * STEP; start + length <= window.end_ms; start += STEP) {
        if (found.has(start)) continue
        if (!busy(window.provider_id, start, start + length)) found.set(start, true)
      }
    }
    return [...found.keys()].sort((a, b) => a - b).slice(0, limit)
  }

  // Create the appointment for a chosen time; returns the new slot's listing id for the normal reserve flow.
  function materialise(pkg, startValue) {
    const start = Number(startValue)
    if (!/^\d{1,15}$/.test(startValue ?? '') || start % STEP || start <= now() || start > now() + HORIZON) fail(400, 'Choose one of the offered times.')
    const end = start + pkg.minutes * minute
    const provider = coveringProviders(pkg, start, end).find(candidate => !busy(candidate, start, end))
    if (!provider) fail(409, 'That time has just been taken. Choose another time.')
    const id = randomUUID()
    run("INSERT INTO listing VALUES (?,'service',?,?,?,?,?,1,0,?,?)", id, pkg.city_id, pkg.org_id, pkg.name, pkg.description,
      pkg.price, new Date(start).toISOString(), new Date(end).toISOString())
    run('INSERT INTO service_slot(listing_id,package_id,provider_id,start_ms,end_ms) VALUES (?,?,?,?,?)', id, pkg.id, provider, start, end)
    return id
  }

  return { publish, withdraw, windows, times, materialise, parseLocal }
}
