import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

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
    const name = text.match(/^ {3}name="(.+)"$/m)?.[1]
    assert.ok(name, 'the check has no name')
    assert.ok(text.includes(`Always search the imported \\"${name}\\" documents`), `the profile does not search for ${name}`)
    assert.ok(text.includes('documents search --limit 3 "$name $words"'), 'the check does not search for the name')
  })

  test(`${skill}: the search check runs and reports PASS and MISS`, () => {
    // Claude Code replaced "$1" and "$2" in the old check with the words the skill was started with.
    const block = text.match(/Run all 10 as one command:\n\n {3}```sh\n([\s\S]*?)\n {3}```/)?.[1]
    assert.ok(block, 'no search check')
    const script = block
      .replace(/^ {3}/gm, '')
      .replace('"<key words of question 1>|<phrase from its answer>"', '"ledger shadow mode|five weeks in shadow"')
      .replace('"<key words of question 2>|<phrase from its answer>"', '"notice period|three months"')
    const bin = mkdtempSync(join(tmpdir(), 'check-'))
    writeFileSync(join(bin, 'extrabrain'), '#!/bin/sh\nfor a; do last=$a; done\ncase "$last" in *ledger*) echo "We ran five weeks in shadow mode";; *) echo "nothing";; esac\n', { mode: 0o755 })
    const result = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
    assert.equal(result.stdout, 'PASS ledger shadow mode\nMISS notice period\n')
  })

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
