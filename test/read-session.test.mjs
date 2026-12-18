import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

// The copies are identical (see connection-recovery.test.mjs), so testing one covers all.
const skill = readdirSync('skills').find((name) => existsSync(`skills/${name}/scripts/read-session.mjs`))
const SCRIPT = resolve(`skills/${skill}/scripts/read-session.mjs`)

// A fake `extrabrain` that answers from a JSON spec and logs every call.
//   spec.meta       the `sessions get` reply data
//   spec.files      files the export writes, { relativePath: content }
//   spec.conflicts  how many exports fail with a snapshot conflict (exit 5) before one succeeds
//   spec.replies    raw overrides keyed by command, { 'sessions get': { stdout, status } }
const FAKE_CLI = `
const fs = require('node:fs')
const path = require('node:path')
const spec = JSON.parse(fs.readFileSync(process.env.FAKE_SPEC, 'utf8'))
const args = process.argv.slice(2).filter((arg) => arg !== '--json')
const log = path.join(process.env.FAKE_STATE, 'calls.log')
fs.appendFileSync(log, args.join(' ') + '\\n')
const key = args[0] === 'sessions' ? 'sessions ' + args[1] : args[0]
const reply = (code, data, message = 'ok') => {
  process.stdout.write(JSON.stringify({ code, data, message }) + '\\n')
  process.exit(code)
}
const override = spec.replies?.[key]
if (override) {
  process.stdout.write(override.stdout)
  process.exit(override.status)
}
if (key === 'capabilities') reply(0, { sessionApiVersion: 'v1', capabilities: { sessionData: true } })
if (key === 'sessions get') reply(0, spec.meta)
if (key === 'sessions export') {
  const exports = fs.readFileSync(log, 'utf8').split('\\n').filter((line) => line.startsWith('sessions export')).length
  if (exports <= (spec.conflicts ?? 0)) reply(5, null, 'The read snapshot expired.')
  const dir = args[args.indexOf('--output') + 1]
  for (const [file, content] of Object.entries(spec.files ?? {})) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), content)
  }
  reply(0, { outputDir: dir })
}
reply(1, null, 'unexpected command ' + args.join(' '))
`

const run = (spec, args, env = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'read-session-test-'))
  try {
    const executable = join(dir, 'extrabrain')
    writeFileSync(executable, `#!${process.execPath}\n${FAKE_CLI}`)
    chmodSync(executable, 0o755)
    writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec))
    const result = spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8',
      env: { ...process.env, TZ: 'UTC', ...env, PATH: `${dir}:${process.env.PATH}`, FAKE_SPEC: join(dir, 'spec.json'), FAKE_STATE: dir }
    })
    const log = join(dir, 'calls.log')
    return { ...result, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n'

// Tue 27 Oct 2026 09:05 UTC
const STARTED = Date.UTC(2026, 9, 27, 9, 5) / 1000
const META = {
  id: 's1',
  summaryTitle: 'Vendor sync',
  summaryDescription: 'Weekly sync with the vendor.',
  startedAt: STARTED,
  endedAt: STARTED + 30 * 60,
  status: 'completed'
}

// Rows arrive newest first, as the API returns them.
const TRANSCRIPT = [
  { startTimeMs: 125000, audioSource: 'system', speaker: 'Dana', content: 'Sounds good, see you then.' },
  { startTimeMs: 64000, audioSource: 'microphone', content: 'and by Friday.' },
  { startTimeMs: 60000, audioSource: 'microphone', content: 'I will send the test plan' },
  { startTimeMs: 30000, audioSource: 'system', speaker: 'Dana', content: { contentId: 'long-1' } },
  { startTimeMs: 20000, audioSource: 'system', speaker: 'Lee', content: { contentId: 'missing' } },
  { startTimeMs: 15000, audioSource: 'system', speaker: 'Lee', content: '   ' },
  { createdAt: STARTED + 5, audioSource: 'microphone', content: 'Hi   everyone,\nthanks for joining.' }
]

const files = ({ complete = true, transcript = TRANSCRIPT } = {}) => ({
  'manifest.json': JSON.stringify({ retrieval: { complete }, content: { 'long-1': { file: 'content/long-1.txt' } } }),
  'content/long-1.txt': 'The long answer\nabout the rollout.',
  'transcripts.jsonl': jsonl(transcript),
  'questions.jsonl': jsonl([
    { createdAt: STARTED + 90, questionText: 'Who owns the rollback?' },
    { createdAt: STARTED + 40, questionText: 'When is go-live?' }
  ]),
  'facts.jsonl': jsonl([
    { factText: 'Go-live is on the 20th.', status: 'active' },
    { factText: 'Go-live is on the 13th.', status: 'superseded' }
  ])
})

test('read prints a sorted, merged transcript with header, questions and facts', () => {
  const result = run({ meta: META, files: files() }, ['read', 's1'])
  assert.equal(result.stderr, '')
  assert.equal(result.status, 0)
  assert.equal(
    result.stdout,
    [
      'SESSION s1',
      'Title: Vendor sync',
      'Started: Tue 27 Oct 2026, 09:05 UTC+00:00 (local time) | Length: 2 min | Status: completed',
      'Transcript: 6 lines, 3 from your microphone ("You"), others: Lee, Dana',
      'App summary: Weekly sync with the vendor.',
      'Complete export: yes',
      '',
      'Questions the app detected (oldest first):',
      '- [00:40] When is go-live?',
      '- [01:30] Who owns the rollback?',
      '',
      'Facts the app noted:',
      '- Go-live is on the 20th.',
      '',
      'Transcript page 1 of 1. [mm:ss] is time from the start of that listening stretch; "You" is the microphone.',
      '[00:05] You: Hi everyone, thanks for joining.',
      '[00:20] Lee: [long text unavailable]',
      '[00:30] Dana: The long answer about the rollout.',
      '[01:00] You: I will send the test plan and by Friday.',
      '[02:05] Dana: Sounds good, see you then.',
      '--- End of transcript.',
      ''
    ].join('\n')
  )
  assert.deepEqual(result.calls.slice(0, 2), ['capabilities', 'sessions get s1'])
  assert.match(result.calls[2], /^sessions export --output \S+ s1$/)
})

test('read does not merge turns from the same speaker more than 8 seconds apart', () => {
  const transcript = [
    { startTimeMs: 9001, audioSource: 'microphone', content: 'Second.' },
    { startTimeMs: 0, audioSource: 'microphone', content: 'First.' }
  ]
  const result = run({ meta: META, files: files({ transcript }) }, ['read', 's1'])
  assert.match(result.stdout, /\[00:00\] You: First\.\n\[00:09\] You: Second\.\n/)
})

test('read flags an incomplete export', () => {
  const result = run({ meta: META, files: files({ complete: false }) }, ['read', 's1'])
  assert.equal(result.status, 0)
  assert.match(result.stdout, /^Complete export: NO, some records were unavailable$/m)
})

test('read pages a long transcript with --page', () => {
  const transcript = Array.from({ length: 30 }, (_, i) => ({
    startTimeMs: i * 60000,
    audioSource: i % 2 ? 'microphone' : 'system',
    speaker: 'Dana',
    content: `Line ${i} ${'word '.repeat(80)}`
  }))
  const spec = { meta: META, files: files({ transcript }) }

  const first = run(spec, ['read', 's1'])
  assert.equal(first.status, 0)
  assert.match(first.stdout, /^Transcript page 1 of 2\./m)
  assert.match(first.stdout, /\n--- More: run this script again with: read s1 --page 2\n$/)

  const second = run(spec, ['read', 's1', '--page', '2'])
  assert.equal(second.status, 0)
  assert.match(second.stdout, /^SESSION s1 \(continued\)\nTranscript page 2 of 2\./)
  assert.doesNotMatch(second.stdout, /Title:|Questions the app detected/)
  assert.match(second.stdout, /Line 29 /)
  assert.match(second.stdout, /\n--- End of transcript\.\n$/)

  const pages = [first.stdout, second.stdout].map((out) => out.match(/^\[\d\d:\d\d(:\d\d)?\] .*$/gm))
  assert.equal(pages[0].length + pages[1].length, 30)
  assert.ok(pages.every((lines) => lines.join('\n').length <= 8000))

  const beyond = run(spec, ['read', 's1', '--page', '9'])
  assert.match(beyond.stdout, /^Transcript page 2 of 2\./m)
})

test('read retries an export after a snapshot conflict', () => {
  const result = run({ meta: META, files: files(), conflicts: 1 }, ['read', 's1'])
  assert.equal(result.stderr, '')
  assert.equal(result.status, 0)
  assert.equal(result.calls.filter((call) => call.startsWith('sessions export')).length, 2)
  assert.match(result.stdout, /--- End of transcript\.\n$/)
})

test('a failure reply without a message prints one clean error line', () => {
  const replies = { 'sessions get': { stdout: JSON.stringify({ code: 1, data: null }), status: 1 } }
  const result = run({ meta: META, replies }, ['read', 's1'])
  assert.equal(result.stderr, '')
  assert.equal(result.status, 1)
  assert.equal(result.stdout, 'ERROR: extrabrain sessions get s1 failed (exit 1).\n')
})

test('a JSON reply that is not an object prints one clean error line', () => {
  const replies = { capabilities: { stdout: 'null\n', status: 0 } }
  const result = run({ meta: META, replies }, ['read', 's1'])
  assert.equal(result.stderr, '')
  assert.equal(result.status, 1)
  assert.match(result.stdout, /^ERROR: extrabrain returned an unexpected reply \(exit 0\): null\n$/)
})

test('dates use the TZ zone with an explicit offset, whatever the locale', () => {
  const zones = [
    ['Asia/Kolkata', 'Tue 27 Oct 2026, 14:35 UTC+05:30'],
    ['America/Los_Angeles', 'Tue 27 Oct 2026, 02:05 UTC-07:00'],
    ['Pacific/Auckland', 'Tue 27 Oct 2026, 22:05 UTC+13:00']
  ]
  for (const [TZ, expected] of zones) {
    for (const locale of ['C', 'de_DE.UTF-8', 'ja_JP.UTF-8']) {
      const result = run({ meta: META, files: files() }, ['read', 's1'], { TZ, LANG: locale, LC_ALL: locale })
      assert.match(result.stdout, new RegExp(`^Started: ${expected.replace(/\+/g, '\\+')} \\(local time\\)`, 'm'), `${TZ} ${locale}`)
    }
  }
})

test('find lists sessions with the same date format', () => {
  const replies = {
    'sessions list': { stdout: JSON.stringify({ code: 0, data: { items: [META], totalCount: 1 }, message: 'ok' }), status: 0 }
  }
  const result = run({ replies }, ['find'], { TZ: 'Asia/Kolkata' })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /^s1 \| Vendor sync \| Tue 27 Oct 2026, 14:35 UTC\+05:30 \| 30 min \| completed$/m)
})

test('find shows a session without a start time as date unknown', () => {
  const item = { id: 's2', summaryTitle: '', status: 'recording' }
  const replies = {
    'sessions list': { stdout: JSON.stringify({ code: 0, data: { items: [item], totalCount: 1 }, message: 'ok' }), status: 0 }
  }
  const result = run({ replies }, ['find'])
  assert.equal(result.status, 0)
  assert.match(result.stdout, /^s2 \| \(untitled\) \| date unknown \| length unknown \| recording$/m)
})

test('read a session without a start time keeps rows in order with clean times', () => {
  const { startedAt, endedAt, ...meta } = META
  const transcript = [
    { createdAt: STARTED + 70, audioSource: 'system', speaker: 'Dana', content: 'Third.' },
    { audioSource: 'system', speaker: 'Lee', content: 'No time at all.' },
    { createdAt: STARTED + 30, audioSource: 'microphone', content: 'Second.' },
    { createdAt: STARTED + 10, audioSource: 'system', speaker: 'Dana', content: 'First.' }
  ]
  const spec = { meta, files: { ...files({ transcript }), 'questions.jsonl': jsonl([{ createdAt: STARTED + 40, questionText: 'q?' }]) } }
  const result = run(spec, ['read', 's1'])
  assert.equal(result.stderr, '')
  assert.equal(result.status, 0)
  assert.doesNotMatch(result.stdout, /NaN/)
  assert.match(result.stdout, /^Started: date unknown \(local time\) \| Length: 1 min/m)
  assert.match(result.stdout, /^- \[00:30\] q\?$/m)
  assert.match(
    result.stdout,
    /\n\[00:00\] Dana: First\.\n\[00:20\] You: Second\.\n\[01:00\] Dana: Third\.\n\[--:--\] Lee: No time at all\.\n--- End/
  )
})

// Older CLIs report a missing session as exit 8 with `data.error`; newer ones as exit 9 with an
// `error` object whose hint ends the top-level message. Both must read as "not found".
for (const [name, status, body] of [
  ['an older CLI (exit 8)', 8, { code: 8, data: { error: 'NOT_FOUND' }, message: 'Session was not found' }],
  [
    'a newer CLI (exit 9)',
    9,
    {
      code: 9,
      data: { error: 'NOT_FOUND', details: null },
      error: { type: 'NOT_FOUND', message: 'Session was not found', hint: 'Run `extrabrain --json sessions list` to get current session IDs.', retryable: false, details: null },
      message: 'Session was not found. Run `extrabrain --json sessions list` to get current session IDs.'
    }
  ]
]) {
  test(`read reports a missing session from ${name} as not found, never as an outdated app`, () => {
    const replies = { 'sessions get': { stdout: JSON.stringify(body), status } }
    const result = run({ meta: META, replies }, ['read', 'missing'])
    assert.equal(result.status, 9)
    assert.equal(
      result.stdout,
      `ERROR: extrabrain sessions get missing failed (exit ${status}): Session was not found. Run \`find\` to list sessions and their ids.\n`
    )
    assert.deepEqual(result.calls, ['capabilities', 'sessions get missing'])
  })
}

// A typed not-found during the export must not be mistaken for a snapshot conflict and retried.
test('read does not retry an export that fails as not found, even when the message mentions a snapshot', () => {
  const body = {
    code: 9,
    data: { error: 'NOT_FOUND', details: null },
    error: { type: 'NOT_FOUND', message: 'Snapshot was not found', hint: null, retryable: false, details: null },
    message: 'Snapshot was not found'
  }
  const replies = { 'sessions export': { stdout: JSON.stringify(body), status: 9 } }
  const result = run({ meta: META, replies }, ['read', 's1'])
  assert.equal(result.status, 9)
  assert.match(result.stdout, /failed \(exit 9\): Snapshot was not found\. Run `find` to list sessions and their ids\.\n$/)
  assert.equal(result.calls.filter((call) => call.startsWith('sessions export')).length, 1)
})

test('read still retries an older CLI\'s untyped snapshot conflict', () => {
  const result = run({ meta: META, files: files(), conflicts: 1 }, ['read', 's1'])
  assert.equal(result.status, 0)
  assert.equal(result.calls.filter((call) => call.startsWith('sessions export')).length, 2)
})

// A continued session: listening ran at the start, then again two days later. Real rows have no
// `startTimeMs`, only `createdAt`.
const DAY = 24 * 3600
const RESUMED = STARTED + 2 * DAY + 3600
const CONTINUED = [
  { createdAt: RESUMED + 205, audioSource: 'microphone', startTimeMs: null, content: 'Yes, all three.' },
  { createdAt: RESUMED + 200, audioSource: 'system', speaker: 'Dana', startTimeMs: null, content: 'Did the tests pass?' },
  { createdAt: RESUMED, audioSource: 'system', speaker: 'Dana', startTimeMs: null, content: 'Welcome back.' },
  { createdAt: STARTED + 190, audioSource: 'microphone', startTimeMs: null, content: 'Talk on Thursday.' },
  { createdAt: STARTED + 10, audioSource: 'system', speaker: 'Dana', startTimeMs: null, content: 'Let us start.' }
]

test('read restarts the clock at each listening stretch of a continued session', () => {
  const meta = { ...META, endedAt: RESUMED + 205 }
  const questions = jsonl([
    { createdAt: RESUMED + 200, questionText: 'Did the tests pass?' },
    { createdAt: STARTED + 60, questionText: 'Shall we start?' }
  ])
  const result = run({ meta, files: { ...files({ transcript: CONTINUED }), 'questions.jsonl': questions } }, ['read', 's1'])
  assert.equal(result.stderr, '')
  assert.equal(result.status, 0)
  assert.match(result.stdout, /\| Length: 6 min of listening in 2 stretches \| Status: completed$/m)
  assert.match(result.stdout, /^- \[01:00\] Shall we start\?\n- \[03:20\] Did the tests pass\?$/m)
  assert.ok(
    result.stdout.endsWith(
      [
        'Transcript page 1 of 1. [mm:ss] is time from the start of that listening stretch; "You" is the microphone.',
        '[00:10] Dana: Let us start.',
        '[03:10] You: Talk on Thursday.',
        '--- Listening resumed Thu 29 Oct 2026, 10:05 UTC+00:00 (2 days later) ---',
        '[00:00] Dana: Welcome back.',
        '[03:20] Dana: Did the tests pass?',
        '[03:25] You: Yes, all three.',
        '--- End of transcript.',
        ''
      ].join('\n')
    ),
    result.stdout
  )
})

test('read starts a new stretch only after a gap of more than 5 minutes, and names short gaps in minutes or hours', () => {
  const at = (seconds, content) => ({ createdAt: STARTED + seconds, audioSource: 'system', speaker: 'Dana', content })
  const transcript = [at(3 * 3600 + 1000, 'Four.'), at(1000, 'Three.'), at(300, 'Two.'), at(0, 'One.')]
  const result = run({ meta: META, files: files({ transcript }) }, ['read', 's1'])
  assert.match(
    result.stdout,
    /\n\[00:00\] Dana: One\.\n\[05:00\] Dana: Two\.\n--- Listening resumed Tue 27 Oct 2026, 09:21 UTC\+00:00 \(12 minutes later\) ---\n\[00:00\] Dana: Three\.\n--- Listening resumed Tue 27 Oct 2026, 12:21 UTC\+00:00 \(3 hours later\) ---\n\[00:00\] Dana: Four\.\n--- End/
  )
  assert.match(result.stdout, /\| Length: 5 min of listening in 3 stretches \|/)
})

test('read counts from the first row when listening began long after the session started', () => {
  const transcript = [
    { createdAt: STARTED + DAY + 30, audioSource: 'microphone', content: 'Second.' },
    { createdAt: STARTED + DAY, audioSource: 'system', speaker: 'Dana', content: 'First.' }
  ]
  const result = run({ meta: META, files: files({ transcript }) }, ['read', 's1'])
  assert.match(result.stdout, /\| Length: 1 min \|/)
  assert.match(result.stdout, /\n\[00:00\] Dana: First\.\n\[00:30\] You: Second\.\n--- End/)
  assert.doesNotMatch(result.stdout, /Listening resumed/)
})

test('read says plainly when a session has no transcript', () => {
  const meta = { id: 's3', startedAt: STARTED, endedAt: STARTED, status: 'completed' }
  const spec = { meta, files: { ...files({ transcript: [] }), 'transcripts.jsonl': '', 'questions.jsonl': '', 'facts.jsonl': '' } }
  const result = run(spec, ['read', 's3'])
  assert.equal(result.stderr, '')
  assert.equal(result.status, 0)
  assert.equal(
    result.stdout,
    [
      'SESSION s3',
      'Title: (untitled, Tue 27 Oct 2026, 09:05 UTC+00:00)',
      'Started: Tue 27 Oct 2026, 09:05 UTC+00:00 (local time) | Length: no recording | Status: completed',
      'NO TRANSCRIPT: ExtraBrain was not listening in this session, so there is nothing spoken to review.',
      'Complete export: yes',
      '',
      '--- End of transcript.',
      ''
    ].join('\n')
  )
})

test('find tells continued, typed-only and untitled sessions apart', () => {
  const items = [
    { id: 'a', summaryTitle: 'Long project', startedAt: STARTED, endedAt: STARTED + 3 * DAY + 600, status: 'completed' },
    { id: 'b', summaryTitle: 'Same day', startedAt: STARTED, endedAt: STARTED + 14 * 3600, status: 'completed' },
    { id: 'c', startedAt: STARTED, endedAt: STARTED, status: 'completed' },
    { id: 'd', summaryTitle: 'Half a day', startedAt: STARTED, endedAt: STARTED + 12 * 3600 - 60, status: 'completed' },
    { id: 'e', summaryTitle: 'Running', startedAt: STARTED, endedAt: null, status: 'recording' }
  ]
  const replies = {
    'sessions list': { stdout: JSON.stringify({ code: 0, data: { items, totalCount: items.length }, message: 'ok' }), status: 0 }
  }
  const result = run({ replies }, ['find'])
  assert.equal(result.status, 0)
  const when = 'Tue 27 Oct 2026, 09:05 UTC+00:00'
  assert.deepEqual(result.stdout.trimEnd().split('\n').slice(2), [
    `a | Long project | ${when} | spans 3 days | completed`,
    `b | Same day | ${when} | spans 14 hours | completed`,
    `c | (untitled, ${when}) | ${when} | no recording | completed`,
    `d | Half a day | ${when} | 719 min | completed`,
    `e | Running | ${when} | length unknown | recording`
  ])
})

test('find uses the title, last activity and match source a current app returns', () => {
  const items = [
    { id: 'a', title: 'Budget chat', summaryTitle: null, startedAt: STARTED, endedAt: STARTED, lastActivityAt: STARTED + 2 * DAY, transcriptCount: 0, status: 'completed', snippet: 'the  budget', snippetSource: 'messages' },
    { id: 'b', title: 'Vendor sync', summaryTitle: 'Vendor sync', startedAt: STARTED, endedAt: STARTED + 600, lastActivityAt: STARTED + 600, transcriptCount: 4, status: 'completed', snippet: 'budget', snippetSource: 'transcripts' }
  ]
  const replies = {
    'sessions search': { stdout: JSON.stringify({ code: 0, data: { items, totalCount: items.length }, message: 'ok' }), status: 0 }
  }
  const result = run({ replies }, ['find', 'budget'])
  assert.equal(result.status, 0)
  const when = 'Tue 27 Oct 2026, 09:05 UTC+00:00'
  assert.deepEqual(result.stdout.trimEnd().split('\n').slice(2), [
    `a | Budget chat | ${when} | no recording | completed | last active Thu 29 Oct 2026, 09:05 UTC+00:00`,
    '    match in typed message: the budget',
    `b | Vendor sync | ${when} | 10 min | completed`,
    '    match in transcript: budget'
  ])
})

test('read lists what was typed in a session with no transcript', () => {
  const meta = { id: 's4', title: 'Budget chat', startedAt: STARTED, endedAt: STARTED, status: 'completed' }
  const messages = [
    { id: 'm2', prompt: { contentId: 'long-1' }, createdAt: STARTED + 120 },
    { id: 'm1', prompt: 'What is  the budget?', createdAt: STARTED + 60 },
    { id: 'm3', prompt: null, actionName: 'Summarize', createdAt: STARTED + 180 }
  ]
  const spec = { meta, files: { ...files({ transcript: [] }), 'transcripts.jsonl': '', 'questions.jsonl': '', 'facts.jsonl': '', 'messages.jsonl': jsonl(messages) } }
  const result = run(spec, ['read', 's4'])
  assert.equal(result.stderr, '')
  assert.equal(
    result.stdout,
    [
      'SESSION s4',
      'Title: Budget chat',
      'Started: Tue 27 Oct 2026, 09:05 UTC+00:00 (local time) | Length: no recording | Status: completed',
      'NO TRANSCRIPT: ExtraBrain was not listening in this session, so there is nothing spoken to review. It holds 3 typed messages only.',
      'Complete export: yes',
      '',
      'What you typed or asked ExtraBrain (oldest first; not spoken):',
      '- [Tue 27 Oct 2026, 09:06 UTC+00:00] What is the budget?',
      '- [Tue 27 Oct 2026, 09:07 UTC+00:00] The long answer about the rollout.',
      '- [Tue 27 Oct 2026, 09:08 UTC+00:00] Summarize',
      '',
      '--- End of transcript.',
      ''
    ].join('\n')
  )
})
