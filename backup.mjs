/**
 * backup.mjs · Snapshot and restore command for the SQLite database.
 *
 * Purpose: Copy a live database online, verify integrity and foreign keys, clear sessions on restore, and print a count receipt.
 * Must never: overwrite an existing file, or restore a copy that fails its checks.
 * Dependencies: node:sqlite. Consumers: operators, tests.
 */
import { backup, DatabaseSync } from 'node:sqlite'
import { chmodSync, linkSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'

import { dirname, join, resolve } from 'node:path'

const [, , mode, source, target, ...extra] = process.argv
if (!['snapshot', 'restore'].includes(mode) || !source || !target || extra.length) {
  console.error('Usage: node backup.mjs snapshot|restore SOURCE.sqlite NEW_TARGET.sqlite')
  process.exit(2)
}

const db = new DatabaseSync(realpathSync(source), { readOnly: true })
let staging
try {
  if (db.prepare('PRAGMA user_version').get().user_version !== 1) throw new Error('Invalid source schema')
  staging = mkdtempSync(join(dirname(resolve(target)), '.getitall-backup-'))
  const candidate = join(staging, 'copy.sqlite')
  await backup(db, candidate)
  chmodSync(candidate, 0o600)
  const copy = new DatabaseSync(candidate)
  let receipt
  try {
    if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
        copy.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Database check failed')
    const hasNamedAccess = Boolean(copy.prepare("SELECT 1 FROM sqlite_schema WHERE name='named_session'").get())
    if (mode === 'restore') {
      copy.exec('DELETE FROM session')
      if (hasNamedAccess) copy.exec('DELETE FROM named_session')
    }
    receipt = {
      mode,
      integrity: 'ok',
      sales: copy.prepare('SELECT count(*) AS total FROM sale').get().total,
      audit: copy.prepare('SELECT count(*) AS total FROM audit').get().total,
      journal: copy.prepare('SELECT count(*) AS total FROM journal').get().total,
    }
    if (copy.prepare("SELECT 1 FROM sqlite_schema WHERE name='product_order'").get()) {
      receipt.product_orders = copy.prepare('SELECT count(*) AS total FROM product_order').get().total
    }
    if (copy.prepare("SELECT 1 FROM sqlite_schema WHERE name='service_booking'").get()) {
      receipt.service_bookings = copy.prepare('SELECT count(*) AS total FROM service_booking').get().total
    }
    if (copy.prepare("SELECT 1 FROM sqlite_schema WHERE name='payment'").get()) {
      receipt.payments = copy.prepare('SELECT count(*) AS total FROM payment').get().total
      receipt.migrations = copy.prepare('SELECT max(number) AS last FROM schema_migration').get().last
    }
    if (copy.prepare("SELECT 1 FROM sqlite_schema WHERE name='city_rollout'").get()) {
      receipt.managed_cities = copy.prepare('SELECT count(*) AS total FROM city_rollout').get().total
    }
  } finally {
    copy.close()
  }
  linkSync(candidate, target)
  console.log(JSON.stringify(receipt))
} finally {
  db.close()
  if (staging) rmSync(staging, { recursive: true, force: true })
}
