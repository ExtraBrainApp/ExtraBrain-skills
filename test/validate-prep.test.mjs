import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const PYTHON = spawnSync('python3', ['--version']).status === 0 ? 'python3' : null
const skip = PYTHON ? false : 'python3 is not installed, so the validate_prep.py tests cannot run'

const validate = (skill, files) => {
  const dir = mkdtempSync(join(tmpdir(), 'validate-prep-'))
  try {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
    return runValidator(skill, dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const runValidator = (skill, dir) =>
  spawnSync(PYTHON, ['-I', resolve(`skills/${skill}/scripts/validate_prep.py`), dir], { encoding: 'utf8' })

const FILLER =
  'This paragraph gives the concrete detail a candidate needs in the room, with real numbers, ' +
  'named technologies and the trade-off behind each choice, as reported in [S1]. '
const filler = (count = 2) => FILLER.repeat(count).trim()

const SOURCE_LISTS = {
  bracket: '[S1] https://example.com/engineering-blog\n[S2] https://example.com/scale-talk',
  dashed: '- [S1] https://example.com/engineering-blog\n- [S2] https://example.com/scale-talk',
  numbered: '1. [S1] https://example.com/engineering-blog\n2. [S2] https://example.com/scale-talk',
  numberedPlain: '1. https://example.com/engineering-blog\n2. https://example.com/scale-talk'
}

// --- extrabrain-prepare-system-design-interview -----------------------------------------------

const SYSTEM_DESIGN = 'extrabrain-prepare-system-design-interview'

const PROBLEM_SECTIONS = {
  'Why this fits': '',
  'Interview prompt': '',
  'Clarifying questions': '',
  Requirements: '',
  'Scale estimation':
    '**Say aloud:** "Acme has 10 million users [S1]. I\'ll assume two writes a day each, about 230 a second, ' +
    'and 1 KB per write, so 20 GB a day."\n\nPeak write QPS is 12,000 per second; 2 TB raw, 6 TB with 3x replication.',
  'API design':
    '| Method | Path |\n|---|---|\n| POST | /v1/streaks |\n\n```http\nPOST /v1/streaks\n```\n\n' +
    'Writes take an idempotency key.',
  'Data model and schema': '```sql\nCREATE TABLE streaks (user_id BIGINT PRIMARY KEY);\n```\n\nOne index on user_id.',
  'Storage choice': '',
  'High-level architecture':
    '```d2\ndirection: down\nclient -> api: sends request\napi -> db: writes row\n```\n\n' +
    '1. The client calls the API.\n2. The API writes the row.',
  'Read/write path and consistency': '',
  Caching: '',
  'Sharding, partitioning and replication': '',
  'Async processing, queues and fan-out': '',
  'Search and indexing': '',
  'Security, auth, rate limiting and abuse': '',
  'Reliability, monitoring and SLOs': '',
  'Deep dives': '',
  'Bottlenecks, trade-offs and evolution': '',
  'Company-specific twists': '',
  'Follow-up questions': [1, 2, 3, 4, 5, 6].map((n) => `${n}. Follow-up ${n}? Answer ${n}.`).join('\n'),
  '45-minute walkthrough': '0-5 min clarify.\n\n5-10 estimate.\n\n10-20 design.\n\n20-38 deep dives.\n\n38-45 wrap up.'
}

const problemFile = (n, sources, extra = '') => {
  const sections = Object.entries(PROBLEM_SECTIONS).map(
    ([title, body], i) => `## ${i + 1}. ${title} - Streaks ${n}\n${title === 'Scale estimation' ? `${body}\n\n${filler()}` : `${filler()}\n\n${body}`}${i === 0 ? extra : ''}\n`
  )
  sections.push(`## 22. Sources - Streaks ${n}\n${sources}\n`)
  return `# Acme: Streaks ${n}\n\n**Likelihood:** High\n\n${sections.join('\n')}`
}

const companyBrief = (sources, extra = '') =>
  [
    '# Acme: Company brief',
    `## What Acme builds\n${filler(1)}${extra}`,
    `## Scale\n${filler(1)}`,
    `## Engineering signals\n${filler(1)}`,
    `## Interview format\n${filler(1)}`,
    `## The five practice problems\n${[1, 2, 3, 4, 5].map((n) => `${n}. Streaks ${n}`).join('\n')}`,
    `## Preparation plan\n${filler(1)}`,
    `## Sources\n${sources}`
  ].join('\n\n') + '\n'

const systemDesignPrep = ({ sources = SOURCE_LISTS.bracket, problemExtra = '', briefExtra = '' } = {}) => {
  const files = { '00-acme-company-brief.md': companyBrief(sources, briefExtra) }
  for (let n = 1; n <= 5; n++) files[`0${n}-acme-streaks-${n}.md`] = problemFile(n, sources, problemExtra)
  return files
}

// The load estimate the user can say out loud, with the source or assumption behind each number.
const withEstimate = (from, to) => {
  const files = systemDesignPrep()
  const name = '01-acme-streaks-1.md'
  assert.ok(files[name].includes(from))
  files[name] = files[name].replace(from, to)
  return validate(SYSTEM_DESIGN, files).stdout
}

for (const [label, from, to, problem] of [
  ['no spoken estimate', '**Say aloud:**', '', /must open with a '\*\*Say aloud:\*\*' load estimate/],
  ['no requests per second', 'about 230 a second', 'quite a lot', /load estimate needs requests per second/],
  ['no storage', 'and 1 KB per write, so 20 GB a day', 'and small writes', /load estimate needs storage/],
  ['a second region instead of a rate', 'about 230 a second', 'and a second region', /load estimate needs requests per second/],
  ['a storage unit without a number', 'and 1 KB per write, so 20 GB a day', 'and some GB', /load estimate needs storage/],
  ['a paragraph in front of it', '**Say aloud:**', 'The math comes first.\n\n**Say aloud:**', /must open with a/],
  ['no source or assumption', "[S1]. I'll assume two", '. Two', /must say where its numbers come from/]
]) {
  test(`${SYSTEM_DESIGN}: a load estimate with ${label} fails`, { skip }, () => assert.match(withEstimate(from, to), problem))
}

for (const [label, from, to] of [
  ['storage without a space', 'so 20 GB a day', 'so 20GB a day'],
  ['a blank line after the label', '**Say aloud:** ', '**Say aloud:**\n\n'],
  ['a rate named before its number', 'about 230 a second', 'so QPS is about 230'],
  ['storage in words', '1 KB per write, so 20 GB a day', '1 kilobyte per write, so 20 gigabytes a day']
]) {
  test(`${SYSTEM_DESIGN}: a load estimate with ${label} passes`, { skip }, () => assert.match(withEstimate(from, to), /^OK:/))
}

// --- extrabrain-prepare-interview ---------------------------------------------------------------

const INTERVIEW = 'extrabrain-prepare-interview'

const topicFile = (n, sources, extra = '') =>
  [
    `# Acme backend: Cheat sheet ${n}`,
    '**Kind:** cheatsheet',
    `## Why it matters - Sheet ${n}\n${filler()}${extra}`,
    `## Quick reference - Sheet ${n}\n${filler()}\n\n- Item one\n- Item two`,
    `## Likely questions - Sheet ${n}\n${filler()}\n\n${[1, 2, 3, 4, 5, 6].map((q) => `${q}. Question ${q}?`).join('\n')}`,
    `## Sources - Sheet ${n}\n${sources}`
  ].join('\n\n') + '\n'

const interviewBrief = (sources, extra = '') =>
  [
    '# Acme backend: Interview brief',
    `## The interview\n${filler(1)}${extra}`,
    `## What they will assess\n${filler(1)}`,
    `## Research summary\n${filler(1)}`,
    `## Preparation files\n${[1, 2, 3].map((n) => `${n}. Cheat sheet ${n}`).join('\n')}`,
    `## Preparation plan\n${filler(1)}`,
    `## Questions to ask them\n1. First?\n2. Second?\n3. Third?`,
    `## Sources\n${sources}`
  ].join('\n\n') + '\n'

const interviewPrep = ({ sources = SOURCE_LISTS.bracket, problemExtra = '', briefExtra = '' } = {}) => {
  const files = { '00-acme-brief.md': interviewBrief(sources, briefExtra) }
  for (let n = 1; n <= 3; n++) files[`0${n}-acme-sheet-${n}.md`] = topicFile(n, sources, problemExtra)
  return files
}

// One file per kind with a single item in every list, so nothing pads a round that needs no more.
const SMALL_KINDS = {
  questions: { 'Q1. Why us?': '**Model answer:** Your ledger work.', 'Common mistakes': 'Rambling.' },
  stories: {
    'Competency map': '| Competency | Story |\n|---|---|\n| Ownership | 1 |',
    'Story 1. Ledger': '**Situation:** a. **Action:** b. **Result:** c.',
    'Likely questions': '1. A hard project? Story 1.'
  },
  case: {
    Prompt: 'Design a ledger.', 'Clarifying questions': 'Scale?', Approach: 'Simple first.', 'Model answer': 'Two tables.',
    'Trade-offs and alternatives': 'One store.', 'Follow-ups': '1. Failover? A replica.', 'Timed walkthrough': '0-5 a, 5-20 b, 20-45 c.'
  }
}
const smallTopic = (n, kind, drop) =>
  [`# Acme backend: Small ${n}`, `**Kind:** ${kind}`, '## Why it matters - Small\nThey ask it.']
    .concat(Object.entries(SMALL_KINDS[kind]).map(([title, body]) => `## ${title} - Small\n${title === drop ? 'Prose only.' : body}`))
    .concat('## Sources - Small\nUser-provided material')
    .join('\n\n') + '\n'
const smallPrep = (drop) => {
  const files = { '00-acme-brief.md': interviewBrief(SOURCE_LISTS.bracket) }
  Object.keys(SMALL_KINDS).forEach((kind, i) => (files[`0${i + 1}-acme-${kind}.md`] = smallTopic(i + 1, kind, drop)))
  return files
}

test(`${INTERVIEW}: one question, one story and one follow-up are enough`, { skip }, () => {
  const result = validate(INTERVIEW, smallPrep())
  assert.equal(result.stdout, 'OK: Acme backend brief and 3 topic files are complete\n')
})

for (const list of ['Likely questions', 'Follow-ups']) {
  test(`${INTERVIEW}: ${list} without a numbered list fails`, { skip }, () =>
    assert.match(validate(INTERVIEW, smallPrep(list)).stdout, new RegExp(`${list} needs numbered items`)))
}

// A label or a list number is not an answer: each needs something after it.
for (const [label, from, to, problem] of [
  ['a model answer with no text', '**Model answer:** Your ledger work.', '**What they are testing:** Fit.\n**Model answer:**\n**Follow-ups:** Why now?', /has nothing after Model answer/],
  ['a story with an empty result', '**Result:** c.', '**Result:**\n**Use for:** ownership.', /has nothing after Result/],
  ['a story of bare labels', '**Situation:** a. **Action:** b. **Result:** c.', 'Situation Action Result', /needs a Action/],
  ['a list with an empty item', '1. A hard project? Story 1.', '1. ', /Likely questions needs numbered items/]
]) {
  test(`${INTERVIEW}: ${label} fails`, { skip }, () => {
    const files = smallPrep()
    const name = Object.keys(files).find((file) => files[file].includes(from))
    files[name] = files[name].replace(from, to)
    assert.match(validate(INTERVIEW, files).stdout, problem)
  })
}

for (const answer of ['**Model answer (60 seconds):**\n\n**Yes.** I led it.', '### Model answer\nI led it.', '- Model answer: I led it.']) {
  test(`${INTERVIEW}: the label form ${JSON.stringify(answer)} passes`, { skip }, () => {
    const files = smallPrep()
    files['01-acme-questions.md'] = files['01-acme-questions.md'].replace('**Model answer:** Your ledger work.', answer)
    assert.match(validate(INTERVIEW, files).stdout, /^OK:/)
  })
}

test(`${SYSTEM_DESIGN}: a decimal number is not a numbered list`, { skip }, () => {
  const files = systemDesignPrep()
  const name = '01-acme-streaks-1.md'
  files[name] = files[name].replace(PROBLEM_SECTIONS['Follow-up questions'], '1.5 million users.')
  assert.match(validate(SYSTEM_DESIGN, files).stdout, /Follow-up questions needs numbered items/)
})

// --- shared cases -------------------------------------------------------------------------------

const LONG_PARAGRAPH = `\n\n${'A sentence that runs on without a break. '.repeat(40)}`

for (const [skill, prep, okLine] of [
  [SYSTEM_DESIGN, systemDesignPrep, /^OK: Acme brief and 5 problems are complete$/m],
  [INTERVIEW, interviewPrep, /^OK: Acme backend brief and 3 topic files are complete$/m]
]) {
  const passes = (files) => {
    const result = validate(skill, files)
    assert.equal(result.stderr, '')
    assert.match(result.stdout, okLine)
    assert.equal(result.status, 0)
  }
  const fails = (files, ...problems) => {
    const result = validate(skill, files)
    assert.equal(result.stderr, '')
    assert.equal(result.status, 1, result.stdout)
    for (const problem of problems) assert.match(result.stdout, problem)
  }

  test(`${skill}: a complete prep directory passes`, { skip }, () => passes(prep()))

  test(`${skill}: mentioning Amazon S3 is not a citation`, { skip }, () =>
    passes(prep({ problemExtra: ' Store photos in Amazon S3, as S3 Glacier handles archives.' })))

  test(`${skill}: a Markdown link named like a source is not a citation`, { skip }, () =>
    passes(prep({ problemExtra: ' Blobs go to [S3](https://aws.amazon.com/s3/) and [S1, S4](https://example.com).' })))

  for (const style of ['dashed', 'numbered', 'numberedPlain']) {
    test(`${skill}: a ${style} source list defines its citations`, { skip }, () =>
      passes(prep({ sources: SOURCE_LISTS[style], problemExtra: ' See also [S2].' })))
  }

  test(`${skill}: an unlisted [S9] citation fails`, { skip }, () =>
    fails(prep({ problemExtra: ' Unverified claim [S9].' }), /\[S9\] is cited but not listed in Sources/))

  test(`${skill}: an unlisted source in a grouped citation fails`, { skip }, () =>
    fails(prep({ problemExtra: ' Two claims [S1, S7].' }), /\[S7\] is cited but not listed in Sources/))

  test(`${skill}: short sections pass, because there is no minimum length`, { skip }, () => {
    const files = prep()
    for (const name of Object.keys(files)) files[name] = files[name].replaceAll(filler(), 'One plain sentence [S1].')
    passes(files)
  })

  test(`${skill}: an empty section fails`, { skip }, () => {
    const files = prep()
    const [name] = Object.keys(files).filter((file) => file.startsWith('01-'))
    files[name] = files[name].replace(/^(## (?:1\. )?Why .*\n)[\s\S]*?(?=^## )/m, '$1\n')
    fails(files, /section 'Why .*' is empty/)
  })

  test(`${skill}: an empty section in the brief fails`, { skip }, () => {
    const files = prep()
    const brief = Object.keys(files).find((name) => name.startsWith('00-'))
    files[brief] = files[brief].replace(/^(## Preparation plan\n)[\s\S]*?(?=^## )/m, '$1\n')
    fails(files, /brief\.md: section 'Preparation plan' is empty/)
  })

  test(`${skill}: a short sentence to say aloud is enough`, { skip }, () =>
    passes(prep({ problemExtra: '\n\n[confirm: notice period | say: "One month"]' })))

  test(`${skill}: a long paragraph in the brief fails`, { skip }, () =>
    fails(prep({ briefExtra: LONG_PARAGRAPH }), /00-acme-.*brief\.md: paragraph over 1500 chars/))

  test(`${skill}: a gap with a sentence to say aloud passes`, { skip }, () =>
    passes(prep({ problemExtra: '\n\n[confirm: notice period | say: "I\'ll check my contract and send you the date today."]' })))

  for (const [label, extra] of [
    ['React state', '\n\n```jsx\nconst [confirm, setConfirm] = useState(false)\nuseEffect(run, [confirm])\n```'],
    ['React state in a sentence', ' Keep `const [confirm, setConfirm]` and the `[confirm]` dependency.'],
    ['a link', ' See [Confirm order](https://example.com/confirm) and [confirm](https://example.com).'],
    ['a gap with a citation', '\n\n[confirm: which [S1] figure | Say: "I would want to check that and come back to you."]']
  ]) {
    test(`${skill}: ${label} is not a bare gap`, { skip }, () => passes(prep({ problemExtra: extra })))
  }

  for (const gap of ['[confirm: notice period]', '[confirm]', '[confirm: notice period | say: ""]', '[confirm: notice period | say: ask me]']) {
    test(`${skill}: the gap ${gap} without a sentence to say aloud fails`, { skip }, () =>
      fails(prep({ problemExtra: `\n\n${gap}` }), /needs a sentence to say aloud/))
  }

  test(`${skill}: an empty brief fails without a traceback`, { skip }, () => {
    const files = prep()
    const brief = Object.keys(files).find((name) => name.startsWith('00-'))
    fails({ ...files, [brief]: '' }, /first line must be/)
  })

  test(`${skill}: a missing folder fails clearly`, { skip }, () => {
    const missing = join(tmpdir(), `validate-prep-missing-${process.pid}`)
    const result = runValidator(skill, missing)
    assert.equal(result.stderr, '')
    assert.equal(result.status, 1)
    assert.equal(result.stdout, `FAIL: ${missing} is not a directory\n`)
  })
}
