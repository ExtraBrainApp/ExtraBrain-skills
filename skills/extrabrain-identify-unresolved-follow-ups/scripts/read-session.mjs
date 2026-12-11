#!/usr/bin/env node
// Read one ExtraBrain session through the extrabrain CLI and print it as a compact,
// chronological transcript that any agent can read in a terminal.
//
//   node read-session.mjs find [words...]        recent sessions, or sessions matching the words
//   node read-session.mjs read <session-id> [--page <n>]
//
// Read-only: it runs `extrabrain --json` session commands, exports into a new private
// temporary directory, prints text, and deletes the export. No dependencies beyond Node.js.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PAGE_CHARS = 8000 // stays under the tool-output limits of common agent harnesses
const MERGE_GAP_MS = 8000
const MERGE_MAX_CHARS = 600

const fail = (message, code = 1) => {
  process.stdout.write(`ERROR: ${message}\n`)
  process.exit(code)
}

// Newer CLIs send `error: { type, message, hint, retryable, details }`; older ones only
// `data.error` and a top-level message. Read both so old and new CLIs work side by side.
const errorType = (body) => body.error?.type ?? body.data?.error
const NOT_FOUND = new Set(['NOT_FOUND', 'TEXT_UNAVAILABLE', 'ORIGINAL_UNAVAILABLE', 'REPRESENTATION_UNAVAILABLE'])

// The type decides when there is one; the exit code and the text are only for untyped replies.
const isSnapshotConflict = (status, body) => {
  const type = errorType(body)
  return type ? type === 'SNAPSHOT_CONFLICT' : status === 5 || /snapshot/i.test(body.message ?? '')
}

// Exit 9 is not found. Older CLIs used exit 8 for it too, and the oldest sent no type at all.
const isNotFound = (status, body) => {
  const type = errorType(body)
  return status === 9 || NOT_FOUND.has(type) || (!type && /not found/i.test(body.message ?? ''))
}

const errorHint = (status, body) => {
  if (isSnapshotConflict(status, body)) {
    return ' ExtraBrain is busy with other reads right now. Wait a minute and try again.'
  }
  if (status === 3) {
    const error = errorType(body) ?? 'CONNECTION_UNAVAILABLE'
    return ` Could not connect to ExtraBrain (${error}). Follow "Recover a local connection" in SKILL.md.`
  }
  if (isNotFound(status, body)) return ' Run `find` to list sessions and their ids.'
  if (status === 8) return ' Update the ExtraBrain app; this version cannot share sessions yet.'
  const hint = typeof body.error?.hint === 'string' ? body.error.hint.trim() : ''
  return hint ? ` ${hint}` : ''
}

// Tells the CLI's usage summaries which skill ran it. The name comes from this skill's own
// SKILL.md, so every copy of this script reports its own skill. Older CLIs ignore the variable.
const skillCaller = () => {
  try {
    const skillFile = fileURLToPath(new URL('../SKILL.md', import.meta.url))
    const frontmatter = readFileSync(skillFile, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1]
    const name = frontmatter?.match(/^name: *([a-z0-9-]{1,64}) *\r?$/m)?.[1]
    return name ? `skill:${name}` : undefined
  } catch {
    return undefined
  }
}
const CALLER = skillCaller()
// Without a readable name, send no caller rather than one inherited from the parent process.
const CHILD_ENV = { ...process.env, EXTRABRAIN_CALLER: CALLER }
if (!CALLER) delete CHILD_ENV.EXTRABRAIN_CALLER

const cli = (args, { retryConflict = false } = {}) => {
  const result = spawnSync('extrabrain', ['--json', ...args], {
    encoding: 'utf8',
    env: CHILD_ENV,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true // no console window flashes when the agent runs as a desktop app on Windows
  })
  if (result.error) {
    fail(
      result.error.code === 'ENOENT'
        ? 'The extrabrain command was not found. Install it from https://github.com/ExtraBrainApp/ExtraBrain-cli and open a new terminal.'
        : `Could not run extrabrain: ${result.error.message}`
    )
  }
  let body
  try {
    body = JSON.parse(result.stdout)
  } catch {
    fail(`extrabrain returned no JSON (exit ${result.status}): ${(result.stderr || result.stdout).trim()}`)
  }
  if (!body || typeof body !== 'object') {
    fail(`extrabrain returned an unexpected reply (exit ${result.status}): ${result.stdout.trim()}`)
  }
  if (result.status !== 0 || body.code !== 0) {
    // The top-level message of newer CLIs ends with the CLI's own hint; errorHint picks the hint.
    const text = typeof body.error?.message === 'string' ? body.error.message : body.message
    const message = typeof text === 'string' ? text.trim().replace(/\.$/, '') : ''
    if (retryConflict && isSnapshotConflict(result.status, { ...body, message })) return null
    const hint = errorHint(result.status, { ...body, message })
    // Report an older CLI's exit 8 for a missing session as exit 9, so it never reads as "update the app".
    const status = result.status === 8 && isNotFound(8, { ...body, message }) ? 9 : result.status || 1
    fail(`extrabrain ${args.join(' ')} failed (exit ${result.status})${message ? `: ${message}` : ''}.${hint}`, status)
  }
  return body.data
}

const preflight = () => {
  const caps = cli(['capabilities'])
  if (caps.sessionApiVersion !== 'v1' || !caps.capabilities?.sessionData) {
    fail('This ExtraBrain app does not share session history yet. Update the app, then try again.', 8)
  }
}

const pad = (n) => String(n).padStart(2, '0')
const clock = (ms) => {
  if (!Number.isFinite(ms)) return '--:--'
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`
}
// Built by hand rather than with toLocaleString, whose output depends on the ICU build. The time
// is in the zone of this machine (or TZ), and the offset makes it unambiguous for the agent.
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const date = (unix) => {
  if (!Number.isFinite(unix)) return 'date unknown'
  const d = new Date(unix * 1000)
  const offset = -d.getTimezoneOffset()
  const zone = `UTC${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())} ${zone}`
}
const minutes = (meta) =>
  meta.endedAt && meta.endedAt > meta.startedAt ? `${Math.max(1, Math.round((meta.endedAt - meta.startedAt) / 60))} min` : 'length unknown'
const summaryLine = (s) =>
  `${s.id} | ${s.summaryTitle || '(untitled)'} | ${date(s.startedAt)} | ${minutes(s)} | ${s.status}`

const find = (words) => {
  preflight()
  const query = words.join(' ').trim()
  const page = query ? cli(['sessions', 'search', '--limit', '10', query]) : cli(['sessions', 'list', '--limit', '10'])
  const items = page.items ?? []
  const label = query ? `Sessions matching "${query}"` : 'Most recent sessions'
  const lines = [`${label}: ${items.length} of ${page.totalCount ?? items.length} (newest first)`, 'id | title | started | length | status']
  for (const s of items) lines.push(summaryLine(s) + (s.snippet && query ? `\n    match: ${s.snippet.replace(/\s+/g, ' ').trim()}` : ''))
  if (!items.length) lines.push('No sessions found. Try other words, or run `find` with no words to see recent sessions.')
  process.stdout.write(lines.join('\n') + '\n')
}

// Windows antivirus and indexers can hold a just-written file for a moment, so retry the delete.
const removeQuietly = (path) => {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Leave it to the OS temp cleanup rather than fail a finished read.
  }
}

const readJsonl = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

const read = (sessionId, pageNumber) => {
  preflight()
  const meta = cli(['sessions', 'get', sessionId])
  const parent = mkdtempSync(join(tmpdir(), 'extrabrain-session-'))
  // fail() exits the process, which skips finally blocks, so also clean up on exit.
  process.on('exit', () => removeQuietly(parent))
  let dir
  try {
    // The app can drop a read snapshot while an export runs; start a fresh export.
    for (let attempt = 1; ; attempt++) {
      dir = join(parent, `export-${attempt}`)
      if (cli(['sessions', 'export', '--output', dir, sessionId], { retryConflict: attempt < 6 })) break
      rmSync(dir, { recursive: true, force: true })
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300 * attempt + Math.random() * 1000)
    }
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
    const text = (value) => {
      if (value && typeof value === 'object' && value.contentId) {
        const entry = manifest.content?.[value.contentId]
        return entry ? readFileSync(join(dir, entry.file), 'utf8') : '[long text unavailable]'
      }
      return typeof value === 'string' ? value : ''
    }
    const transcript = readJsonl(join(dir, 'transcripts.jsonl'))
    const questions = readJsonl(join(dir, 'questions.jsonl'))
    // Without a start time (a session still recording), count from the earliest record instead.
    const created = [...transcript, ...questions].map((r) => r.createdAt).filter(Number.isFinite)
    const base = Number.isFinite(meta.startedAt) ? meta.startedAt : created.length ? Math.min(...created) : NaN
    // Milliseconds from the start, or NaN when unknown; clock() prints NaN as --:--.
    const sinceStart = (createdAt) => (Number.isFinite(createdAt) ? Math.max(0, (createdAt - base) * 1000) : NaN)
    const offset = (row) => (Number.isFinite(row.startTimeMs) ? row.startTimeMs : sinceStart(row.createdAt))
    // Rows without a time go last; the sort is stable, so ties keep their oldest-first order.
    const byTime = (key) => (a, b) => {
      const [x, y] = [key(a), key(b)].map((v) => (Number.isFinite(v) ? v : Infinity))
      return x === y ? 0 : x - y
    }
    // The API returns newest first; reading needs oldest first.
    const rows = transcript
      .toReversed()
      .map((row) => ({
        at: offset(row),
        who: row.audioSource === 'microphone' ? 'You' : row.speaker || 'Other',
        text: text(row.content).replace(/\s+/g, ' ').trim()
      }))
      .filter((row) => row.text)
      .sort(byTime((row) => row.at))
    const turns = []
    for (const row of rows) {
      const last = turns.at(-1)
      if (last && last.who === row.who && row.at - last.end <= MERGE_GAP_MS && last.text.length + row.text.length < MERGE_MAX_CHARS) {
        last.text += ` ${row.text}`
        last.end = row.at
      } else turns.push({ ...row, end: row.at })
    }
    const mine = rows.filter((r) => r.who === 'You').length
    const others = [...new Set(rows.filter((r) => r.who !== 'You').map((r) => r.who))]
    const header = [
      `SESSION ${meta.id}`,
      `Title: ${meta.summaryTitle || '(untitled)'}`,
      `Started: ${date(meta.startedAt)} (local time) | Length: ${minutes(meta)} | Status: ${meta.status}`,
      `Transcript: ${rows.length} lines, ${mine} from your microphone ("You"), others: ${others.join(', ') || 'none'}`,
      meta.summaryDescription ? `App summary: ${meta.summaryDescription}` : null,
      `Complete export: ${manifest.retrieval?.complete === false ? 'NO, some records were unavailable' : 'yes'}`
    ].filter(Boolean)
    const extras = []
    if (questions.length) {
      extras.push('', 'Questions the app detected (oldest first):')
      for (const q of questions.toReversed().sort(byTime((q) => q.createdAt)))
        extras.push(`- [${clock(sinceStart(q.createdAt))}] ${text(q.questionText)}`)
    }
    const facts = readJsonl(join(dir, 'facts.jsonl')).filter((f) => f.status !== 'superseded')
    if (facts.length) {
      extras.push('', 'Facts the app noted:')
      for (const f of facts.slice(0, 15)) extras.push(`- ${text(f.factText)}`)
      if (facts.length > 15) extras.push(`- (${facts.length - 15} more facts not shown; the transcript is the source of truth)`)
    }
    const body = turns.map((t) => `[${clock(t.at)}] ${t.who}: ${t.text}`)
    const pages = [[]]
    let size = 0
    for (const line of body) {
      if (size + line.length > PAGE_CHARS && pages.at(-1).length) {
        pages.push([])
        size = 0
      }
      pages.at(-1).push(line)
      size += line.length + 1
    }
    const page = Math.min(Math.max(1, pageNumber), pages.length)
    const out = page === 1 ? [...header, ...extras, ''] : [`SESSION ${meta.id} (continued)`]
    out.push(`Transcript page ${page} of ${pages.length}. [mm:ss] is time from the start; "You" is the microphone.`)
    out.push(...pages[page - 1])
    out.push(
      page < pages.length
        ? `--- More: run this script again with: read ${meta.id} --page ${page + 1}`
        : '--- End of transcript.'
    )
    process.stdout.write(out.join('\n') + '\n')
  } finally {
    removeQuietly(parent)
  }
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'find') find(rest)
else if (command === 'read' && rest[0]) {
  const at = rest.indexOf('--page')
  read(rest[0], at >= 0 ? Number(rest[at + 1]) || 1 : 1)
} else fail('Usage: node read-session.mjs find [words...] | read <session-id> [--page <n>]', 2)
