import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, chmodSync, readdirSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const SCRIPT_PATH = 'scripts/read-session.mjs'
const RECOVERY_HEADING = '## Recover a local connection'

const allSkills = readdirSync('skills').filter((name) => existsSync(`skills/${name}/SKILL.md`))
const scriptSkills = allSkills.filter((name) => existsSync(`skills/${name}/${SCRIPT_PATH}`))

/** Runs `read-session.mjs <args>` (default `find`) against a fake `extrabrain` whose source is `body`. */
const runWithFakeCli = (skill, body, args = ['find']) => {
  const dir = mkdtempSync(join(tmpdir(), 'skill-cli-'))
  try {
    const executable = join(dir, 'extrabrain')
    writeFileSync(executable, `#!${process.execPath}\n${body}\n`)
    chmodSync(executable, 0o755)
    return spawnSync(process.execPath, [resolve(`skills/${skill}/${SCRIPT_PATH}`), ...args], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const failingCli = (status, payload) =>
  `console.log(${JSON.stringify(JSON.stringify({ code: status, ...payload }))});process.exit(${status})`

// The error envelope of CLIs with the error contract: the top-level message ends with the hint,
// and `data.error` stays as an alias of `error.type`.
const contractCli = (status, { type, message, hint = null, retryable = false, details = null }) =>
  failingCli(status, {
    data: { error: type, details },
    error: { type, message, hint, retryable, details },
    message: hint ? `${message}. ${hint}` : message
  })

// Answers `capabilities` like a current app, so the failure comes from the session read after it.
const atSessionRead = (cli) =>
  `if (process.argv.includes('capabilities')) { console.log(JSON.stringify({ code: 0, data: { sessionApiVersion: 'v1', capabilities: { sessionData: true } }, message: 'ok' })); process.exit(0) }\n${cli}`

const recoverySection = (skill) => {
  const text = readFileSync(`skills/${skill}/SKILL.md`, 'utf8')
  const start = text.indexOf(RECOVERY_HEADING)
  assert.notEqual(start, -1, `${skill} has no recovery section`)
  const next = text.indexOf('\n## ', start + RECOVERY_HEADING.length)
  return next === -1 ? text.slice(start) : text.slice(start, next)
}

// Each skill installs on its own, so shared code is copied. These keep the copies identical.
test('every read-session script is an identical copy', () => {
  const copies = new Set(scriptSkills.map((skill) => readFileSync(`skills/${skill}/${SCRIPT_PATH}`, 'utf8')))
  assert.ok(scriptSkills.length > 0)
  assert.equal(copies.size, 1)
})

test('every skill has the same connection recovery section', () => {
  assert.equal(new Set(allSkills.map(recoverySection)).size, 1)
})

// One line per type the CLI reports, each with the user's single next step, and never an app update:
// these are all fixed by the user without updating anything.
test('the recovery section gives one action per connection error type', () => {
  const section = recoverySection(allSkills[0])
  for (const [type, action] of [
    ['APP_NOT_RUNNING', /open the ExtraBrain app/],
    // The CLI also reports this type for a stale custom port while the app runs.
    ['CLI_ACCESS_DISABLED', /turn on CLI access in ExtraBrain under Settings > Agent Skills\. If `EXTRABRAIN_PORT` is set, unset it or set it to the port the app shows/],
    ['CONNECTION_REFUSED', /check that ExtraBrain is open and CLI access is on/],
    ['INVALID_ENVIRONMENT', /unset `EXTRABRAIN_PORT` \(ExtraBrain uses 37373 by default\) or set it to the port the app shows/],
    ['LOCAL_ACCESS_BLOCKED', /Ask for permission/],
    ['REQUEST_TIMEOUT', /took too long to respond/],
    ['CONNECTION_FAILED', /could not be reached/]
  ]) {
    const line = section.split('\n').find((text) => text.includes(`\`${type}\``))
    assert.ok(line, `no recovery line for ${type}`)
    assert.match(line, action)
  }
  assert.doesNotMatch(section, /update/i)
})

for (const skill of scriptSkills) {
  for (const error of ['LOCAL_ACCESS_BLOCKED', 'APP_NOT_RUNNING', 'CONNECTION_REFUSED', 'CLI_ACCESS_DISABLED', undefined]) {
    test(`${skill}: preserves ${error ?? 'legacy'} recovery without retrying itself`, () => {
      const data = error ? { error } : null
      const result = runWithFakeCli(skill, failingCli(3, { data, message: 'Connection unavailable.' }))
      assert.equal(result.status, 3)
      assert.match(result.stdout, /Could not connect to ExtraBrain/)
      assert.match(result.stdout, new RegExp(error ?? 'CONNECTION_UNAVAILABLE'))
      assert.doesNotMatch(result.stdout, /Start the ExtraBrain app|\.\./)
    })
  }

  for (const [name, status, message, hint] of [
    ['a snapshot conflict', 5, 'snapshot changed', /busy with other reads/],
    ['a missing session', 1, 'session not found', /Run `find`/],
    ['an outdated app', 8, 'unsupported', /Update the ExtraBrain app/]
  ]) {
    test(`${skill}: explains ${name}`, () => {
      const result = runWithFakeCli(skill, failingCli(status, { data: null, message }))
      assert.equal(result.status, status)
      assert.match(result.stdout, hint)
    })
  }

  // Users run older and newer CLIs side by side, so each case is covered for both contracts.
  for (const [name, cli, status, hint] of [
    ['exit 9 not found', contractCli(9, { type: 'NOT_FOUND', message: 'Session was not found', hint: 'Run `extrabrain --json sessions list` to get current session IDs.' }), 9, /Run `find`/],
    ['old exit 8 NOT_FOUND', failingCli(8, { data: { error: 'NOT_FOUND' }, message: 'Session was not found' }), 9, /Run `find`/],
    ['old exit 8 without a type', failingCli(8, { data: null, message: 'Session not found' }), 9, /Run `find`/],
    ['old exit 8 version error', failingCli(8, { data: { error: 'UNSUPPORTED_API_VERSION' }, message: 'ExtraBrain does not support session API v1' }), 8, /Update the ExtraBrain app/],
    ['exit 8 version error', contractCli(8, { type: 'UNSUPPORTED_API_VERSION', message: 'ExtraBrain does not support session API v1', hint: 'Update the ExtraBrain app from https://extrabrain.app; `extrabrain --json capabilities` shows what it supports.' }), 8, /Update the ExtraBrain app; this version/],
    ['exit 2 usage error', contractCli(2, { type: 'UNKNOWN_FLAG', message: "Unknown flag '--limt'", hint: 'Did you mean --limit? Run `extrabrain help sessions`.', details: { suggestion: '--limit' } }), 2, /Unknown flag '--limt'\. Did you mean --limit\?/],
    ['exit 1 UNEXPECTED_ERROR', contractCli(1, { type: 'UNEXPECTED_ERROR', message: 'EACCES: permission denied', hint: 'If this keeps happening, report it at https://github.com/ExtraBrainApp/ExtraBrain-cli/issues with the command you ran.' }), 1, /EACCES: permission denied\. If this keeps happening, report it/],
    ['exit 3 REQUEST_TIMEOUT', contractCli(3, { type: 'REQUEST_TIMEOUT', message: 'ExtraBrain did not respond within 30 s', hint: 'Retry once. If it times out again, tell the user ExtraBrain took too long to respond.', retryable: true }), 3, /Could not connect to ExtraBrain \(REQUEST_TIMEOUT\)/],
    ['exit 3 with the error object', contractCli(3, { type: 'CONNECTION_REFUSED', message: 'Could not connect to ExtraBrain', hint: 'If EXTRABRAIN_PORT is set, check that it matches the app.' }), 3, /Could not connect to ExtraBrain \(CONNECTION_REFUSED\)/],
    ['exit 3 APP_NOT_RUNNING', contractCli(3, { type: 'APP_NOT_RUNNING', message: 'ExtraBrain is not running', hint: 'Open the ExtraBrain app.' }), 3, /\(APP_NOT_RUNNING\)\. Follow "Recover a local connection"/],
    ['exit 3 CLI_ACCESS_DISABLED', contractCli(3, { type: 'CLI_ACCESS_DISABLED', message: 'ExtraBrain is open, but CLI access is off', hint: 'Turn on CLI access in Settings > Agent Skills. If EXTRABRAIN_PORT is set, check that it matches the app.' }), 3, /\(CLI_ACCESS_DISABLED\)\. Follow "Recover a local connection"/],
    ['old exit 3 CONNECTION_REFUSED', failingCli(3, { data: { error: 'CONNECTION_REFUSED' }, message: 'Could not connect to ExtraBrain' }), 3, /\(CONNECTION_REFUSED\)\. Follow "Recover a local connection"/],
    ['exit 5 SNAPSHOT_CONFLICT', contractCli(5, { type: 'SNAPSHOT_CONFLICT', message: 'Session data changed', hint: 'The session data changed during the read. Start again from the first page.' }), 5, /busy with other reads/],
    // The type decides: a not-found whose message mentions a snapshot is still a not-found.
    ['exit 9 NOT_FOUND mentioning a snapshot', contractCli(9, { type: 'NOT_FOUND', message: 'Snapshot was not found' }), 9, /Snapshot was not found\. Run `find`/],
    ['old exit 8 NOT_FOUND mentioning a snapshot', failingCli(8, { data: { error: 'NOT_FOUND' }, message: 'Snapshot was not found' }), 9, /Snapshot was not found\. Run `find`/]
  ]) {
    test(`${skill}: explains ${name} at a session read`, () => {
      const result = runWithFakeCli(skill, atSessionRead(cli), ['read', 's1'])
      assert.match(result.stdout, /^ERROR: extrabrain sessions get s1 failed/)
      assert.equal(result.status, status)
      assert.match(result.stdout, hint)
      // One next step only: where the script gives its own hint, the CLI's is left out.
      assert.doesNotMatch(result.stdout, /sessions list`|Retry once|EXTRABRAIN_PORT|Start again from the first page/)
      assert.doesNotMatch(result.stdout, /\.\./)
      if (status !== 8) assert.doesNotMatch(result.stdout, /Update the ExtraBrain app/)
      if (status !== 5) assert.doesNotMatch(result.stdout, /busy with other reads/)
    })
  }

  // A blocked EXTRABRAIN_PORT is a usage error, not a connection failure: pass on the CLI's own fix.
  test(`${skill}: explains exit 2 INVALID_ENVIRONMENT without connection recovery`, () => {
    const cli = contractCli(2, { type: 'INVALID_ENVIRONMENT', message: 'EXTRABRAIN_PORT 6000 is a port that HTTP clients block; ExtraBrain never uses it', hint: 'Unset EXTRABRAIN_PORT to use the default port 37373, or set it to the port ExtraBrain uses.' })
    const result = runWithFakeCli(skill, cli)
    assert.equal(result.status, 2)
    assert.match(result.stdout, /^ERROR: extrabrain capabilities failed \(exit 2\): EXTRABRAIN_PORT 6000 is a port that HTTP clients block; ExtraBrain never uses it\. Unset EXTRABRAIN_PORT/)
    assert.doesNotMatch(result.stdout, /Recover a local connection|Could not connect|Update the ExtraBrain app/)
  })

  // Newer CLIs escape non-ASCII as \uXXXX in --json; the script must still print the real text.
  test(`${skill}: prints escaped non-ASCII titles as text`, () => {
    const caps = '{"code":0,"data":{"sessionApiVersion":"v1","capabilities":{"sessionData":true}},"message":"ok"}'
    const list = String.raw`{"code":0,"data":{"items":[{"id":"s1","summaryTitle":"Caf\u00e9 \u65e5\u672c","startedAt":1,"endedAt":61,"status":"completed"}],"totalCount":1},"message":"ok"}`
    assert.match(list, /\\u00e9/)
    assert.doesNotMatch(list, /[^\x00-\x7f]/)
    const result = runWithFakeCli(skill, `process.stdout.write(process.argv.includes('capabilities') ? ${JSON.stringify(caps)} : ${JSON.stringify(list)})`)
    assert.equal(result.status, 0)
    assert.match(result.stdout, /s1 \| Café 日本 \|/)
  })

  test(`${skill}: successful reads still list sessions`, () => {
    const data = `process.argv.includes('capabilities') ? { sessionApiVersion: 'v1', capabilities: { sessionData: true } } : { items: [], totalCount: 0 }`
    const result = runWithFakeCli(skill, `console.log(JSON.stringify({ code: 0, data: ${data}, message: 'ok' }))`)
    assert.equal(result.status, 0)
    assert.match(result.stdout, /Most recent sessions: 0/)
  })
}
