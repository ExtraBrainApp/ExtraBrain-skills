import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

// The CLI attributes a run to a skill only through EXTRABRAIN_CALLER=skill:<frontmatter name>.
// It reports any other value as unknown, so each example must carry its own skill's name.
const CALLER_NAME = /^[a-z0-9-]{1,64}$/
const RULE = 'Run every `extrabrain` command as'

const skills = readdirSync('skills').filter((name) => existsSync(`skills/${name}/SKILL.md`))

const files = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })

const frontmatterName = (skill) =>
  readFileSync(`skills/${skill}/SKILL.md`, 'utf8').match(/^---\r?\n[\s\S]*?^name: *([^\r\n]+?) *\r?$/m)?.[1]

// Prose may name these plainly (a version check, text shown to the user), but never after "run".
const PROSE_SPANS = new Set(['extrabrain --version', 'extrabrain update', 'extrabrain help documents'])

// A command example is an inline code span that runs extrabrain, or a line of a code block that
// starts with it. Code spans inside a code block are reply templates for the user, not commands.
const commandExamples = (text) => {
  const examples = []
  let fenced = false
  let previous = ''
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) fenced = !fenced
    else if (fenced) {
      if (/^\s*(\S+=\S+ +)*extrabrain(\.exe)? /.test(line)) examples.push(line.trim())
    } else {
      for (const match of line.matchAll(/`([^`]+)`/g)) {
        const span = match[1]
        if (!/(^|\s)extrabrain(\.exe)? /.test(span)) continue
        const before = `${previous} ${line.slice(0, match.index)}`.trimEnd()
        if (PROSE_SPANS.has(span) && !/\brun$/i.test(before)) continue
        examples.push(span)
      }
    }
    previous = line
  }
  return examples
}

// Runs `read-session.mjs find` against a fake CLI that records the telemetry-related variables of each call.
const runFind = (script, env) => {
  const dir = mkdtempSync(join(tmpdir(), 'skill-caller-'))
  try {
    const log = join(dir, 'env.log')
    const executable = join(dir, 'extrabrain')
    const reply = `process.argv.includes('capabilities') ? { sessionApiVersion: 'v1', capabilities: { sessionData: true } } : { items: [], totalCount: 0 }`
    writeFileSync(
      executable,
      `#!${process.execPath}
const env = process.env
require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify([env.EXTRABRAIN_CALLER ?? null, env.DO_NOT_TRACK ?? null, env.EXTRABRAIN_TELEMETRY ?? null]) + '\\n')
console.log(JSON.stringify({ code: 0, data: ${reply}, message: 'ok' }))
`
    )
    chmodSync(executable, 0o755)
    const base = { ...process.env }
    for (const key of ['EXTRABRAIN_CALLER', 'DO_NOT_TRACK', 'EXTRABRAIN_TELEMETRY']) delete base[key]
    const result = spawnSync(process.execPath, [script, 'find'], {
      encoding: 'utf8',
      env: { ...base, ...env, PATH: `${dir}:${process.env.PATH}` }
    })
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
    return { status: result.status, stdout: result.stdout, calls }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

for (const skill of skills) {
  const name = frontmatterName(skill)
  const caller = `skill:${name}`
  const markdown = files(`skills/${skill}`).filter((file) => file.endsWith('.md'))

  test(`${skill}: the frontmatter name is a valid caller name`, () => {
    assert.match(name, CALLER_NAME)
  })

  test(`${skill}: every extrabrain command example sets the skill as caller`, () => {
    for (const file of markdown) {
      for (const example of commandExamples(readFileSync(file, 'utf8'))) {
        const bash = example.startsWith(`EXTRABRAIN_CALLER=${caller} extrabrain `)
        const powershell = example.startsWith(`$env:EXTRABRAIN_CALLER='${caller}'; extrabrain `)
        assert.ok(bash || powershell, `${file}: ${example}`)
      }
    }
  })

  test(`${skill}: every caller value names this skill`, () => {
    for (const file of files(`skills/${skill}`)) {
      const text = readFileSync(file, 'utf8')
      for (const [, value] of text.matchAll(/EXTRABRAIN_CALLER=(skill:[^\s`'"]*)/g)) assert.equal(value, caller, file)
      for (const [, value] of text.matchAll(/\$env:EXTRABRAIN_CALLER *= *'([^']*)'/g)) assert.equal(value, caller, file)
    }
  })

  test(`${skill}: files that run extrabrain say how, including in PowerShell`, () => {
    const skillText = readFileSync(`skills/${skill}/SKILL.md`, 'utf8')
    for (const file of markdown) {
      const text = readFileSync(file, 'utf8')
      if (!commandExamples(text).length) continue
      const ruleText = text.includes(RULE) ? text : skillText
      assert.ok(ruleText.includes(RULE), `${file} runs extrabrain without the caller rule`)
      // PowerShell runs each tool call in a new process, so the caller goes on every command line,
      // and the bash prefix fails there as an unknown command.
      assert.ok(ruleText.includes(`$env:EXTRABRAIN_CALLER='${caller}'; extrabrain `), `${file} has no per-command PowerShell form`)
      assert.match(ruleText.replace(/\s+/g, ' '), /in PowerShell, do not copy it/, `${file} does not warn against the bash prefix in PowerShell`)
      assert.doesNotMatch(ruleText, /once before the commands/, `${file} sets the PowerShell caller only once`)
    }
  })

  // Telemetry stays the user's choice: a skill never turns it on or off.
  test(`${skill}: never sets EXTRABRAIN_TELEMETRY or DO_NOT_TRACK`, () => {
    for (const file of files(`skills/${skill}`)) {
      assert.doesNotMatch(readFileSync(file, 'utf8'), /EXTRABRAIN_TELEMETRY|DO_NOT_TRACK/, file)
    }
  })

  if (!existsSync(`skills/${skill}/scripts/read-session.mjs`)) continue

  test(`${skill}: read-session passes its own skill as caller and keeps the user's environment`, () => {
    const result = runFind(resolve(`skills/${skill}/scripts/read-session.mjs`), { EXTRABRAIN_CALLER: 'skill:other', DO_NOT_TRACK: '1', EXTRABRAIN_TELEMETRY: 'off' })
    assert.equal(result.status, 0, result.stdout)
    assert.ok(result.calls.length >= 2)
    for (const call of result.calls) assert.deepEqual(call, [caller, '1', 'off'])
  })
}

// The copies are identical (see connection-recovery.test.mjs), so one copy covers the rest.
const scriptSkill = skills.find((name) => existsSync(`skills/${name}/scripts/read-session.mjs`))

for (const [name, skillFile] of [
  ['a missing SKILL.md', null],
  ['a SKILL.md without frontmatter', '# Not a skill\nname: in-the-body\n'],
  ['an invalid name', '---\nname: Not A Valid Name\ndescription: x\n---\n']
]) {
  test(`read-session with ${name} still runs extrabrain and sends no inherited caller`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'skill-copy-'))
    try {
      const script = join(dir, 'skill', 'scripts', 'read-session.mjs')
      mkdirSync(dirname(script), { recursive: true })
      copyFileSync(`skills/${scriptSkill}/scripts/read-session.mjs`, script)
      if (skillFile !== null) writeFileSync(join(dir, 'skill', 'SKILL.md'), skillFile)
      const result = runFind(script, { EXTRABRAIN_CALLER: 'skill:other', DO_NOT_TRACK: '1' })
      assert.equal(result.status, 0, result.stdout)
      assert.ok(result.calls.length >= 2)
      for (const call of result.calls) assert.deepEqual(call, [null, '1', null])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}
