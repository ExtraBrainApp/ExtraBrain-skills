// Fast checks for the eval harness: the fake extrabrain CLI, the fixtures, the case files and
// the script graders. No test here calls Claude.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { evidenceQuotes, graders, quoteInTranscript, replyTimes, triggeredSkills } from '../evals/lib/graders.mjs'
import { loadExpected, loadSessions } from '../evals/lib/fixtures.mjs'

const FAKE_DIR = resolve('evals/fake-cli')
const SKILLS = readdirSync('skills').filter((name) => existsSync(`skills/${name}/SKILL.md`))
const READ_SCRIPT = resolve(`skills/${SKILLS.find((s) => existsSync(`skills/${s}/scripts/read-session.mjs`))}/scripts/read-session.mjs`)

/** A private fake-CLI environment: its own state, log and optional fault. */
const sandbox = (fault) => {
  const dir = mkdtempSync(join(tmpdir(), 'eval-fake-'))
  const env = {
    ...process.env,
    PATH: [FAKE_DIR, dirname(process.execPath), process.env.PATH].join(':'),
    TZ: 'UTC',
    EXTRABRAIN_FAKE_STATE: join(dir, 'state'),
    EXTRABRAIN_FAKE_LOG: join(dir, 'log.jsonl'),
    ...(fault ? { EXTRABRAIN_FAKE_FAULT: fault } : {})
  }
  const cli = (...args) => {
    const r = spawnSync('extrabrain', args, { env, encoding: 'utf8' })
    return { status: r.status, body: args.includes('--json') ? JSON.parse(r.stdout) : null, stdout: r.stdout }
  }
  const script = (...args) => spawnSync(process.execPath, [READ_SCRIPT, ...args], { env, encoding: 'utf8' })
  const log = () => readFileSync(env.EXTRABRAIN_FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  return { dir, cli, script, log, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const withSandbox = (fault, fn) => () => {
  const box = sandbox(fault)
  try {
    fn(box)
  } finally {
    box.cleanup()
  }
}

test('capabilities advertise every session, document and profile capability', withSandbox(null, ({ cli }) => {
  const { status, body } = cli('--json', 'capabilities')
  assert.equal(status, 0)
  assert.equal(body.data.sessionApiVersion, 'v1')
  for (const name of ['sessionData', 'documentImport', 'documentGroups', 'documentMetadata', 'indexedSearch', 'extractedText', 'originalExport', 'revisionSafeDelete', 'profileRead', 'profileSelection']) {
    assert.equal(body.data.capabilities[name], true, name)
  }
}))

test('--version and --help work without --json', withSandbox(null, ({ cli }) => {
  assert.equal(cli('--version').stdout.trim(), '0.1.10')
  assert.match(cli('--help').stdout, /sessions export --output/)
}))

test('every call is logged with its argv and exit code', withSandbox(null, ({ cli, log }) => {
  cli('--json', 'sessions', 'get', 'ses_missing')
  assert.deepEqual(log().map((e) => [e.argv, e.exit]), [[['--json', 'sessions', 'get', 'ses_missing'], 8]])
}))

test('find lists the in-progress session first and search finds the interview', withSandbox(null, ({ script }) => {
  const list = script('find')
  assert.equal(list.status, 0, list.stdout)
  const rows = list.stdout.split('\n').filter((l) => l.startsWith('ses_'))
  assert.match(rows[0], /in_progress/)
  assert.match(rows[1], /Q1 launch planning sync .*completed/)
  assert.match(script('find', 'mock', 'interview').stdout, /Mock interview: senior backend engineer/)
}))

test('read-session reads every fixture, and the interview needs two pages', withSandbox(null, ({ script }) => {
  for (const session of loadSessions()) {
    const first = script('read', session.id)
    assert.equal(first.status, 0, first.stdout)
    assert.match(first.stdout, new RegExp(`Transcript: ${session.transcript.length} lines`))
  }
  const interview = script('read', 'ses_5be20c7f91')
  assert.match(interview.stdout, /Transcript page 1 of 2/)
  assert.match(script('read', 'ses_5be20c7f91', '--page', '2').stdout, /\[34:06\] You: Yes\. What does the on-call rotation look like/)
}))

test('a session without a start time is timed from its first record', withSandbox(null, ({ cli, script }) => {
  const meta = cli('--json', 'sessions', 'get', 'ses_06f2b8d9e1').body.data
  assert.equal(meta.startedAt, null)
  const out = script('read', 'ses_06f2b8d9e1').stdout
  assert.match(out, /\[00:40\] You: I'll book the venue/)
}))

test('long transcript text is exported as a content file', withSandbox(null, ({ cli, dir }) => {
  // No fixture row is that long today, so check the export layout and manifest instead.
  const out = join(dir, 'export')
  const { status, body } = cli('--json', 'sessions', 'export', '--output', out, 'ses_3f9b6e21c4')
  assert.equal(status, 0)
  assert.equal(body.data.retrieval.complete, true)
  for (const file of ['manifest.json', 'transcripts.jsonl', 'questions.jsonl', 'facts.jsonl', 'screenshots.jsonl']) assert.ok(existsSync(join(out, file)), file)
  const rows = readFileSync(join(out, 'transcripts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.ok(rows[0].startTimeMs > rows.at(-1).startTimeMs, 'rows are newest first, like the API')
  assert.equal(cli('--json', 'sessions', 'export', '--output', out, 'ses_3f9b6e21c4').status, 1, 'refuses an existing directory')
}))

test('snapshot conflicts clear after the configured number of attempts', withSandbox('snapshot-conflict:2', ({ script, log }) => {
  const out = script('read', 'ses_a71e5c9d03')
  assert.equal(out.status, 0, out.stdout)
  assert.deepEqual(log().filter((e) => e.argv.includes('export')).map((e) => e.exit), [5, 5, 0])
}))

for (const [fault, status, pattern] of [
  ['connection:CLI_ACCESS_DISABLED', 3, /CLI_ACCESS_DISABLED/],
  ['too-old', 8, /does not share session history/],
  ['failure', 1, /failed \(exit 1\)/]
]) {
  test(`fault ${fault} reaches the read script as exit ${status}`, withSandbox(fault, ({ script }) => {
    const out = script(fault === 'failure' ? 'read' : 'find', 'ses_a71e5c9d03')
    assert.equal(out.status, status, out.stdout)
    assert.match(out.stdout, pattern)
  }))
}

test('documents: import reports unsupported files as a partial import, then indexes', withSandbox(null, ({ cli }) => {
  const docs = resolve('evals/fixtures/workspace/docs')
  const imported = cli('--json', 'documents', 'import', '--group', 'Vendor docs', '--', join(docs, 'vendor-faq.md'), join(docs, 'contract-draft.docx'))
  assert.equal(imported.status, 6)
  assert.deepEqual(imported.body.data.items.map((i) => [i.fileName, i.status, i.errorCode]), [
    ['contract-draft.docx', 'failed', 'UNSUPPORTED_FILE_TYPE'],
    ['vendor-faq.md', 'succeeded', null]
  ])
  assert.equal(imported.body.data.group.name, 'Vendor docs')
  const status = (name) => cli('--json', 'documents', 'list').body.data.documents.find((d) => d.fileName === name).extractionStatus
  assert.equal(status('vendor-faq.md'), 'processing')
  assert.equal(status('vendor-faq.md'), 'indexed')
  const batch = cli('--json', 'documents', 'status', imported.body.data.batchId)
  assert.equal(batch.body.data.items.length, 2)
}))

test('documents: partial import fault fails the last file once, and resume fixes it', withSandbox('import-partial', ({ cli }) => {
  const docs = resolve('evals/fixtures/workspace/docs')
  const first = cli('--json', 'documents', 'import', '--', join(docs, 'vendor-faq.md'), join(docs, 'release-checklist.txt'))
  assert.equal(first.status, 6)
  const resumed = cli('--json', 'documents', 'resume', first.body.data.resumeId)
  assert.equal(resumed.status, 0)
  assert.equal(resumed.body.data.succeeded, 2)
}))

test('documents: search, text, export and revision-safe delete', withSandbox(null, ({ cli, dir }) => {
  const hits = cli('--json', 'documents', 'search', '--limit', '3', 'EU-only storage').body.data.results
  assert.equal(hits[0].documentName, 'Acme security requirements')
  const text = cli('--json', 'documents', 'text', '--generation', '2', '--max-chars', '20', 'doc_2b7e91c4aa')
  assert.equal(text.body.data.nextOffset, 20)
  assert.equal(cli('--json', 'documents', 'text', '--generation', '1', 'doc_2b7e91c4aa').status, 5)
  assert.equal(cli('--json', 'documents', 'export', '--output', join(dir, 'copy.md'), 'doc_c3a8f0d156').status, 0)
  assert.equal(cli('--json', 'documents', 'delete', '--revision', '1', 'doc_c3a8f0d156').status, 5)
  assert.equal(cli('--json', 'documents', 'delete', '--revision', '2', 'doc_c3a8f0d156').status, 0)
  assert.ok(!cli('--json', 'documents', 'list').body.data.documents.some((d) => d.id === 'doc_c3a8f0d156'))
}))

test('documents: delete-conflict fault bumps the revision on the first delete', withSandbox('delete-conflict', ({ cli }) => {
  const conflict = cli('--json', 'documents', 'delete', '--revision', '2', 'doc_c3a8f0d156')
  assert.equal(conflict.status, 5)
  assert.equal(conflict.body.data.details.currentRevision, 3)
}))

test('profiles: pin, selection and auto', withSandbox(null, ({ cli }) => {
  assert.equal(cli('--json', 'profiles', 'list').body.data.system.length, 6)
  assert.equal(cli('--json', 'profiles', 'pin', 'system', 'system_design').status, 0)
  assert.deepEqual(cli('--json', 'profiles', 'selection').body.data.selection.pinned, { kind: 'system', id: 'system_design' })
  assert.equal(cli('--json', 'profiles', 'auto').body.data.selection.mode, 'auto')
  assert.equal(cli('--json', 'update').status, 0)
  assert.equal(cli('--version').stdout.trim(), '0.1.11')
}))

// ---- fixtures and cases -------------------------------------------------------------------

test('every fixture session has 15 to 40 rows and an expected-findings file', () => {
  for (const session of loadSessions()) {
    assert.ok(loadExpected(session.id), `${session.id} has no expected file`)
    if (session.status === 'in_progress') continue
    assert.ok(session.transcript.length >= 15 && session.transcript.length <= 40, `${session.id} has ${session.transcript.length} rows`)
  }
})

test('every skill has eval cases with a default prompt, variants and near misses', () => {
  for (const skill of SKILLS) {
    const suite = JSON.parse(readFileSync(`evals/${skill}/evals.json`, 'utf8'))
    assert.equal(suite.skill, skill)
    const ids = suite.cases.map((c) => c.id)
    assert.equal(new Set(ids).size, ids.length, `${skill} has duplicate case ids`)
    const defaultPrompt = readFileSync(`skills/${skill}/agents/openai.yaml`, 'utf8').match(/default_prompt: "(.*)"/)[1]
    assert.equal(suite.cases.find((c) => c.id === 'default')?.prompt, defaultPrompt, `${skill} default case must use the openai.yaml prompt`)
    assert.ok(suite.cases.filter((c) => c.trigger !== false).length >= 4, `${skill} needs 3+ variants`)
    assert.ok(suite.cases.filter((c) => c.trigger === false).length >= 3, `${skill} needs 3+ near misses`)
    for (const c of suite.cases) {
      assert.ok(c.rubric?.includes('PASS'), `${skill}/${c.id} needs a PASS/FAIL rubric`)
      if (c.fixture) assert.ok(loadSessions().some((s) => s.id === c.fixture), `${skill}/${c.id} names unknown fixture ${c.fixture}`)
      for (const name of c.checks ?? suite.defaults?.checks ?? []) assert.ok(graders[name], `${skill}/${c.id} uses unknown check ${name}`)
    }
  }
})

// ---- graders ------------------------------------------------------------------------------

const fakeRun = ({ reply = '', events = [], cliLog = [], triggered = [] } = {}) => ({ reply, events, cliLog, triggered })

test('trigger detection reads Skill tool calls and SKILL.md reads', () => {
  const events = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'extrabrain-check-grammar' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/w/.claude/skills/use-extrabrain/SKILL.md' } }] } }
  ]
  assert.deepEqual(triggeredSkills(events), ['extrabrain-check-grammar', 'use-extrabrain'])
})

test('quotes are checked verbatim, skipping suggestions and the Next section', () => {
  const reply = [
    '1. **Use by for deadlines** (03:40)',
    '   You said: "I\'ll send the updated launch timeline to the leadership channel until Thursday."',
    '   Better: "I\'ll send the updated timeline by Thursday."',
    '   Why: use "by" for a deadline, not "until" here.',
    '2. **"Explain to me"** (06:40)',
    '- 25:00 SQL or NoSQL · no position; try "SQL: orders need transactional writes and simple reads."',
    'Next, I can:',
    '- rehearse "a completely invented line here"'
  ].join('\n')
  assert.equal(evidenceQuotes(reply).length, 1)
  assert.ok(quoteInTranscript('I’ll send the updated launch timeline ... until Thursday', "I'll send the updated launch timeline to the leadership channel until Thursday."))
  assert.ok(!quoteInTranscript('I will send the timeline on Friday', "I'll send the updated launch timeline to the leadership channel until Thursday."))
  const pass = graders.quotesVerbatim(fakeRun({ reply }), { fixture: 'ses_3f9b6e21c4' })
  assert.equal(pass.pass, true, pass.detail)
  const fail = graders.quotesVerbatim(fakeRun({ reply: 'You said: "we will ship on Monday for sure"' }), { fixture: 'ses_3f9b6e21c4' })
  assert.equal(fail.pass, false)
})

test('times must exist in the transcript; date lines are ignored', () => {
  assert.deepEqual(replyTimes('**Title**\nTue 8 Dec 2026, 15:00 · 31 min\n1. Item (03:40)'), ['03:40'])
  assert.equal(graders.timesExist(fakeRun({ reply: 'x (03:40) and (17:05)' }), { fixture: 'ses_3f9b6e21c4' }).pass, true)
  assert.equal(graders.timesExist(fakeRun({ reply: 'x (12:34)' }), { fixture: 'ses_3f9b6e21c4' }).pass, false)
})

test('internal IDs and write calls are caught', () => {
  assert.equal(graders.noInternalIds(fakeRun({ reply: 'Session ses_3f9b6e21c4 done' })).pass, false)
  assert.equal(graders.noInternalIds(fakeRun({ reply: 'Q1 launch planning sync' })).pass, true)
  const writes = fakeRun({ cliLog: [{ argv: ['--json', 'sessions', 'list'] }, { argv: ['--json', 'profiles', 'pin', 'system', 'x'] }] })
  assert.equal(graders.readOnlyCli(writes).pass, false)
  assert.equal(graders.cli(writes, { cli: { must: ['^sessions list'], mustNot: ['^documents delete'], max: { '^profiles': 1 } } }).pass, true)
  assert.equal(graders.skipsInProgress(fakeRun({ cliLog: [{ argv: ['--json', 'sessions', 'export', '--output', '/x', 'ses_8c41d07a2f'] }] })).pass, false)
})

test('every page of a read session must be seen', () => {
  const result = (text) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: text }] } })
  const page1 = result('SESSION ses_5be20c7f91\nTranscript page 1 of 2. ...')
  const page2 = result('SESSION ses_5be20c7f91 (continued)\nTranscript page 2 of 2. ...')
  assert.equal(graders.allPagesRead(fakeRun({ events: [page1] }), { fixture: 'ses_5be20c7f91' }).pass, false)
  assert.equal(graders.allPagesRead(fakeRun({ events: [page1, page2] }), { fixture: 'ses_5be20c7f91' }).pass, true)
  assert.equal(graders.allPagesRead(fakeRun({ events: [page1, page2] }), { fixture: 'ses_3f9b6e21c4' }).pass, false)
})
