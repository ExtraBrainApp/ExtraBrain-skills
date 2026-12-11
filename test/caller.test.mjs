import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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
  readFileSync(`skills/${skill}/SKILL.md`, 'utf8').match(/^---\n[\s\S]*?^name: *(.+)$/m)?.[1].trim()

// A command example is an inline code span that runs extrabrain, or a line of a code block that
// starts with it. Code spans inside a code block are reply templates for the user, not commands.
const commandExamples = (text) => {
  const examples = []
  let fenced = false
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) fenced = !fenced
    else if (fenced) {
      if (/^\s*(\S+=\S+ +)*extrabrain(\.exe)? /.test(line)) examples.push(line.trim())
    } else {
      for (const [, span] of line.matchAll(/`([^`]+)`/g)) {
        if (/(^|\s)extrabrain(\.exe)? /.test(span)) examples.push(span)
      }
    }
  }
  return examples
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
        assert.ok(example.startsWith(`EXTRABRAIN_CALLER=${caller} extrabrain `), `${file}: ${example}`)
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
      assert.ok(ruleText.includes(`$env:EXTRABRAIN_CALLER='${caller}'`), `${file} has no PowerShell form of the caller`)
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
    const dir = mkdtempSync(join(tmpdir(), 'skill-caller-'))
    try {
      const log = join(dir, 'env.log')
      const executable = join(dir, 'extrabrain')
      const reply = `process.argv.includes('capabilities') ? { sessionApiVersion: 'v1', capabilities: { sessionData: true } } : { items: [], totalCount: 0 }`
      writeFileSync(
        executable,
        `#!${process.execPath}
require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify([process.env.EXTRABRAIN_CALLER, process.env.DO_NOT_TRACK, process.env.EXTRABRAIN_TELEMETRY]) + '\\n')
console.log(JSON.stringify({ code: 0, data: ${reply}, message: 'ok' }))
`
      )
      chmodSync(executable, 0o755)
      const result = spawnSync(process.execPath, [resolve(`skills/${skill}/scripts/read-session.mjs`), 'find'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, DO_NOT_TRACK: '1', EXTRABRAIN_TELEMETRY: 'off' }
      })
      assert.equal(result.status, 0, result.stdout)
      const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      assert.ok(calls.length >= 2)
      for (const call of calls) assert.deepEqual(call, [caller, '1', 'off'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}
