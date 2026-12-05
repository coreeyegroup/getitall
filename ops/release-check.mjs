/**
 * release-check.mjs · Enforces the numbered rules in AGENTS.md before a pull request can merge.
 *
 * Purpose: check that VERSION, CHANGELOG, decision and work-item IDs, migration numbering and source headers are
 *   consistent, and (with --base REF) that the version moved forward and no merged migration was edited.
 * Must never: modify files, fetch from the network, or pass when a rule is broken.
 * Dependencies: node:fs, git (only with --base). Consumers: .github/workflows/sandbox.yml, agents, release-check.test.mjs.
 * Usage: node ops/release-check.mjs [--base origin/main]
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function check(root, base) {
  const errors = []
  const read = path => readFileSync(join(root, path), 'utf8')
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  const semver = /^(\d+)\.(\d+)\.(\d+)$/
  const version = read('VERSION').trim()
  if (!semver.test(version)) errors.push(`VERSION "${version}" is not x.y.z`)

  const heading = read('CHANGELOG.md').match(/^## \[([^\]]+)\] · (\d{4}-\d{2}-\d{2}) · Agent: (\S.*)$/m)
  if (!heading) errors.push('CHANGELOG.md has no entry "## [x.y.z] · YYYY-MM-DD · Agent: <name>"')
  else if (heading[1] !== version) errors.push(`Newest CHANGELOG entry is ${heading[1]}, VERSION is ${version}`)
  const versions = [...read('CHANGELOG.md').matchAll(/^## \[([^\]]+)\]/gm)].map(match => match[1])
  if (new Set(versions).size !== versions.length) errors.push('CHANGELOG.md repeats a version')

  const defined = (text, pattern) => [...text.matchAll(pattern)].map(match => match[1])
  const duplicates = ids => ids.filter((id, index) => ids.indexOf(id) !== index)
  const decisions = defined(read('docs/DECISIONS.md'), /^\| (DEC-\d+) \|/gm)
  if (!decisions.length) errors.push('docs/DECISIONS.md defines no DEC-n rows')
  for (const id of duplicates(decisions)) errors.push(`${id} is defined twice in docs/DECISIONS.md`)
  const register = read('docs/GAP_REGISTER.md')
  for (const id of duplicates(defined(register, /^\| (MW-\d+) \|/gm))) errors.push(`${id} is defined twice in docs/GAP_REGISTER.md`)
  for (const id of duplicates(defined(register, /^\| (G-\d+) \|/gm))) errors.push(`${id} is defined twice in docs/GAP_REGISTER.md`)

  const migrations = readdirSync(join(root, 'db')).filter(name => name.endsWith('.sql')).sort()
  migrations.forEach((name, index) => {
    const match = name.match(/^(\d{3})-[a-z0-9-]+\.sql$/)
    if (!match) errors.push(`db/${name} is not named NNN-words.sql`)
    else if (Number(match[1]) !== index + 1) errors.push(`db/${name}: migration numbers must run 001, 002, … without gaps or duplicates`)
  })

  const sources = [
    ...readdirSync(root).filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs')),
    ...readdirSync(join(root, 'ops')).filter(name => name.endsWith('.mjs')).map(name => 'ops/' + name),
  ]
  for (const path of sources) {
    const head = read(path).slice(0, 2000)
    if (!head.startsWith('/**') || !/Must never:/.test(head.slice(0, head.indexOf('*/')))) {
      errors.push(`${path} must start with a /** header that includes "Must never:"`)
    }
  }

  if (base) {
    const baseVersion = git('show', `${base}:VERSION`).trim()
    const [a, b] = [baseVersion, version].map(value => (value.match(semver) ?? []).slice(1).map(Number))
    const newer = b.length === 3 && (b[0] - a[0] || b[1] - a[1] || b[2] - a[2]) > 0
    const changed = git('diff', '--name-only', `${base}...HEAD`).split('\n').filter(Boolean)
    const runtime = changed.some(path => /^(?:[^/]+\.mjs|db\/|ops\/|style\.css|getitall$)/.test(path) && !path.endsWith('.test.mjs'))
    if (runtime && !newer) errors.push(`Runtime files changed but VERSION ${version} is not above ${base} (${baseVersion})`)
    for (const line of git('diff', '--name-status', `${base}...HEAD`, '--', 'db').split('\n').filter(Boolean)) {
      const [status, path] = line.split('\t')
      if (status !== 'A') errors.push(`${path} existed on ${base}; merged migrations are never edited (${status})`)
    }
  }
  return errors
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const index = process.argv.indexOf('--base')
  const base = index > 0 ? process.argv[index + 1] : undefined
  const errors = check(new URL('..', import.meta.url).pathname, base)
  if (errors.length) {
    for (const error of errors) console.error('✗ ' + error)
    process.exit(1)
  }
  console.log('OK')
}
