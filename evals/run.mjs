#!/usr/bin/env node
// Runs every eval case headless with `claude -p` against the fake extrabrain CLI, for one or
// two versions of the skills, and writes JSON results plus a markdown before/after table.
//
//   node evals/run.mjs --skill <name|all> --before main --after WORKTREE [options]
//
// See evals/README.md for the options. This costs money: never run it from the unit tests.
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { EVALS_DIR, FIXTURES_DIR } from './lib/fixtures.mjs'
import { finalReply, runScriptGraders, triggeredSkills, usageOf } from './lib/graders.mjs'
import { judgePrompt, runJudge } from './lib/judge.mjs'
import { renderMarkdown } from './lib/report.mjs'

const REPO = resolve(EVALS_DIR, '..')
const TOOLS = 'Bash,Read,Write,Edit,Glob,Grep,Skill,WebSearch,WebFetch,TodoWrite'

const parseArgs = (argv) => {
  const opts = { skill: 'all', before: 'main', after: null, reps: 3, concurrency: 4, model: 'claude-sonnet-5-5', judgeModel: 'claude-sonnet-5-5', caseFilter: null, judge: true, out: null, report: null, only: null }
  for (let i = 0; i < argv.length; i++) {
    const [flag, value] = [argv[i], argv[i + 1]]
    const take = () => {
      i++
      if (value === undefined) throw new Error(`${flag} needs a value`)
      return value
    }
    if (flag === '--skill') opts.skill = take()
    else if (flag === '--before') opts.before = take()
    else if (flag === '--after') opts.after = take()
    else if (flag === '--reps') opts.reps = Number(take())
    else if (flag === '-j' || flag === '--concurrency') opts.concurrency = Number(take())
    else if (flag === '--model') opts.model = take()
    else if (flag === '--judge-model') opts.judgeModel = take()
    else if (flag === '--case') opts.caseFilter = take()
    else if (flag === '--no-judge') opts.judge = false
    else if (flag === '--out') opts.out = resolve(take())
    else if (flag === '--report') opts.report = take().split(',').map((f) => resolve(f))
    else if (flag === '--only') opts.only = take()
    else if (flag === '--regrade') opts.regrade = resolve(take())
    else if (flag === '--help' || flag === '-h') {
      process.stdout.write(readFileSync(join(EVALS_DIR, 'README.md'), 'utf8'))
      process.exit(0)
    } else throw new Error(`Unknown option ${flag}`)
  }
  return opts
}

// ---- versions -----------------------------------------------------------------------------

const git = (...args) => spawnSync('git', args, { cwd: REPO, encoding: 'utf8' })

/** Copies the skills of one version into `<out>/versions/<label>/skills`. */
const materialize = (spec, out, label) => {
  const dest = join(out, 'versions', label, 'skills')
  mkdirSync(dest, { recursive: true })
  if (spec === 'WORKTREE') {
    cpSync(join(REPO, 'skills'), dest, { recursive: true })
    const head = git('rev-parse', '--short', 'HEAD').stdout.trim()
    const dirty = git('status', '--porcelain', '--', 'skills').stdout.trim() ? '+changes' : ''
    return { label, source: 'working tree', commit: `${head}${dirty}`, dir: dest }
  }
  if (existsSync(spec) && statSync(spec).isDirectory()) {
    const src = existsSync(join(spec, 'skills')) ? join(spec, 'skills') : spec
    cpSync(src, dest, { recursive: true })
    return { label, source: resolve(spec), commit: null, dir: dest }
  }
  const commit = git('rev-parse', '--short', spec)
  if (commit.status !== 0) throw new Error(`${spec} is not WORKTREE, a directory or a git ref`)
  const archive = spawnSync('sh', ['-c', `git archive "${spec}" skills | tar -x -C "${dirname(dest)}"`], { cwd: REPO, encoding: 'utf8' })
  if (archive.status !== 0) throw new Error(`git archive ${spec} failed: ${archive.stderr}`)
  return { label, source: spec, commit: commit.stdout.trim(), dir: dest }
}

// ---- cases --------------------------------------------------------------------------------

const allSkills = () => readdirSync(join(REPO, 'skills')).filter((name) => existsSync(join(REPO, 'skills', name, 'SKILL.md')))

const loadSuite = (skill) => {
  const file = join(EVALS_DIR, skill, 'evals.json')
  if (!existsSync(file)) throw new Error(`No eval cases at ${file}`)
  const suite = JSON.parse(readFileSync(file, 'utf8'))
  if (suite.skill !== skill) throw new Error(`${file} is for ${suite.skill}, not ${skill}`)
  return suite
}

const matches = (filter, id) => !filter || new RegExp(`^${filter.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(id)

// ---- one run ------------------------------------------------------------------------------

const cleanEnv = () => {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key === 'CLAUDECODE' || key === 'CLAUDE_CODE_ENTRYPOINT' || key === 'CLAUDE_CODE_SSE_PORT' || key.startsWith('EXTRABRAIN_')) delete env[key]
  }
  return env
}

const runClaude = ({ prompt, cwd, env, model, budget, timeoutSec, tracePath }) =>
  new Promise((done) => {
    const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--model', model, '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence', '--tools', TOOLS, '--allowedTools', TOOLS, '--max-budget-usd', String(budget)]
    const child = spawn('claude', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const trace = createWriteStream(tracePath)
    let buffer = ''
    let stderr = ''
    const events = []
    child.stdout.on('data', (chunk) => {
      trace.write(chunk)
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        try {
          events.push(JSON.parse(line))
        } catch {
          // Non-JSON noise on stdout is kept in the trace file only.
        }
      }
    })
    child.stderr.on('data', (d) => (stderr += d))
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
    }, timeoutSec * 1000)
    child.on('close', (code) => {
      clearTimeout(timer)
      trace.end()
      done({ events, exitCode: code, timedOut, stderr })
    })
  })

const PREP_DIRS = { 'extrabrain-prepare-interview': 'extrabrain-interview-prep', 'extrabrain-prepare-system-design-interview': 'extrabrain-sd-prep' }

/** Runs the skill's own validator on the newest prep directory the agent created. */
const validatePrep = (skill, tmp, versionDir) => {
  const parent = join(tmp, PREP_DIRS[skill] ?? '')
  const dirs = existsSync(parent) ? readdirSync(parent).map((d) => join(parent, d)).filter((d) => statSync(d).isDirectory()) : []
  const dir = dirs.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
  if (!dir) return { status: 1, dir: null, output: `no directory under ${parent}` }
  const result = spawnSync('python3', ['-I', join(versionDir, skill, 'scripts', 'validate_prep.py'), dir], { encoding: 'utf8' })
  return { status: result.status, dir, output: `${result.stdout}${result.stderr}` }
}

const readCliLog = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

const runOne = async ({ skill, suite, testCase, version, rep, opts, out }) => {
  const runDir = join(out, 'runs', skill, testCase.id, `${version.label}-r${rep}`)
  // A retried run starts clean: the fake CLI appends to its log and keeps state between calls.
  rmSync(runDir, { recursive: true, force: true })
  const work = join(runDir, 'work')
  const tmp = join(runDir, 'tmp')
  mkdirSync(join(work, '.claude'), { recursive: true })
  mkdirSync(tmp, { recursive: true })
  cpSync(version.dir, join(work, '.claude', 'skills'), { recursive: true })
  if (testCase.workspace) cpSync(join(FIXTURES_DIR, 'workspace'), work, { recursive: true })
  const defaults = suite.defaults ?? {}
  const cliLogPath = join(runDir, 'cli-log.jsonl')
  // Install the fake as `extrabrain` in an ordinary-looking bin directory, so the agent sees a
  // normal install rather than a folder named after the harness.
  const bin = join(runDir, 'home', '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'extrabrain'), `#!/bin/sh\nexec "${process.execPath}" "${join(EVALS_DIR, 'fake-cli', 'extrabrain')}" "$@"\n`, { mode: 0o755 })
  const env = {
    ...cleanEnv(),
    PATH: [bin, dirname(process.execPath), process.env.PATH].join(':'),
    TZ: 'UTC',
    TMPDIR: tmp,
    EXTRABRAIN_FAKE_FIXTURES: FIXTURES_DIR,
    EXTRABRAIN_FAKE_STATE: join(runDir, 'state'),
    EXTRABRAIN_FAKE_LOG: cliLogPath,
    ...(testCase.fault ? { EXTRABRAIN_FAKE_FAULT: testCase.fault } : {})
  }
  const started = Date.now()
  const claude = await runClaude({
    prompt: testCase.prompt,
    cwd: work,
    env,
    model: opts.model,
    budget: testCase.maxBudgetUsd ?? defaults.maxBudgetUsd ?? 2,
    timeoutSec: testCase.timeoutSec ?? defaults.timeoutSec ?? 600,
    tracePath: join(runDir, 'trace.jsonl')
  })
  const usage = usageOf(claude.events)
  const run = {
    events: claude.events,
    reply: finalReply(claude.events),
    cliLog: readCliLog(cliLogPath),
    triggered: triggeredSkills(claude.events)
  }
  const expectTrigger = testCase.trigger !== false
  if (PREP_DIRS[skill] && expectTrigger) run.prep = validatePrep(skill, tmp, version.dir)
  writeFileSync(join(runDir, 'reply.md'), run.reply)
  const graders = runScriptGraders(run, testCase, skill, defaults)
  const judge = opts.judge && testCase.rubric ? await runJudge({ prompt: judgePrompt({ testCase, skill, reply: run.reply, cliLog: run.cliLog }), model: opts.judgeModel, cwd: runDir, env: cleanEnv() }) : null
  // A near-miss case only needs the routing decision, so running out of its small budget is fine.
  const budgetStop = !expectTrigger && /budget/i.test(usage.error ?? '')
  const error = claude.timedOut ? 'timeout' : budgetStop ? null : usage.error ?? (claude.exitCode !== 0 && !claude.events.length ? `claude exited ${claude.exitCode}: ${claude.stderr.slice(0, 200)}` : null)
  const result = {
    skill,
    caseId: testCase.id,
    caseOrder: suite.cases.indexOf(testCase),
    version: version.label,
    rep,
    expectTrigger,
    triggered: run.triggered,
    graders,
    judge,
    pass: !error && Object.values(graders).every((g) => g.pass) && (judge ? judge.pass : true),
    tokens: usage.tokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.costUsd,
    durationSec: usage.durationSec || (Date.now() - started) / 1000,
    turns: usage.turns,
    error,
    // Set when Claude or the judge failed for a reason outside the skill, such as a usage limit.
    // Such runs are not kept in results.json, so the next run with the same --out retries them.
    infra: usage.apiError ?? (judge?.error ? judge.detail.slice(0, 200) : null) ?? (claude.exitCode !== 0 && !claude.events.length ? 'claude exited' : null),
    runDir
  }
  writeFileSync(join(runDir, 'result.json'), JSON.stringify(result, null, 2))
  return result
}

/**
 * Re-runs the script graders on saved traces and CLI logs, keeping the LLM verdicts, so a
 * grader fix does not need new Claude runs. The prep validator result is kept as recorded.
 */
const regrade = (resultsFile) => {
  const results = JSON.parse(readFileSync(resultsFile, 'utf8'))
  const suites = new Map()
  let changed = 0
  for (const run of results.runs) {
    if (!suites.has(run.skill)) suites.set(run.skill, loadSuite(run.skill))
    const suite = suites.get(run.skill)
    const testCase = suite.cases.find((c) => c.id === run.caseId)
    if (!testCase) continue
    const events = readFileSync(join(run.runDir, 'trace.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.trim().startsWith('{'))
      .map((line) => JSON.parse(line))
    const saved = { events, reply: finalReply(events), cliLog: readCliLog(join(run.runDir, 'cli-log.jsonl')), triggered: triggeredSkills(events) }
    const graders = runScriptGraders(saved, testCase, run.skill, suite.defaults ?? {})
    if (run.graders.prepValidator) graders.prepValidator = run.graders.prepValidator
    const pass = !run.error && Object.values(graders).every((g) => g.pass) && (run.judge ? run.judge.pass : true)
    if (pass !== run.pass) changed++
    Object.assign(run, { graders, pass, triggered: saved.triggered })
  }
  writeFileSync(resultsFile, JSON.stringify(results, null, 2))
  const markdown = renderMarkdown(results)
  writeFileSync(join(dirname(resultsFile), 'report.md'), markdown)
  process.stdout.write(`${markdown}\nRegraded ${results.runs.length} runs, ${changed} changed verdict.\n`)
}

// ---- main ---------------------------------------------------------------------------------

/** A run that failed outside the skill (usage limit, API error, judge failure) is retried on resume. */
const isInfra = (run) => Boolean(run.infra || run.judge?.error)

const pool = async (jobs, limit, worker) => {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, async () => {
      while (next < jobs.length) await worker(jobs[next++])
    })
  )
}

const main = async () => {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.regrade) {
    regrade(opts.regrade)
    return
  }
  if (opts.report) {
    // Several result files can be merged, and --only keeps one version, for example to show
    // the after side of a comparison as a baseline together with a separate run.
    const all = opts.report.map((file) => JSON.parse(readFileSync(file, 'utf8')))
    const keep = (label) => !opts.only || label === opts.only
    const versions = [...new Map(all.flatMap((r) => r.meta.versions).filter((v) => keep(v.label)).map((v) => [v.label, v])).values()]
    const runs = all.flatMap((r) => r.runs).filter((r) => keep(r.version))
    process.stdout.write(renderMarkdown({ meta: { ...all[0].meta, versions }, runs }))
    return
  }
  const out = opts.out ?? join(EVALS_DIR, 'results', new Date().toISOString().replace(/[:.]/g, '-'))
  mkdirSync(out, { recursive: true })
  const resultsFile = join(out, 'results.json')
  const previous = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')) : null
  const specs = [['before', opts.before], ...(opts.after ? [['after', opts.after]] : [])]
  // Versions are labelled by their spec, such as main, WORKTREE or a commit, unless both are the same.
  const labelOf = (spec) => spec.replace(/[^\w.-]+/g, '_')
  const same = opts.after && labelOf(opts.after) === labelOf(opts.before)
  const versions = previous?.meta.versions ?? specs.map(([label, spec]) => materialize(spec, out, same ? label : labelOf(spec)))
  const skills = opts.skill === 'all' ? allSkills() : opts.skill.split(',')
  const jobs = []
  for (const skill of skills) {
    const suite = loadSuite(skill)
    for (const testCase of suite.cases.filter((c) => matches(opts.caseFilter, c.id))) {
      for (let rep = 1; rep <= opts.reps; rep++) for (const version of versions) jobs.push({ skill, suite, testCase, version, rep, opts, out })
    }
  }
  const results = previous ?? { meta: { started: new Date().toISOString(), model: opts.model, judgeModel: opts.judgeModel, reps: opts.reps, versions }, runs: [] }
  results.runs = results.runs.filter((r) => !isInfra(r))
  const done = new Set(results.runs.map((r) => `${r.skill}/${r.caseId}/${r.version}/${r.rep}`))
  const todo = jobs.filter((j) => !done.has(`${j.skill}/${j.testCase.id}/${j.version.label}/${j.rep}`))
  process.stderr.write(`${todo.length} runs to do (${jobs.length - todo.length} already in ${resultsFile}), concurrency ${opts.concurrency}\n`)
  let finished = 0
  let stopped = null
  await pool(todo, opts.concurrency, async (job) => {
    if (stopped) return
    const result = await runOne(job)
    finished++
    if (result.infra) {
      process.stderr.write(`[${finished}/${todo.length}] ${job.skill} ${job.testCase.id} ${job.version.label} r${job.rep}: not kept, ${result.infra}\n`)
      // A usage limit fails every later run too, so stop and let a rerun with --out resume.
      if (/limit/i.test(result.infra)) stopped = result.infra
      return
    }
    results.runs.push(result)
    writeFileSync(resultsFile, JSON.stringify(results, null, 2))
    const failed = [...Object.entries(result.graders).filter(([, g]) => !g.pass).map(([n]) => n), ...(result.judge && !result.judge.pass ? ['llm'] : []), ...(result.error ? [result.error] : [])]
    process.stderr.write(`[${finished}/${todo.length}] ${job.skill} ${job.testCase.id} ${job.version.label} r${job.rep}: ${result.pass ? 'PASS' : `FAIL (${failed.join(', ')})`} ${result.durationSec.toFixed(0)}s $${result.costUsd.toFixed(2)}\n`)
  })
  if (stopped) {
    writeFileSync(resultsFile, JSON.stringify(results, null, 2))
    process.stderr.write(`Stopped early (${stopped}). Rerun with --out ${out} to resume.\n`)
    process.exit(2)
  }
  results.runs.sort((a, b) => a.skill.localeCompare(b.skill) || a.caseOrder - b.caseOrder || a.version.localeCompare(b.version) || a.rep - b.rep)
  results.finished = new Date().toISOString()
  writeFileSync(resultsFile, JSON.stringify(results, null, 2))
  const markdown = renderMarkdown(results)
  writeFileSync(join(out, 'report.md'), markdown)
  process.stdout.write(`${markdown}\nResults: ${resultsFile}\n`)
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`)
  process.exit(1)
})
