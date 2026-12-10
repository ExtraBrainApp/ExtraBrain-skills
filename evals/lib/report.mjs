// Aggregates run results and renders the before/after markdown table.

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0)
const pct = (x) => `${Math.round(x * 100)}%`
const fraction = (hits, total) => `${hits}/${total}`
const kTokens = (n) => `${(n / 1000).toFixed(0)}k`
const delta = (before, after) => (before ? `${after >= before ? '+' : ''}${Math.round(((after - before) / before) * 100)}%` : 'n/a')

export const aggregate = (runs) => {
  const groups = new Map()
  for (const run of runs) {
    const key = `${run.skill}\u0000${run.caseId}\u0000${run.version}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(run)
  }
  return [...groups.values()].map((group) => {
    const [first] = group
    const failing = {}
    for (const run of group) {
      for (const [name, result] of Object.entries(run.graders)) if (!result.pass) failing[name] = (failing[name] ?? 0) + 1
      if (run.judge && !run.judge.pass) failing.llm = (failing.llm ?? 0) + 1
      if (run.error) failing.error = (failing.error ?? 0) + 1
    }
    return {
      skill: first.skill,
      caseId: first.caseId,
      version: first.version,
      expectTrigger: first.expectTrigger,
      runs: group.length,
      triggered: group.filter((r) => r.triggered.includes(r.skill)).length,
      passed: group.filter((r) => r.pass).length,
      tokens: mean(group.map((r) => r.tokens)),
      seconds: mean(group.map((r) => r.durationSec)),
      costUsd: group.reduce((sum, r) => sum + r.costUsd + (r.judge?.costUsd ?? 0), 0),
      failing
    }
  })
}

const failingText = (failing) =>
  Object.entries(failing)
    .map(([name, n]) => `${name} ${n}`)
    .join(', ') || '-'

export const renderMarkdown = (results) => {
  const rows = aggregate(results.runs)
  const versions = results.meta.versions.map((v) => v.label)
  const lines = []
  const { meta } = results
  lines.push(`Model ${meta.model}, judge ${meta.judgeModel}, ${meta.reps} reps per case. Versions: ${meta.versions.map((v) => `${v.label} (${v.commit ?? v.source})`).join(', ')}.`, '')
  const cases = [...new Map(rows.map((r) => [`${r.skill}\u0000${r.caseId}`, r])).values()]
  const find = (r, version) => rows.find((x) => x.skill === r.skill && x.caseId === r.caseId && x.version === version)

  if (versions.length === 1) {
    lines.push('| Skill | Case | Should trigger | Triggered | Passed | Tokens | Seconds | Failing checks (runs) |', '| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const r of cases) {
      lines.push(`| ${r.skill.replace(/^extrabrain-/, '')} | ${r.caseId} | ${r.expectTrigger ? 'yes' : 'no'} | ${fraction(r.triggered, r.runs)} | ${fraction(r.passed, r.runs)} | ${kTokens(r.tokens)} | ${r.seconds.toFixed(0)} | ${failingText(r.failing)} |`)
    }
  } else {
    const [b, a] = versions
    lines.push(`| Skill | Case | Should trigger | Triggered ${b} → ${a} | Passed ${b} → ${a} | Tokens ${b} → ${a} | Seconds ${b} → ${a} | Failing checks in ${a} |`, '| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const r of cases) {
      const before = find(r, b)
      const after = find(r, a)
      if (!before || !after) continue
      lines.push(
        `| ${r.skill.replace(/^extrabrain-/, '')} | ${r.caseId} | ${r.expectTrigger ? 'yes' : 'no'} | ${fraction(before.triggered, before.runs)} → ${fraction(after.triggered, after.runs)} | ${fraction(before.passed, before.runs)} → ${fraction(after.passed, after.runs)} | ${kTokens(before.tokens)} → ${kTokens(after.tokens)} (${delta(before.tokens, after.tokens)}) | ${before.seconds.toFixed(0)} → ${after.seconds.toFixed(0)} (${delta(before.seconds, after.seconds)}) | ${failingText(after.failing)} |`
      )
    }
  }

  lines.push('', '| Version | Cases | Runs passed | Trigger accuracy | Mean tokens | Mean seconds | Cost (USD) |', '| --- | --- | --- | --- | --- | --- | --- |')
  for (const version of versions) {
    const mine = rows.filter((r) => r.version === version)
    const runs = results.runs.filter((r) => r.version === version)
    const correctTrigger = runs.filter((r) => r.triggered.includes(r.skill) === r.expectTrigger).length
    lines.push(`| ${version} | ${mine.length} | ${fraction(runs.filter((r) => r.pass).length, runs.length)} (${pct(runs.filter((r) => r.pass).length / (runs.length || 1))}) | ${pct(correctTrigger / (runs.length || 1))} | ${kTokens(mean(runs.map((r) => r.tokens)))} | ${mean(runs.map((r) => r.durationSec)).toFixed(0)} | ${mine.reduce((s, r) => s + r.costUsd, 0).toFixed(2)} |`)
  }
  return lines.join('\n') + '\n'
}
