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
//   spec.metaById   `sessions get` replies by session id, used before spec.meta; null is not found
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
if (key === 'sessions get') spec.metaById?.[args[2]] === null ? reply(9, null, 'Session was not found') : reply(0, spec.metaById?.[args[2]] ?? spec.meta)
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
      'Started: Tue 27 Oct 2026, 09:05 UTC+00:00 (local time) | Length: 30 min | Status: completed',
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
      'Transcript page 1 of 1. [mm:ss] is time from the start; "You" is the microphone.',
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
  assert.match(result.stdout, /^Started: date unknown \(local time\) \| Length: length unknown/m)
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

// ---- Newer apps: title, last activity, pins, typed chat and continued sessions ----------------

const ok = (data) => ({ stdout: JSON.stringify({ code: 0, data, message: 'ok' }), status: 0 })
// Fri 18 Dec 2026 09:00 UTC, four days after a session that started Mon 14 Dec 10:00 UTC
const RESUMED = Date.UTC(2026, 11, 18, 9, 0) / 1000
const FIRST = Date.UTC(2026, 11, 14, 10, 0) / 1000
const NEWER_FIELDS = { title: 'Vendor sync', lastActivityAt: STARTED + 30 * 60, pinnedAt: null, transcriptCount: 6 }

test('find on a newer app shows last listened, last activity, pins and sessions without a transcript', () => {
  const items = [
    { ...META, id: 'cont', title: 'Roadmap review', summaryTitle: 'Roadmap review', startedAt: FIRST, endedAt: FIRST + 1800, lastActivityAt: RESUMED + 160, pinnedAt: null, transcriptCount: 10 },
    { ...META, id: 'typed', title: 'Draft a budget plan', summaryTitle: null, summaryDescription: null, startedAt: RESUMED - 1800, endedAt: RESUMED - 1800, lastActivityAt: RESUMED - 1784, pinnedAt: null, transcriptCount: 0, snippet: 'Draft a budget plan', snippetSource: 'messages' },
    { ...META, ...NEWER_FIELDS, pinnedAt: RESUMED - 86400 }
  ]
  const list = run({ replies: { 'sessions list': ok({ items, totalCount: 3 }) } }, ['find'])
  assert.equal(list.status, 0)
  assert.equal(
    list.stdout,
    [
      'Most recent sessions: 3 of 3 (most recently active first)',
      'id | title | started | last listened | last active | length | status | notes',
      'cont | Roadmap review | Mon 14 Dec 2026, 10:00 UTC+00:00 | Mon 14 Dec 2026, 10:30 UTC+00:00 | Fri 18 Dec 2026, 09:02 UTC+00:00 | 30 min | completed | -',
      'typed | Draft a budget plan | Fri 18 Dec 2026, 08:30 UTC+00:00 | - | Fri 18 Dec 2026, 08:30 UTC+00:00 | length unknown | completed | no transcript, typed chat',
      's1 | Vendor sync | Tue 27 Oct 2026, 09:05 UTC+00:00 | Tue 27 Oct 2026, 09:35 UTC+00:00 | Tue 27 Oct 2026, 09:35 UTC+00:00 | 30 min | completed | pinned',
      ''
    ].join('\n')
  )
  const search = run({ replies: { 'sessions search': ok({ items: [items[1]], totalCount: 1 }) } }, ['find', 'budget'])
  assert.match(search.stdout, /^typed \| Draft a budget plan \|.*\| no transcript, typed chat\n {4}match \(typed chat\): Draft a budget plan$/m)
})

test('find on an older app keeps the old columns and wording', () => {
  const list = run({ replies: { 'sessions list': ok({ items: [META], totalCount: 1 }) } }, ['find'])
  assert.equal(
    list.stdout,
    ['Most recent sessions: 1 of 1 (newest first)', 'id | title | started | length | status', 's1 | Vendor sync | Tue 27 Oct 2026, 09:05 UTC+00:00 | 30 min | completed', ''].join('\n')
  )
  const search = run({ replies: { 'sessions search': ok({ items: [{ ...META, snippet: 'the rollout' }], totalCount: 1 }) } }, ['find', 'rollout'])
  assert.match(search.stdout, /\n {4}match: the rollout\n$/)
})

test('read on a newer app shows last activity and the pin, and keeps the transcript as before', () => {
  const old = run({ meta: META, files: files() }, ['read', 's1'])
  const newer = run({ meta: { ...META, ...NEWER_FIELDS, pinnedAt: RESUMED, counts: { transcripts: 6, messages: 0 } }, files: files() }, ['read', 's1'])
  assert.equal(newer.status, 0)
  assert.equal(
    newer.stdout,
    old.stdout.replace(
      'Started: Tue 27 Oct 2026, 09:05 UTC+00:00 (local time) | Length: 30 min | Status: completed',
      'Started: Tue 27 Oct 2026, 09:05 UTC+00:00 (local time) | Last active: Tue 27 Oct 2026, 09:35 UTC+00:00 | Length: 30 min | Status: completed | Pinned'
    )
  )
})

test('read names a typed-only session by its title and says an older CLI can not read its typed chat', () => {
  const meta = { ...META, summaryTitle: null, summaryDescription: null, endedAt: STARTED, ...NEWER_FIELDS, title: 'Draft a budget plan', lastActivityAt: STARTED + 16, transcriptCount: 0, counts: { transcripts: 0, messages: 1, analyses: 1 } }
  const result = run({ meta, files: { ...files({ transcript: [] }), 'questions.jsonl': '', 'facts.jsonl': '' } }, ['read', 's1'])
  assert.equal(result.status, 0)
  assert.equal(
    result.stdout,
    [
      'SESSION s1',
      'Title: Draft a budget plan',
      'Started: Tue 27 Oct 2026, 09:05 UTC+00:00 (local time) | Last active: Tue 27 Oct 2026, 09:05 UTC+00:00 | Length: length unknown | Status: completed',
      'Transcript: 0 lines, 0 from your microphone ("You"), others: none',
      'Typed chat: 1 message typed in the app, not shown: this extrabrain CLI can not read typed chat, and `extrabrain update` adds it.',
      'Complete export: yes',
      '',
      'Transcript page 1 of 1. [mm:ss] is time from the start; "You" is the microphone.',
      '(No transcript. This session holds only chat typed in the app, which this extrabrain CLI can not read.)',
      '--- End of transcript.',
      ''
    ].join('\n')
  )
})

test('read splits a continued session into parts instead of mixing them by time', () => {
  // Each listening run counts startTimeMs from zero; createdAt tells the runs apart.
  const row = (start, ms, who, content) => ({ startTimeMs: ms, createdAt: start + ms / 1000 + 2, audioSource: who === 'You' ? 'microphone' : 'system', speaker: who === 'You' ? null : who, content })
  const transcript = [
    row(RESUMED, 6000, 'You', 'and the dashboard.'),
    row(RESUMED, 4000, 'You', 'I will send the decision'),
    row(RESUMED, 1000, 'Maya', 'Picking this up again.'),
    row(FIRST, 7000, 'You', 'the list by Wednesday.'),
    row(FIRST, 5000, 'You', 'I will draft'),
    row(FIRST, 2000, 'Maya', 'Roadmap review.')
  ]
  // Listening last stopped on the second day, so endedAt minus startedAt is days, not the length.
  const meta = { ...META, startedAt: FIRST, endedAt: RESUMED + 600, title: 'Roadmap review', lastActivityAt: RESUMED + 600, pinnedAt: null, transcriptCount: 6 }
  const questions = jsonl([{ createdAt: RESUMED + 90, questionText: 'Which vendor?' }, { createdAt: FIRST + 40, questionText: 'Who drafts?' }])
  const result = run({ meta, files: { ...files({ transcript }), 'questions.jsonl': questions, 'facts.jsonl': '' } }, ['read', 's1'])
  assert.equal(result.status, 0)
  assert.match(result.stdout, /\| Length: at least 1 min in 2 parts \| Status: completed$/m)
  assert.match(
    result.stdout,
    /^Listened 2 times: part 1 started Mon 14 Dec 2026, 10:00 UTC\+00:00; part 2 started Fri 18 Dec 2026, 09:00 UTC\+00:00\. Times count from the start of each part\.$/m
  )
  // A later part starts when its first row was saved, so its question times can run a second or two short.
  assert.match(result.stdout, /\n- \[part 1, 00:40\] Who drafts\?\n- \[part 2, 01:28\] Which vendor\?\n/)
  assert.match(
    result.stdout,
    new RegExp(
      [
        'Transcript page 1 of 1\\. \\[mm:ss\\] is time from the start of its part; "You" is the microphone\\.',
        '--- Part 1, started Mon 14 Dec 2026, 10:00 UTC\\+00:00',
        '\\[part 1, 00:02\\] Maya: Roadmap review\\.',
        '\\[part 1, 00:05\\] You: I will draft the list by Wednesday\\.',
        '--- Part 2, started Fri 18 Dec 2026, 09:00 UTC\\+00:00',
        '\\[part 2, 00:01\\] Maya: Picking this up again\\.',
        '\\[part 2, 00:04\\] You: I will send the decision and the dashboard\\.',
        '--- End of transcript\\.'
      ].join('\\n')
    )
  )
})

test('read keeps one recording in one part when rows were saved a little late', () => {
  const transcript = [
    { startTimeMs: 600000, createdAt: STARTED + 600 + 40, audioSource: 'system', speaker: 'Dana', content: 'Later.' },
    { startTimeMs: 1000, createdAt: STARTED + 3, audioSource: 'microphone', content: 'Early.' }
  ]
  const result = run({ meta: META, files: files({ transcript }) }, ['read', 's1'])
  assert.doesNotMatch(result.stdout, /part|Listened/)
  assert.match(result.stdout, /\n\[00:01\] You: Early\.\n\[10:00\] Dana: Later\.\n/)
})

const current = (now, meta = { ...META, ...NEWER_FIELDS }) => run({ meta, replies: { 'sessions current': ok(now) } }, ['current'])

test('current shows the session open in a newer app, apart from the one listening', () => {
  const open = current({ activeSessionId: null, selectedSessionId: 's1', isListening: false })
  assert.equal(open.status, 0)
  assert.equal(
    open.stdout,
    [
      'Session open in the app:',
      'id | title | started | last listened | last active | length | status | notes',
      's1 | Vendor sync | Tue 27 Oct 2026, 09:05 UTC+00:00 | Tue 27 Oct 2026, 09:35 UTC+00:00 | Tue 27 Oct 2026, 09:35 UTC+00:00 | 30 min | completed | -',
      ''
    ].join('\n')
  )
  assert.deepEqual(open.calls, ['capabilities', 'sessions current', 'sessions get s1'])
  assert.match(current({ activeSessionId: 's1', selectedSessionId: 's1', isListening: true }).stdout, /^Session open in the app, listening now:$/m)
  const both = current({ activeSessionId: 's2', selectedSessionId: 's1', isListening: true })
  assert.match(both.stdout, /^Session listening now \(not the one open in the app\):$/m)
  assert.deepEqual(both.calls.slice(2), ['sessions get s1', 'sessions get s2'])
  assert.equal(current({ activeSessionId: null, selectedSessionId: null, isListening: false }).stdout, 'No session is open in the app.\n')
})

test('current on an older app shows the listening session, or says it reports nothing else', () => {
  const listening = current({ activeSessionId: 's1' }, META)
  assert.equal(
    listening.stdout,
    ['Session listening now:', 'id | title | started | length | status', 's1 | Vendor sync | Tue 27 Oct 2026, 09:05 UTC+00:00 | 30 min | completed', ''].join('\n')
  )
  const none = current({ activeSessionId: null }, META)
  assert.match(none.stdout, /^No session is listening now\. This ExtraBrain app reports only a session that is listening; run `find` to pick one\.\n$/)
  assert.deepEqual(none.calls, ['capabilities', 'sessions current'])
})

test('read lists typed chat that a newer CLI exported, oldest first, with long prompts from content files', () => {
  const long = 'Plan '.repeat(400).trim()
  const messages = jsonl([
    { id: 'm2', sessionId: 's1', prompt: { contentId: 'long-msg', totalChars: long.length }, actionId: null, actionName: null, attachments: [], analysisId: 'a2', createdAt: STARTED + 120 },
    { id: 'm1', sessionId: 's1', prompt: 'Summarize   the budget', actionId: 'act', actionName: 'Summary', attachments: [], analysisId: 'a1', createdAt: STARTED + 60 }
  ])
  const meta = { ...META, summaryTitle: null, summaryDescription: null, endedAt: STARTED, ...NEWER_FIELDS, title: 'Summarize the budget', transcriptCount: 0, counts: { transcripts: 0, messages: 2 } }
  const base = files({ transcript: [] })
  const manifest = JSON.stringify({ retrieval: { complete: true }, content: { 'long-msg': { file: 'content/long-msg.txt' } } })
  const spec = { meta, files: { ...base, 'manifest.json': manifest, 'content/long-msg.txt': long, 'questions.jsonl': '', 'facts.jsonl': '', 'messages.jsonl': messages } }
  const result = run(spec, ['read', 's1'])
  assert.equal(result.status, 0)
  assert.match(result.stdout, /^Typed chat: 2 messages typed in the app, listed below, not part of the transcript\.$/m)
  assert.match(
    result.stdout,
    new RegExp(
      [
        'Chat typed in the app \\(oldest first\\):',
        '- Tue 27 Oct 2026, 09:06 UTC\\+00:00: \\(action: Summary\\) Summarize the budget',
        `- Tue 27 Oct 2026, 09:07 UTC\\+00:00: ${'Plan '.repeat(300).slice(0, 1500)} \\[499 more characters\\]`
      ].join('\n')
    )
  )
  assert.match(result.stdout, /\n\(No transcript\. This session holds only the typed chat listed above\.\)\n--- End of transcript\.\n$/)
})

test('read on an older app through a newer CLI stays as before when messages were left out', () => {
  const manifest = JSON.stringify({ retrieval: { complete: true, omittedCollections: ['messages'] }, content: { 'long-1': { file: 'content/long-1.txt' } } })
  const before = run({ meta: META, files: files() }, ['read', 's1'])
  const after = run({ meta: META, files: { ...files(), 'manifest.json': manifest } }, ['read', 's1'])
  assert.equal(after.stdout, before.stdout)
})

test('find on a newer app does not report a continued session as days long', () => {
  const item = { ...META, ...NEWER_FIELDS, startedAt: FIRST, endedAt: RESUMED + 600, lastActivityAt: RESUMED + 600 }
  const result = run({ replies: { 'sessions list': ok({ items: [item], totalCount: 1 }) } }, ['find'])
  assert.match(result.stdout, /\| continued later, length unknown \| completed \| -$/m)
  const sameDay = { ...META, ...NEWER_FIELDS, endedAt: STARTED + 6 * 3600 }
  const short = run({ replies: { 'sessions list': ok({ items: [sameDay], totalCount: 1 }) } }, ['find'])
  assert.match(short.stdout, /\| 360 min \| completed \|/)
})

test('current through a newer CLI on an older app reads as an older app', () => {
  // CLI 0.1.17 and newer copy activeSessionId into selectedSessionId and add selectionReported: false.
  const none = current({ selectedSessionId: null, isListening: false, activeSessionId: null, selectionReported: false }, META)
  assert.match(none.stdout, /^No session is listening now\. This ExtraBrain app reports only a session that is listening/)
  const listening = current({ selectedSessionId: 's1', isListening: true, activeSessionId: 's1', selectionReported: false }, META)
  assert.match(listening.stdout, /^Session listening now:\n/)
})

test('a session that just started listening is not called typed chat', () => {
  const fresh = { ...META, ...NEWER_FIELDS, id: 's1', title: null, summaryTitle: null, summaryDescription: null, status: 'in_progress', endedAt: null, lastActivityAt: STARTED + 5, transcriptCount: 0 }
  const list = run({ replies: { 'sessions list': ok({ items: [fresh], totalCount: 1 }) } }, ['find'])
  assert.match(list.stdout, /^s1 \| \(untitled\) \| Tue 27 Oct 2026, 09:05 UTC\+00:00 \| listening now \| .* \| in_progress \| no transcript yet$/m)
  const empty = { ...files({ transcript: [] }), 'questions.jsonl': '', 'facts.jsonl': '' }
  const read = run({ meta: { ...fresh, counts: { transcripts: 0, messages: 0 } }, files: empty }, ['read', 's1'])
  assert.doesNotMatch(read.stdout, /typed/i)
  assert.match(read.stdout, /\n\(No transcript yet\. ExtraBrain is listening, and nothing has been transcribed\.\)\n--- End of transcript\.\n$/)
  const done = run({ meta: { ...fresh, status: 'completed', endedAt: STARTED + 5, counts: { transcripts: 0, messages: 0 } }, files: { ...empty, 'messages.jsonl': '' } }, ['read', 's1'])
  assert.match(done.stdout, /\n\(No transcript and no typed chat\.\)\n--- End of transcript\.\n$/)
})

test('read dates a listening run that started days after the session was typed in', () => {
  // Typed in on Mon 14 Dec, listened to on Fri 18 Dec.
  const row = (ms, who, content) => ({ startTimeMs: ms, endTimeMs: ms + 3000, createdAt: RESUMED + ms / 1000 + 5, audioSource: who === 'You' ? 'microphone' : 'system', speaker: who === 'You' ? null : who, content })
  const transcript = [row(70000, 'You', 'I will send it tomorrow.'), row(1000, 'Maya', 'Budget sync.')]
  const meta = { ...META, startedAt: FIRST, endedAt: RESUMED + 600, title: 'Budget', lastActivityAt: RESUMED + 600, pinnedAt: null, transcriptCount: 2, counts: { transcripts: 2, messages: 1 } }
  const result = run({ meta, files: { ...files({ transcript }), 'questions.jsonl': jsonl([{ createdAt: RESUMED + 40, questionText: 'When?' }]), 'facts.jsonl': '' } }, ['read', 's1'])
  assert.match(result.stdout, /\| Length: at least 1 min \| Status: completed$/m)
  assert.match(result.stdout, /^Listening started Fri 18 Dec 2026, 09:00 UTC\+00:00, after the session was started\. Times count from there\.$/m)
  // The listening start is estimated from save times, so it can run a second or two late.
  assert.match(result.stdout, /^- \[00:38\] When\?$/m)
  assert.match(result.stdout, /time from the start of listening;.*\n\[00:01\] Maya: Budget sync\.\n\[01:10\] You: I will send it tomorrow\.\n/)
})

test('read splits a quick stop and resume a couple of minutes later', () => {
  // Run 1 lasted 90 seconds; run 2 started 150 seconds after the session.
  const row = (start, ms, content) => ({ startTimeMs: ms, endTimeMs: ms + 2000, createdAt: start + ms / 1000 + 3, audioSource: 'microphone', content })
  const transcript = [row(STARTED + 150, 2000, 'run2-a'), row(STARTED, 88000, 'run1-b'), row(STARTED, 2500, 'run1-a')]
  const meta = { ...META, ...NEWER_FIELDS, counts: { transcripts: 3, messages: 0 } }
  const result = run({ meta, files: { ...files({ transcript }), 'questions.jsonl': '', 'facts.jsonl': '' } }, ['read', 's1'])
  assert.match(result.stdout, /\[part 1, 00:02\] You: run1-a\n\[part 1, 01:28\] You: run1-b\n--- Part 2, started .*\n\[part 2, 00:02\] You: run2-a\n/)
})

// ---- Picking the latest session and paging through more than 10 ------------------------------

const DAY = 86400
const session = (id, daysAgo, extra = {}) => ({ ...META, id, summaryTitle: `Meeting ${id}`, startedAt: STARTED - daysAgo * DAY, endedAt: STARTED - daysAgo * DAY + 1800, ...extra })
const listReply = (items) => ok({ items, totalCount: items.length })

test('latest on an older app passes over a finished session without a transcript, and one still listening', () => {
  const items = [session('live', 0, { status: 'in_progress', endedAt: null }), session('empty', 1), session('good', 2), session('older', 3)]
  const metaById = { empty: { ...items[1], counts: { transcripts: 0 } }, good: { ...items[2], counts: { transcripts: 12 } } }
  const result = run({ metaById, replies: { 'sessions list': listReply(items) } }, ['latest'])
  assert.equal(result.status, 0)
  assert.equal(
    result.stdout,
    [
      'Latest finished session with a transcript, among 4 sessions:',
      'id | title | started | length | status',
      'good | Meeting good | Sun 25 Oct 2026, 09:05 UTC+00:00 | 30 min | completed',
      'Skipped newer sessions (tell the user):',
      '- "Meeting live" (Tue 27 Oct 2026, 09:05 UTC+00:00): ExtraBrain is still listening to it',
      '- "Meeting empty" (Mon 26 Oct 2026, 09:05 UTC+00:00): it has no transcript',
      'Next: run this script again with: read good',
      ''
    ].join('\n')
  )
  // One list of up to 200, then one `sessions get` per finished session until one has a transcript.
  assert.deepEqual(result.calls, ['capabilities', 'sessions list --limit 200', 'sessions get empty', 'sessions get good'])
})

test('latest on an older app keeps a session whose transcript count is not sent', () => {
  const items = [session('a', 1), session('b', 2)]
  const result = run({ meta: { ...items[0] }, replies: { 'sessions list': listReply(items) } }, ['latest'])
  assert.match(result.stdout, /^a \| Meeting a \|/m)
  assert.doesNotMatch(result.stdout, /Skipped/)
})

test('latest on a newer app picks the latest listening among sessions with a transcript, without extra reads', () => {
  const newer = (id, daysAgo, extra) => session(id, daysAgo, { title: `Meeting ${id}`, lastActivityAt: STARTED - daysAgo * DAY + 1800, pinnedAt: null, transcriptCount: 5, ...extra })
  const items = [
    newer('typed', 0, { transcriptCount: 0, endedAt: STARTED, lastActivityAt: STARTED + 60 }),
    // Typed in today, but last listened to five days ago.
    newer('old-call', 5, { lastActivityAt: STARTED + 30 }),
    newer('yesterday', 1),
    newer('older', 2)
  ]
  const result = run({ replies: { 'sessions search': listReply(items) } }, ['latest', 'sync'])
  assert.equal(result.status, 0)
  assert.match(result.stdout, /^Latest finished session with a transcript, among 4 sessions matching "sync":\nid \| title \| started \| last listened/)
  assert.match(result.stdout, /^yesterday \| Meeting yesterday \|/m)
  assert.match(result.stdout, /^Skipped newer sessions \(tell the user\):\n- "Meeting typed" \(Tue 27 Oct 2026, 09:05 UTC\+00:00\): it has no transcript\nNext: run this script again with: read yesterday\n$/m)
  assert.deepEqual(result.calls, ['capabilities', 'sessions search --limit 200 sync'])
})

test('latest says when no finished session has a transcript and shows the newest', () => {
  const items = [session('live', 0, { status: 'in_progress', endedAt: null }), session('empty', 1)]
  const result = run({ meta: { counts: { transcripts: 0 } }, replies: { 'sessions list': listReply(items) } }, ['latest'])
  assert.equal(result.status, 0)
  assert.match(result.stdout, /^No finished session with a transcript among 2 sessions\.\nNewest sessions: 2 of 2 \(newest first\)\n/)
  assert.match(result.stdout, /^live \| Meeting live \|.*\| in_progress$/m)
})

test('find shows 10 sessions a page and prints the command for the next page', () => {
  const items = Array.from({ length: 23 }, (_, i) => session(`s${i + 1}`, i))
  const reply = (limit) => ok({ items: items.slice(0, limit), totalCount: items.length })
  const first = run({ replies: { 'sessions list': reply(10) } }, ['find'])
  assert.match(first.stdout, /^Most recent sessions: 10 of 23 \(newest first\)\n/)
  assert.match(first.stdout, /\n--- 13 more\. Next 10: run this script again with: find --page 2\n$/)
  const third = run({ replies: { 'sessions search': reply(30) } }, ['find', 'weekly', 'sync', '--page', '3'])
  assert.deepEqual(third.calls, ['capabilities', 'sessions search --limit 30 weekly sync'])
  assert.match(third.stdout, /^Sessions matching "weekly sync": 21-23 of 23 \(newest first\)\n/)
  assert.match(third.stdout, /^s21 \| /m)
  assert.doesNotMatch(third.stdout, /^s20 \| |--- /m)
})

test('find rejects options it does not have instead of searching for them', () => {
  const result = run({}, ['find', 'standup', '--limit', '20'])
  assert.equal(result.status, 2)
  assert.equal(result.stdout, 'ERROR: Unknown option --limit. Usage: find [words...] [--page <n>]\n')
  assert.deepEqual(result.calls, [])
  assert.equal(run({}, ['find', '--page', '0']).status, 2)
})

test('latest on a newer app prefers a title, summary or transcript match over one only in an app answer', () => {
  const newer = (id, daysAgo, extra) => session(id, daysAgo, { title: `Meeting ${id}`, lastActivityAt: STARTED - daysAgo * DAY + 1800, pinnedAt: null, transcriptCount: 5, ...extra })
  const items = [
    newer('one-on-one', 1, { title: '1:1 with Sam', snippet: 'Summarize what I missed at standup', snippetSource: 'analyses' }),
    newer('standup', 2, { title: 'Daily standup', snippet: 'Daily standup', snippetSource: 'summary' })
  ]
  const result = run({ replies: { 'sessions search': listReply(items) } }, ['latest', 'standup'])
  assert.match(result.stdout, /^standup \| Daily standup \|.*\n {4}match \(app summary\): Daily standup\n/m)
  assert.match(result.stdout, /\nNewer sessions that only mention the words \(not the one asked for\):\n- "1:1 with Sam" \(Mon 26 Oct 2026, 09:05 UTC\+00:00\): "standup" appears only in its app answer\nNext:/)
  assert.doesNotMatch(result.stdout, /confirm/)

  const onlyWeak = run({ replies: { 'sessions search': listReply([items[0]]) } }, ['latest', 'standup'])
  assert.match(onlyWeak.stdout, /^one-on-one \| 1:1 with Sam \|.*\n {4}match \(app answer\): Summarize what I missed at standup\nThe words match only its app answer, not a title, summary or transcript: ask the user to confirm this is the session before you read it\.\n/m)
})

test('latest with words that match nothing says what to try next', () => {
  const result = run({ replies: { 'sessions search': listReply([]) } }, ['latest', 'board', 'offsite'])
  assert.equal(result.status, 0)
  assert.equal(result.stdout, 'No sessions match "board offsite". Try fewer or other words, or run `latest` with no words.\n')
})

test('latest on an older app skips a session deleted while it runs, and asks about only the newest few', () => {
  const items = [session('gone', 1), session('good', 2)]
  const result = run({ metaById: { gone: null, good: { ...items[1], counts: { transcripts: 3 } } }, replies: { 'sessions list': listReply(items) } }, ['latest'])
  assert.equal(result.status, 0)
  assert.match(result.stdout, /^good \| Meeting good \|/m)
  assert.match(result.stdout, /\n- "Meeting gone" \(Mon 26 Oct 2026, 09:05 UTC\+00:00\): it was deleted while this ran\n/)

  const empties = Array.from({ length: 8 }, (_, i) => session(`e${i}`, i))
  const capped = run({ meta: { counts: { transcripts: 0 } }, replies: { 'sessions list': listReply(empties) } }, ['latest'])
  assert.equal(capped.calls.filter((call) => call.startsWith('sessions get')).length, 5)
  assert.match(capped.stdout, /^No finished session with a transcript among the newest 5 sessions checked\.\n/)
  assert.match(capped.stdout, /\nOlder sessions were not checked: run `find` to list them\.\n$/)
})

test('find quotes the words in the next-page command and says when it can page no further', () => {
  const items = Array.from({ length: 205 }, (_, i) => session(`s${i + 1}`, i))
  const reply = (limit) => ok({ items: items.slice(0, limit), totalCount: items.length })
  const first = run({ replies: { 'sessions search': reply(10) } }, ['find', 'weekly', 'sync'])
  assert.match(first.stdout, /\n--- 195 more\. Next 10: run this script again with: find "weekly sync" --page 2\n$/)
  const last = run({ replies: { 'sessions list': reply(200) } }, ['find', '--page', '20'])
  assert.match(last.stdout, /\n--- 5 more, but find can not page past the 200 most recent sessions\. Search with words that name the session instead\.\n$/)
})

test('latest on an older app prefers a title or summary match over a newer one only in a transcript', () => {
  const items = [
    session('planning', 1, { summaryTitle: 'Q1 planning', summaryDescription: 'Launch plan.', snippet: 'as I said at standup this morning' }),
    session('standup', 2, { summaryTitle: 'Daily standup', snippet: 'Daily standup' })
  ]
  const result = run({ meta: { counts: { transcripts: 4 } }, replies: { 'sessions search': listReply(items) } }, ['latest', 'standup'])
  assert.match(result.stdout, /^standup \| Daily standup \|.*\n {4}match \(app summary\): Daily standup\n/m)
  assert.match(result.stdout, /\nNewer sessions that only mention the words \(not the one asked for\):\n- "Q1 planning" \(Mon 26 Oct 2026, 09:05 UTC\+00:00\): "standup" appears only in its transcript\nNext:/)
  // Only the summary match was asked about.
  assert.deepEqual(result.calls, ['capabilities', 'sessions search --limit 200 standup', 'sessions get standup'])

  const onlySpoken = run({ meta: { counts: { transcripts: 4 } }, replies: { 'sessions search': listReply([items[0]]) } }, ['latest', 'standup'])
  assert.match(onlySpoken.stdout, /\n {4}match \(transcript\): as I said at standup this morning\nThe words are in its transcript, not its title or summary: check that the match fits what the user asked\.\n/)
})
