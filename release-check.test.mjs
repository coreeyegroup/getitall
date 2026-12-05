/**
 * release-check.test.mjs · Evidence that ops/release-check.mjs passes this tree and catches each broken rule.
 * Must never: touch the real repository files (it works on a temporary copy).
 */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { check } from './ops/release-check.mjs'

const root = new URL('.', import.meta.url).pathname

test('release check passes the repository and reports each broken rule', t => {
  assert.deepEqual(check(root), [])
  const copy = mkdtempSync(join(tmpdir(), 'getitall-release-check-'))
  t.after(() => rmSync(copy, { recursive: true, force: true }))
  for (const path of ['VERSION', 'CHANGELOG.md', 'docs', 'db', 'ops', 'app.mjs']) cpSync(join(root, path), join(copy, path), { recursive: true })
  assert.deepEqual(check(copy), [])
  writeFileSync(join(copy, 'VERSION'), '9.9.9\n')
  appendFileSync(join(copy, 'docs/DECISIONS.md'), '| DEC-1 | again |\n')
  writeFileSync(join(copy, 'db/099-skipped.sql'), '')
  writeFileSync(join(copy, 'helper.mjs'), 'export const x = 1\n')
  const errors = check(copy).join('\n')
  assert.match(errors, /Newest CHANGELOG entry is .*, VERSION is 9\.9\.9/)
  assert.match(errors, /DEC-1 is defined twice/)
  assert.match(errors, /db\/099-skipped\.sql: migration numbers/)
  assert.match(errors, /helper\.mjs must start with a \/\*\* header/)
})
