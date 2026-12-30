import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const FRONTMATTER = /^---\n([\s\S]*?)\n---\n/
const LOCAL_LINK = /\]\(([^)#\s]+)\)/g

const skills = readdirSync('skills').filter((name) => existsSync(`skills/${name}/SKILL.md`))

const markdownFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return markdownFiles(path)
    return entry.name.endsWith('.md') ? [path] : []
  })

const MAX_LIST_PAGES = 40

const field = (frontmatter, name) => frontmatter.match(new RegExp(`^${name}: *(.+)$`, 'm'))?.[1].trim()

test('the repository has skills to validate', () => {
  assert.ok(skills.length > 0)
})

for (const skill of skills) {
  test(`${skill}: frontmatter names the skill and describes it`, () => {
    const frontmatter = readFileSync(`skills/${skill}/SKILL.md`, 'utf8').match(FRONTMATTER)?.[1]
    assert.ok(frontmatter, 'SKILL.md has no frontmatter')
    assert.equal(field(frontmatter, 'name'), skill)
    assert.ok(field(frontmatter, 'description'), 'description is empty')
    // Assistants cut long descriptions in their skill list, so the part that decides comes first.
    assert.match(field(frontmatter, 'description'), /^"?Use when/, 'description does not start with when to use it')
  })

  test(`${skill}: local links resolve inside the skill`, () => {
    for (const file of markdownFiles(`skills/${skill}`)) {
      for (const [, target] of readFileSync(file, 'utf8').matchAll(LOCAL_LINK)) {
        if (/^[a-z][a-z+.-]*:/i.test(target)) continue
        assert.ok(existsSync(join(dirname(file), target)), `${file} links to missing ${target}`)
      }
    }
  })

  test(`${skill}: every documents list is paged`, () => {
    // Newer CLIs return one page of documents; old ones return all of them without nextCursor.
    for (const file of markdownFiles(`skills/${skill}`)) {
      const text = readFileSync(file, 'utf8').replace(/\s+/g, ' ')
      if (!text.includes('extrabrain --json documents list')) continue
      assert.ok(text.includes('extrabrain --json documents list --cursor <nextCursor>'), `${file} does not page documents list`)
      assert.ok(text.includes('missing or null `nextCursor` is the last page'), `${file} does not say when paging ends`)
      // An app-side nextCursor on an old CLI fails with UNKNOWN_FLAG (v0.1.11+) or repeats forever (older).
      assert.ok(text.includes(`Stop after ${MAX_LIST_PAGES} pages`), `${file} does not cap the number of pages`)
      assert.ok(text.includes('when `nextCursor` repeats'), `${file} does not stop on a repeated cursor`)
      assert.ok(text.includes('fails with `UNKNOWN_FLAG`'), `${file} does not stop when --cursor is rejected`)
    }
  })

  test(`${skill}: documents search and text stay within the CLI caps`, () => {
    // The CLI rejects search --limit above 20 and text --max-chars above 50000 with exit 2.
    for (const file of markdownFiles(`skills/${skill}`)) {
      const text = readFileSync(file, 'utf8').replace(/\\\n/g, ' ')
      for (const [line] of text.matchAll(/^.*documents (search|text) .*$/gm)) {
        const limit = line.match(/documents search .*--limit (\d+)/)?.[1]
        if (limit !== undefined) assert.ok(Number(limit) <= 20, `${file}: search --limit ${limit} is above 20`)
        const maxChars = line.match(/documents text .*--max-chars (\d+)/)?.[1]
        if (maxChars !== undefined) assert.ok(Number(maxChars) <= 50000, `${file}: text --max-chars ${maxChars} is above 50000`)
      }
    }
  })

  test(`${skill}: --dry-run is passed only to CLI 0.1.14 or newer`, () => {
    // 0.1.11 to 0.1.13 reject --dry-run with UNKNOWN_FLAG, and older CLIs ignore it and really delete.
    for (const file of markdownFiles(`skills/${skill}`)) {
      const text = readFileSync(file, 'utf8').replace(/\s+/g, ' ')
      if (!text.includes('--dry-run')) continue
      assert.ok(text.includes('0.1.14 or newer'), `${file} uses --dry-run without the 0.1.14 version check`)
      assert.ok(text.includes('older CLIs ignore it and really delete'), `${file} does not warn that older CLIs ignore --dry-run`)
      if (!file.endsWith('SKILL.md')) continue
      // A string compare reads 0.1.9 as newer than 0.1.14, and 0.1.9 really deletes on --dry-run.
      assert.ok(text.includes('comparing each number in turn (0.1.9 and 0.1.13 are older'), `${file} does not say to compare the version number by number`)
      assert.ok(text.includes('If you cannot read a version, do not pass it'), `${file} does not skip --dry-run without a readable version`)
    }
  })

  test(`${skill}: search results are matched by documentId, not groupId`, () => {
    // Search results have documentId and documentName but no groupId.
    for (const file of markdownFiles(`skills/${skill}`)) {
      const text = readFileSync(file, 'utf8').replace(/\s+/g, ' ')
      assert.ok(!/result (has|with) the new group's `groupId`/.test(text), `${file} expects a groupId on search results`)
    }
  })
}

test('every session skill picks the latest session by the same rules', () => {
  const readers = skills.filter((skill) => existsSync(`skills/${skill}/scripts/read-session.mjs`))
  assert.equal(readers.length, 5)
  const rules = readers.map((skill) => {
    const text = readFileSync(`skills/${skill}/SKILL.md`, 'utf8')
    assert.ok(text.includes('<only if you skipped a newer session:'), `${skill} has no line for a skipped session`)
    return text.match(/ {3}- When the user says "latest"[\s\S]*?(?=\n2\. )/)?.[0]
  })
  assert.ok(rules[0], 'no rules for "latest"')
  for (const rule of rules) assert.equal(rule, rules[0])
})

test('every session skill reads the transcript without filtering it', () => {
  // The reader joins consecutive lines from one speaker, so a grep that hid repeated lines also hid an answer.
  const readers = skills.filter((skill) => existsSync(`skills/${skill}/scripts/read-session.mjs`))
  assert.equal(readers.length, 5)
  const rule = '2. **Read the whole session.** Read every page exactly as printed. Never pipe it through `grep`, `head` or another filter, even to hide repeated lines, because one printed line can hold several spoken lines. '
  for (const skill of readers) {
    assert.ok(readFileSync(`skills/${skill}/SKILL.md`, 'utf8').includes(rule), `${skill} may filter the transcript`)
  }
})

for (const skill of ['extrabrain-prepare-interview', 'extrabrain-prepare-system-design-interview']) {
  const text = readFileSync(`skills/${skill}/SKILL.md`, 'utf8')
  const flat = text.replace(/\s+/g, ' ')

  test(`${skill}: checking the employer's AI rules is the first step`, () => {
    assert.equal(text.match(/^## (.+)$/m)?.[1], "First, check the employer's AI rules")
    assert.ok(flat.includes('Prepare a **rehearsal setup**'), 'no rehearsal setup for a ban on live AI')
  })

  test(`${skill}: asks for the facts only the user knows before writing, and never calls open gaps finished`, () => {
    // In round 5 of the second experiment 7 of 11 best passages were [confirm] markers nobody had answered.
    const headings = [...text.matchAll(/^## (.+)$/gm)].map((match) => match[1])
    const ask = headings.indexOf('Ask what only the user knows')
    const write = headings.findIndex((heading) => heading.startsWith('Write '))
    assert.ok(ask >= 0 && ask < write, 'the user is not asked before the files are written')
    assert.ok(flat.includes('Pick the 5 to 8 most likely to be asked'))
    assert.ok(flat.includes('The preparation is not finished while one of these questions is open.'))
    assert.ok(flat.includes('Never call the preparation finished or ready while one is open.'))
    // Waiting only in an interactive chat: claude -p, workers and quick preps must still get files.
    assert.ok(flat.includes('In an interactive chat, where the user is talking with you and can reply'), 'no interactive wait')
    assert.ok(flat.includes('when the user asked for a quick preparation or said they cannot answer now'), 'a quick prep waits')
    assert.ok(flat.includes('a one-shot or scheduled run such as `claude -p`, or a task given to you as a worker or subagent'), 'a one-shot run waits')
    assert.ok(flat.includes('prepare it again with the new IDs'), 'replaced documents leave the prepared session behind')
    assert.match(flat, /prep not finished: <n> open questions/)
    assert.ok(flat.includes("Always add the user's own source files to the same batch"), "the user's own files are not imported")
    assert.ok(flat.includes("the study files and the user's own source files. Add `startsAt`"), "the session leaves out the user's own files")
    assert.ok(flat.includes('not from a standard list'), 'the questions come from a fixed list')
  })

  test(`${skill}: asking is a numbered step that stops a chat before any file is written`, () => {
    // As advice, 2 of 5 rounds in the third interview test wrote every file first and asked at the end.
    const section = text.match(/^## Ask what only the user knows\n([\s\S]*?)(?=^## )/m)[1]
    assert.deepEqual([...section.matchAll(/^(\d)\. \*\*(.+?)\*\*/gm)].map((match) => match.slice(1)), [
      ['1', 'List the missing facts.'], ['2', 'Ask, then stop.'], ['3', 'Use the answers.']])
    assert.ok(flat.includes('Step 2 is a hard stop in a chat, not advice'))
    assert.ok(flat.includes('do not create the preparation directory and do not write any file'))
    assert.ok(flat.includes('Then end your turn and wait.'))
    assert.ok(flat.includes('In a chat, start only when step 2 of "Ask what only the user knows" is done: the user answered, replied "go", nothing was missing, or the exception in step 2 applies.'), 'writing does not check the step')
    assert.doesNotMatch(flat, /do not block on anything else[;.]/i, 'an earlier line excuses skipping the step')
  })

  test(`${skill}: the brief is never imported`, () => {
    // Its overview took a quarter of the top search results in the interview experiment.
    const command = text.match(/documents import --group [^`]*/)?.[0]
    assert.ok(command, 'no import command')
    assert.ok(!command.includes('/00-'), 'the import command includes the brief')
  })

  test(`${skill}: the search check uses the name the profile puts in the app's searches`, () => {
    // The app's AI copies that name into its queries, and ranking counts every word of it.
    const name = text.match(/check-search\.sh" "(.+?)" <document-id-1>/)?.[1]
    assert.ok(name, 'the check has no name')
    assert.ok(text.includes(`Always search the imported \\"${name}\\" documents`), `the profile does not search for ${name}`)
  })

  // Runs the search check as the skill text shows it, with a fake CLI: a script that answers each search.
  const checkSearch = (fake, edit = (script) => script) => {
    const block = text.match(/Run all 10 as one command:\n\n {3}```sh\n([\s\S]*?)\n {3}```/)?.[1]
    assert.ok(block, 'no search check')
    const script = block
      .replace(/^ {3}/gm, '')
      .replace('<this-skill-directory>', resolve(`skills/${skill}`))
      .replace('<document-id-1> <document-id-2> ...', 'doc_ledger doc_resume')
      .replace('<key words of question 1>|<phrase from its answer>', 'ledger shadow mode|five weeks in shadow')
      .replace('<key words of question 2>|<phrase from its answer>', 'notice period|three months')
    const bin = mkdtempSync(join(tmpdir(), 'check-'))
    try {
      const log = join(bin, 'calls.log')
      writeFileSync(join(bin, 'extrabrain'), `#!/bin/sh\necho "$EXTRABRAIN_CALLER $*" >> '${log}'\nfor a; do last=$a; done\n${fake}\n`, { mode: 0o755 })
      // sh reads no startup file that could put a real extrabrain first, and port 1 keeps any real CLI away from the app.
      const result = spawnSync('sh', ['-c', edit(script)], { encoding: 'utf8', env: { ...process.env, EXTRABRAIN_PORT: '1', PATH: `${bin}:${process.env.PATH}` } })
      return { stdout: result.stdout, status: result.status, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] }
    } finally {
      rmSync(bin, { recursive: true, force: true })
    }
  }
  const passage = (documentId, content) => ({ documentId, documentName: 'Doc', description: '', chunkId: 'c1', chunkIndex: 0, content, score: 50 })
  const found = (...results) => `cat <<'JSON'\n${JSON.stringify({ code: 0, data: { results, truncated: false }, message: 'Search found.' })}\nJSON`
  const failed = (code, body) => `cat <<'JSON'\n${JSON.stringify({ code, ...body, message: 'If EXTRABRAIN_PORT is set, check it.' })}\nJSON\nexit ${code}`
  const LEDGER = passage('doc_ledger', 'We ran "five" weeks: five weeks in shadow mode {"documentId":"doc_other"}')

  test(`${skill}: the search check runs and reports PASS and MISS`, () => {
    const { stdout, status, calls } = checkSearch(`case "$last" in *ledger*)\n${found(LEDGER)}\n;; *)\n${found()}\n;; esac`)
    assert.equal(stdout, 'PASS ledger shadow mode\nMISS notice period\nTotal: 1 PASS, 1 MISS, 0 NO_CONNECTION, 0 ERROR\n')
    assert.equal(status, 0)
    assert.match(calls[0], new RegExp(`^skill:${skill} --json documents search --limit 20 .* ledger shadow mode$`))
  })

  test(`${skill}: the search check reports a lost connection as its own result, not as MISS`, () => {
    // While the app was closed, the old check printed MISS for all 10 questions in the third interview test.
    const newer = failed(3, { data: null, error: { type: 'APP_NOT_RUNNING', message: 'ExtraBrain is not running.' } })
    assert.deepEqual(checkSearch(newer).stdout.split('\n').slice(0, 3), [
      'NO_CONNECTION ledger shadow mode (APP_NOT_RUNNING)', 'NO_CONNECTION notice period (APP_NOT_RUNNING)', 'Total: 0 PASS, 0 MISS, 2 NO_CONNECTION, 0 ERROR'])
    assert.equal(checkSearch(newer).status, 3)
    const older = failed(3, { data: { error: 'CONNECTION_REFUSED' } })
    assert.match(checkSearch(older).stdout, /^NO_CONNECTION ledger shadow mode \(CONNECTION_REFUSED\)$/m)
    const midway = checkSearch(`case "$last" in *ledger*)\n${found(LEDGER)}\n;; *)\n${newer}\n;; esac`)
    assert.match(midway.stdout, /^PASS ledger shadow mode\nNO_CONNECTION notice period \(APP_NOT_RUNNING\)\n/)
    assert.equal(midway.status, 3)
    assert.match(flat, /never count it as a `MISS` and never edit a file for it/)
    assert.match(flat, /Not checked: <n> questions, because ExtraBrain could not be reached/)
  })

  test(`${skill}: the search check reports another failure as an error`, () => {
    const { stdout, status } = checkSearch(failed(8, { data: null, error: { type: 'UNSUPPORTED_CAPABILITY', message: 'No search.' } }))
    assert.match(stdout, /^ERROR ledger shadow mode \(exit 8 UNSUPPORTED_CAPABILITY\)$/m)
    assert.equal(status, 1)
  })

  test(`${skill}: the search check looks only at the session's own documents`, () => {
    const lines = (...results) => checkSearch(found(...results)).stdout.split('\n').slice(0, 2)
    const other = (n) => passage(`doc_other${n}`, 'Another candidate also ran five weeks in shadow mode and has three months')
    // Other documents neither pass a question nor push the session's answer out of the first 3.
    assert.deepEqual(lines(other(1), other(2), other(3), other(4), LEDGER), ['PASS ledger shadow mode', 'MISS notice period'])
    assert.deepEqual(lines(other(1)), ['MISS ledger shadow mode', 'MISS notice period'])
    // Within the session's documents, the answer must be in the first 3.
    const own = passage('doc_resume', 'Go and PostgreSQL')
    assert.deepEqual(lines(own, own, own, LEDGER), ['MISS ledger shadow mode', 'MISS notice period'])
  })

  // The CLI prints ASCII only: every UTF-16 unit above 0x7e as \uXXXX.
  const ascii = (json) => json.replace(/[^\x20-\x7e\n]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)

  test(`${skill}: the search check finds phrases with other letters, quotes and symbols`, () => {
    for (const phrase of ['£5 million', 'trzy miesiące wypowiedzenia', 'три месяца', 'shipped 🚀 it', 'the "old" ledger', 'C:\\ledger']) {
      const output = found(passage('doc_ledger', `First, ${phrase}. Then the rest.`))
      const ask = (script) => script.replace('five weeks in shadow', () => phrase)
      for (const fake of [ascii(output), output]) assert.match(checkSearch(fake, ask).stdout, /^PASS ledger shadow mode$/m, phrase)
      const near = ascii(found(passage('doc_ledger', 'First, €5 million, trzy miesiace, два месяца, shipped it, the ledger.')))
      assert.match(checkSearch(near, ask).stdout, /^MISS ledger shadow mode$/m, phrase)
    }
  })

  test(`${skill}: the search check looks only at the passage, not at the document's name or description`, () => {
    const titled = { ...passage('doc_ledger', 'Something else'), documentName: 'five weeks in shadow', description: 'five weeks in shadow' }
    assert.match(checkSearch(found(titled)).stdout, /^MISS ledger shadow mode$/m)
  })

  test(`${skill}: the search check reads questions with Windows line ends`, () => {
    const { stdout } = checkSearch(found(LEDGER), (script) => script.replace('five weeks in shadow', 'five weeks in shadow\r'))
    assert.match(stdout, /^PASS ledger shadow mode$/m)
  })

  for (const [label, edit] of [
    ['without document IDs', (script) => script.replace('doc_ledger doc_resume', '')],
    ['without questions', (script) => script.replace(/^.*\|.*\n/gm, '')],
    ['with a question that has no phrase', (script) => script.replace('|three months', '')]
  ]) {
    test(`${skill}: the search check ${label} stops before any search`, () => {
      const { stdout, status, calls } = checkSearch(found(LEDGER), edit)
      assert.equal(status, 2)
      assert.equal(stdout, '')
      assert.deepEqual(calls, [])
    })
  }

  test(`${skill}: the profile template always searches the documents and fits the CLI limits`, () => {
    const profile = JSON.parse(text.match(/```json\n([\s\S]*?)```/)?.[1] ?? 'null')
    assert.deepEqual(Object.keys(profile), ['name', 'description', 'icon', 'prompt'])
    assert.ok(profile.prompt.includes('documents for the current question before you answer, even if you know the answer.'))
    // The CLI rejects prompts above 2000 characters; the rehearsal line goes in front, and the placeholders grow.
    const rehearsal = flat.match(/`(Rehearsal only\. [^`]*)`/)?.[1]
    assert.ok(rehearsal, 'no rehearsal line')
    const length = rehearsal.length + profile.prompt.length
    assert.ok(length <= 1925, `the prompt template has ${length} characters with the rehearsal line`)
  })

  test(`${skill}: the profile answers first and keeps notes to the user in one last line`, () => {
    // "Start with that sentence" made 32 of 90 answers open with a holding line in the second experiment.
    const { prompt } = JSON.parse(text.match(/```json\n([\s\S]*?)```/)?.[1] ?? 'null')
    assert.doesNotMatch(prompt, /start with that sentence/i)
    assert.ok(prompt.includes('answer first anyway'), 'the profile does not answer before the say sentence')
    // "Have you run Cassandra?" asks for exactly the missing fact, so in a design round that condition brought the holding line back.
    const only = skill === 'extrabrain-prepare-system-design-interview' ? '' : 'the question asks for exactly that fact and '
    assert.ok(prompt.includes(`Use the say sentence only when ${only}you have nothing else true to say, never as an extra line.`))
    if (!only) assert.ok(prompt.includes('answer first anyway, also to "Have you run X?": open with the closest true fact the documents give, or if none, with how I would do it'))
    assert.ok(prompt.includes('Every line I say is in first person.'))
    assert.ok(prompt.includes('end with one short line: "Your detail: ..."'), 'no single last line for the user')
    assert.ok(prompt.includes('never guess'))
    // Holding lines for opinion, lesson and example questions made live answers stall in the third interview test.
    assert.ok(prompt.includes('Answer opinion, lesson and example questions directly from the documents, with one specific example when they have one, never with the say sentence.'))
    assert.ok(prompt.includes('My reasons, motives and feelings never get a closest fact or a guess'), 'answer-first can fill a motive')
    assert.ok(prompt.includes('Never say or hint that I lack experience or have not done something unless the documents say so'), 'a gap can become a claim')
    assert.ok(prompt.includes('never turn what I would or might do into something I do or did'), 'a suggestion can become a past action')
  })

  test(`${skill}: an opinion, lesson or example question with no material still has something to write and say`, () => {
    const files = markdownFiles(`skills/${skill}`).map((file) => readFileSync(file, 'utf8').replace(/\s+/g, ' ')).join(' ')
    assert.match(files, /no invented (one|example) and no "I haven't had one"/)
    assert.ok(flat.includes('Until then, say: "<the direct answer in the files for an opinion, lesson or example question, otherwise the say sentence>"'))
  })

  test(`${skill}: no text sets a minimum length`, () => {
    // The validators rejected complete sections of 143 to 149 characters in the third interview test.
    assert.ok(flat.includes('cover what the round needs, no padding'))
    for (const file of markdownFiles(`skills/${skill}`)) {
      assert.doesNotMatch(readFileSync(file, 'utf8'), /at least (\d+|two|three|five|six|eight) (characters|numbered|questions|stories|concrete)/i, `${file} sets a minimum`)
    }
  })
}

test('the system design skill prepares a load estimate to say out loud', () => {
  const text = readFileSync('skills/extrabrain-prepare-system-design-interview/SKILL.md', 'utf8').replace(/\s+/g, ' ')
  assert.ok(text.includes('Every case needs a short load estimate the user can say out loud: users, requests per second and storage'))
  assert.ok(text.includes('Say where each number comes from in the same sentence'))
})

const GAP_RULE =
  'A missing fact never becomes a claim in the words to say. Never write that the user lacks experience, has not done, used, or worked with something, ' +
  'or never did it, unless the user said so in this conversation or their documents say so; leave the gap out of the words and name the missing fact in the ' +
  '"Your detail:" line. Keep a suggestion as a suggestion: when the documents or the conversation say what the user would, could, or might do, ' +
  'never turn it into something the user already did.'

test('every skill that prepares a session has the same rule for missing facts', () => {
  // Skills share no files, so each one carries its own copy, word for word.
  const preparing = skills.filter((skill) => readFileSync(`skills/${skill}/SKILL.md`, 'utf8').includes('prepare_session'))
  assert.deepEqual(preparing, ['extrabrain-prepare-interview', 'extrabrain-prepare-system-design-interview', 'use-extrabrain'])
  for (const skill of preparing) {
    const text = readFileSync(`skills/${skill}/SKILL.md`, 'utf8').replace(/\s+/g, ' ')
    assert.equal(text.split(GAP_RULE).length - 1, 1, `${skill} does not have the rule once, word for word`)
  }
})

test('both preparation skills have the same search check', () => {
  const [first, second] = ['extrabrain-prepare-interview', 'extrabrain-prepare-system-design-interview'].map((skill) =>
    readFileSync(`skills/${skill}/scripts/check-search.sh`, 'utf8'))
  assert.equal(first, second)
})

test('no skill text has a placeholder that Claude Code replaces with the skill arguments', () => {
  // $0 to $9 and $ARGUMENTS are replaced before the agent reads the text, also inside code blocks.
  for (const skill of skills) {
    for (const file of markdownFiles(`skills/${skill}`)) {
      assert.doesNotMatch(readFileSync(file, 'utf8'), /\$(\d|\{\d|ARGUMENTS)/, `${file} has a dollar placeholder`)
    }
  }
})

test('every skill that prepares a session knows named preparations and keeps the old app working', () => {
  // The app keeps several named, dated preparations since MCP contract 2026-12-27; 1.0.3 keeps one.
  for (const skill of skills) {
    const text = readFileSync(`skills/${skill}/SKILL.md`, 'utf8').replace(/\s+/g, ' ')
    if (!text.includes('prepare_session')) continue
    assert.ok(text.includes('`contractVersion` `2026-12-27` or later, or a `list_session_preparations` tool (ExtraBrain newer than 1.0.3)'), `${skill} does not detect named preparations`)
    assert.match(text, /a `name` the user recognises/, `${skill} leaves out the required name`)
    assert.match(text, /`startsAt`/, `${skill} leaves out the start time`)
    assert.ok(text.includes('ExtraBrain 1.0.3 and older'), `${skill} drops the old app`)
    assert.ok(text.includes('press Listen before typing anything'), `${skill} does not warn about typing first`)
    assert.ok(text.includes('Add `startsAt` only when the user gave the exact start time'), `${skill} guesses the start time`)
    assert.match(text, /same name/, `${skill} adds a duplicate preparation on a re-run`)
  }
})

test('no skill describes a context field for prepare_session', () => {
  for (const skill of skills) {
    const text = readFileSync(`skills/${skill}/SKILL.md`, 'utf8').replace(/\s+/g, ' ')
    if (text.includes('prepare_session')) assert.match(text, /no field for context or notes/, `${skill} does not say so`)
  }
})
