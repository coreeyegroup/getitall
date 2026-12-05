/**
 * migrate.mjs · Ordered, recorded database migrations.
 *
 * Why: releases up to 0.8.0 applied schema files by checking whether a table existed. That works for a handful of
 *   files but cannot tell which file ran, in which order, or whether a file changed after it ran.
 * Purpose: apply db/NNN-name.sql files from 007 upward exactly once, in order, inside the caller's transaction, and
 *   record number, name and SHA-256 in schema_migration. Files 001–006 keep their original existence checks (they
 *   run first, in store.mjs) and are recorded here as the baseline.
 * Must never: change PRAGMA user_version (an older release refuses any value other than 1, and deploy.sh may roll back
 *   to it, DEC-4); apply a file out of order; silently accept a recorded migration whose file content changed.
 * Dependencies: node:fs, node:crypto. Consumers: store.mjs (at startup), migrate.test.mjs, ops/release-check.mjs.
 * Position: infrastructure layer, below every domain module.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'

const directory = new URL('./db/', import.meta.url)
const pattern = /^(\d{3})-([a-z0-9-]+)\.sql$/
export const baselineLast = 6

export function migrationFiles() {
  const files = readdirSync(directory).filter(name => pattern.test(name)).sort()
  return files.map(file => {
    const [, number, name] = file.match(pattern)
    const sql = readFileSync(new URL(file, directory), 'utf8')
    return { number: Number(number), name, file, sql, sha256: createHash('sha256').update(sql).digest('hex') }
  })
}

export function applyMigrations({ db, get, all, run }, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migration (
    number INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_ms INTEGER NOT NULL
  ) STRICT`)
  const files = migrationFiles()
  files.forEach((item, index) => {
    if (item.number !== index + 1) throw new Error(`Migration numbering has a gap or duplicate at ${item.file}`)
  })
  const recorded = new Map(all('SELECT * FROM schema_migration').map(row => [row.number, row]))
  const applied = []
  for (const item of files) {
    const previous = recorded.get(item.number)
    if (previous) {
      if (previous.sha256 !== item.sha256 && item.number > baselineLast) {
        throw new Error(`Migration ${item.file} changed after it was applied. Add a new migration instead.`)
      }
      continue
    }
    // 001–006 already ran through their existence checks; record them without executing.
    if (item.number > baselineLast) db.exec(item.sql)
    run('INSERT INTO schema_migration VALUES (?,?,?,?)', item.number, item.name, item.sha256, now())
    if (item.number > baselineLast) applied.push(item.number)
  }
  // A newer release may have run later migrations before deploy.sh rolled back to this one. They are additive by rule
  // (DEC-4), so this release keeps working; it reports them instead of refusing to start.
  const newer = [...recorded.keys()].filter(number => !files.some(item => item.number === number))
  if (newer.length) console.warn(JSON.stringify({ event: 'newer_migrations_present', numbers: newer }))
  if (get('PRAGMA user_version').user_version !== 1) throw new Error('Unsupported marketplace schema')
  return applied
}
