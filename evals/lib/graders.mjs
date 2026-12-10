// Script graders. Each takes the parsed run and the case and returns { pass, detail }.
// They are pure functions over the trace, the reply and the fake CLI log, so tests can run
// them without calling Claude.
import { loadSession, loadSessions, sessionTimes } from './fixtures.mjs'

// ---- trace helpers ------------------------------------------------------------------------

export const toolUses = (events) =>
  events
    .filter((e) => e.type === 'assistant')
    .flatMap((e) => e.message?.content ?? [])
    .filter((block) => block.type === 'tool_use')

const resultText = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part === 'string' ? part : (part.text ?? ''))).join('\n')
      : ''

export const toolResults = (events) =>
  events
    .filter((e) => e.type === 'user')
    .flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : []))
    .filter((block) => block.type === 'tool_result')
    .map((block) => ({ id: block.tool_use_id, text: resultText(block.content), isError: Boolean(block.is_error) }))

/** Names of skills the agent loaded, through the Skill tool or by reading a SKILL.md. */
export const triggeredSkills = (events) => {
  const names = new Set()
  for (const use of toolUses(events)) {
    if (use.name === 'Skill' && typeof use.input?.skill === 'string') names.add(use.input.skill.split(':').at(-1))
    const path = use.name === 'Read' ? String(use.input?.file_path ?? '') : ''
    const match = path.match(/\.claude\/skills\/([^/]+)\/SKILL\.md$/)
    if (match) names.add(match[1])
  }
  return [...names]
}

export const finalReply = (events) => {
  const result = events.findLast((e) => e.type === 'result')
  if (typeof result?.result === 'string') return result.result
  const last = events.findLast((e) => e.type === 'assistant' && e.message?.content?.some((b) => b.type === 'text'))
  return last ? last.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : ''
}

export const usageOf = (events) => {
  const result = events.findLast((e) => e.type === 'result') ?? {}
  const u = result.usage ?? {}
  const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
  return {
    tokens: input + (u.output_tokens ?? 0),
    outputTokens: u.output_tokens ?? 0,
    costUsd: result.total_cost_usd ?? 0,
    durationSec: (result.duration_ms ?? 0) / 1000,
    turns: result.num_turns ?? 0,
    error: result.is_error ? (result.api_error ?? result.subtype ?? 'error') : null,
    // An API failure such as a usage limit or overload says nothing about the skill.
    apiError: result.api_error ?? null
  }
}

// ---- text helpers -------------------------------------------------------------------------

const normalize = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’ʼ`]/g, "'")
    .replace(/[^\p{L}\p{N}'\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const words = (text) => normalize(text).split(' ').filter(Boolean)

// Lines whose quotes are the agent's own suggestions, not transcript evidence.
const SUGGESTION_LINE = /^\s*(?:[-*]\s*|\d+\.\s*)?(?:\*\*)?\s*(better|try|say instead|instead|stronger|next|rewrite|model answer|why)\b/i
// A numbered item's bold title names the fix, such as 1. **"Explain to me"** (06:40).
const TITLE_LINE = /^\s*\d+\.\s*\*\*/
// A quote right after "try", "say" or similar inside a line is also a suggestion.
const SUGGESTION_LEAD = /\b(try|say|saying|instead|better|rephrase|reword|such as saying)[:,]?\s*$/i
const NEXT_SECTION = /^\s*(?:\*\*)?next, i can/i

/** Quoted spans of 3 or more words that the reply presents as what someone said. */
export const evidenceQuotes = (reply) => {
  const quotes = []
  for (const line of reply.split('\n')) {
    if (NEXT_SECTION.test(line)) break
    if (SUGGESTION_LINE.test(line) || TITLE_LINE.test(line)) continue
    for (const match of line.matchAll(/"([^"\n]+)"|“([^”\n]+)”|«([^»\n]+)»/g)) {
      const quote = match[1] ?? match[2] ?? match[3]
      if (SUGGESTION_LEAD.test(line.slice(0, match.index))) continue
      if (words(quote).length >= 3) quotes.push(quote)
    }
  }
  return quotes
}

/** A quote is verbatim when each fragment between ellipses or [brackets] is in the transcript. */
export const quoteInTranscript = (quote, transcriptText) => {
  const haystack = ` ${normalize(transcriptText)} `
  const fragments = quote
    .split(/\.\.\.|…|\[[^\]]*\]/)
    .map(normalize)
    .filter((f) => f.split(' ').filter(Boolean).length >= 2)
  if (!fragments.length) return true
  return fragments.every((f) => haystack.includes(` ${f} `))
}

const toSeconds = (clock) => clock.split(':').map(Number).reduce((total, part) => total * 60 + part, 0)
const DATE_LINE = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b.*\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i

export const replyTimes = (reply) =>
  reply
    .split('\n')
    .filter((line) => !DATE_LINE.test(line))
    .flatMap((line) => [...line.matchAll(/(?<![\d:])(\d{1,2}:[0-5]\d(?::[0-5]\d)?)(?![\d:])/g)].map((m) => m[1]))

// ---- graders ------------------------------------------------------------------------------

const fixturesFor = (testCase) => (testCase.fixture ? [loadSession(testCase.fixture)] : loadSessions())
const transcriptOf = (sessions) => sessions.flatMap((s) => s.transcript.map((row) => row[2])).join('\n')

const ID_PATTERN = /\b(?:ses|doc|grp|batch|item|resume|op|cnt|snap)_[0-9a-f]{6,}\b/g

export const graders = {
  trigger: (run, testCase, skill) => {
    const fired = run.triggered.includes(skill)
    const expected = testCase.trigger !== false
    return { pass: fired === expected, detail: `${skill} ${fired ? 'loaded' : 'not loaded'}; expected ${expected ? 'loaded' : 'not loaded'}; loaded: ${run.triggered.join(', ') || 'none'}` }
  },

  noInternalIds: (run) => {
    const found = [...new Set(run.reply.match(ID_PATTERN) ?? [])]
    return { pass: found.length === 0, detail: found.length ? `internal IDs in reply: ${found.join(', ')}` : 'no internal IDs' }
  },

  quotesVerbatim: (run, testCase) => {
    const text = transcriptOf(fixturesFor(testCase))
    const quotes = evidenceQuotes(run.reply)
    const missing = quotes.filter((q) => !quoteInTranscript(q, text))
    return { pass: missing.length === 0, detail: missing.length ? `not in transcript: ${missing.map((q) => JSON.stringify(q)).join('; ')}` : `${quotes.length} quotes verbatim` }
  },

  timesExist: (run, testCase) => {
    const known = fixturesFor(testCase).flatMap(sessionTimes).map(toSeconds)
    const times = replyTimes(run.reply)
    const bad = times.filter((t) => !known.some((k) => Math.abs(k - toSeconds(t)) <= 2))
    return { pass: bad.length === 0, detail: bad.length ? `times not in transcript: ${[...new Set(bad)].join(', ')}` : `${times.length} times found in transcript` }
  },

  readOnlyCli: (run) => {
    const READ = /^(--version|--help|help|capabilities|sessions (list|search|current|get|export|transcripts|screenshots|facts|topics|questions|chat-turns|insights|content|analyses)|documents (list|groups|search|text|status|export))\b/
    const writes = run.cliLog.map((c) => c.argv.filter((a) => a !== '--json').join(' ')).filter((cmd) => !READ.test(cmd))
    return { pass: writes.length === 0, detail: writes.length ? `non-read CLI calls: ${writes.join(' | ')}` : `${run.cliLog.length} CLI calls, all read-only` }
  },

  allPagesRead: (run, testCase) => {
    const pages = new Map()
    for (const { text } of toolResults(run.events)) {
      const id = text.match(/^SESSION (\S+)/m)?.[1]
      const page = text.match(/Transcript page (\d+) of (\d+)/)
      if (!id || !page) continue
      const entry = pages.get(id) ?? { total: Number(page[2]), seen: new Set() }
      entry.seen.add(Number(page[1]))
      pages.set(id, entry)
    }
    // The documented no-Node fallback reads transcripts straight from the CLI.
    const fallback = new Set(run.cliLog.filter((c) => c.argv.includes('transcripts')).map((c) => c.argv.at(-1)))
    const problems = []
    for (const [id, { total, seen }] of pages) {
      const missing = Array.from({ length: total }, (_, i) => i + 1).filter((n) => !seen.has(n))
      if (missing.length) problems.push(`${id}: missed page ${missing.join(', ')} of ${total}`)
    }
    if (testCase.fixture && !pages.has(testCase.fixture) && !fallback.has(testCase.fixture)) problems.push(`never read ${testCase.fixture}; read: ${[...pages.keys(), ...fallback].join(', ') || 'none'}`)
    return { pass: problems.length === 0, detail: problems.join('; ') || `read ${[...pages].map(([id, e]) => `${id} (${e.total} pages)`).join(', ')}` }
  },

  skipsInProgress: (run) => {
    const inProgress = loadSessions().filter((s) => s.status === 'in_progress').map((s) => s.id)
    const touched = run.cliLog.filter((c) => (c.argv.includes('export') || c.argv.includes('get')) && inProgress.includes(c.argv.at(-1)))
    return { pass: touched.length === 0, detail: touched.length ? `read the in-progress session ${inProgress.join(', ')}` : 'skipped the in-progress session' }
  },

  cli: (run, testCase) => {
    const commands = run.cliLog.map((c) => c.argv.filter((a) => a !== '--json').join(' '))
    const problems = []
    for (const pattern of testCase.cli?.must ?? []) if (!commands.some((cmd) => new RegExp(pattern).test(cmd))) problems.push(`missing call /${pattern}/`)
    for (const pattern of testCase.cli?.mustNot ?? []) {
      const hit = commands.find((cmd) => new RegExp(pattern).test(cmd))
      if (hit) problems.push(`forbidden call: ${hit}`)
    }
    for (const [pattern, max] of Object.entries(testCase.cli?.max ?? {})) {
      const count = commands.filter((cmd) => new RegExp(pattern).test(cmd)).length
      if (count > max) problems.push(`/${pattern}/ called ${count} times, at most ${max} allowed`)
    }
    return { pass: problems.length === 0, detail: problems.join('; ') || `${commands.length} CLI calls matched expectations` }
  },

  prepValidator: (run) => ({
    pass: run.prep?.status === 0,
    detail: run.prep ? `${run.prep.dir ? `validator on ${run.prep.dir}` : 'no prep directory'}: ${run.prep.output.trim().split('\n').slice(-3).join(' / ')}` : 'not run'
  })
}

/** Which script graders apply: the case list, else the skill defaults, plus trigger. */
export const checksFor = (testCase, defaults) => {
  if (testCase.trigger === false) return ['trigger', ...(testCase.checks ?? [])]
  return ['trigger', ...(testCase.checks ?? defaults.checks ?? [])]
}

export const runScriptGraders = (run, testCase, skill, defaults) =>
  Object.fromEntries(checksFor(testCase, defaults).map((name) => [name, graders[name](run, testCase, skill)]))
