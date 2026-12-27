#!/usr/bin/env node
// Read one ExtraBrain session through the extrabrain CLI and print it as a compact,
// chronological transcript that any agent can read in a terminal.
//
//   node read-session.mjs find [words...] [--page <n>]   recent sessions, or sessions matching the words
//   node read-session.mjs latest [words...]      the newest finished session with a transcript
//   node read-session.mjs current                the session open in the app, or the one listening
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
const PART_GAP_S = 120 // listening that started this much later is a new part of the session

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

const cli = (args, { retryConflict = false, missingOk = false } = {}) => {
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
    if (missingOk && isNotFound(result.status, { ...body, message })) return undefined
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
  return caps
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
// Newer apps send `title` (the summary title, else the first typed message), `lastActivityAt`,
// `pinnedAt` and `transcriptCount`. Older apps send none of them, and their output stays as it was.
const title = (s) => s.title || s.summaryTitle || '(untitled)'
const newerApp = (s) => s.lastActivityAt !== undefined
// `status` and `endedAt` describe listening: `in_progress` while ExtraBrain listens, and `endedAt`
// is when listening last stopped. In a newer app a session can be continued days later, so a long
// span is not its length.
const CONTINUED_SPAN_S = 6 * 3600
const minutes = (meta) => {
  if (!(meta.endedAt && meta.endedAt > meta.startedAt)) return 'length unknown'
  if (newerApp(meta) && meta.endedAt - meta.startedAt > CONTINUED_SPAN_S) return 'continued later, length unknown'
  return `${Math.max(1, Math.round((meta.endedAt - meta.startedAt) / 60))} min`
}
const TYPED_MAX_CHARS = 1500
const TYPED_MAX_MESSAGES = 20
// `transcriptCount` counts spoken lines only, so 0 is also a session that just started listening.
// Summaries have no typed chat count; only a search match in typed chat proves it is there.
const noTranscript = (s) =>
  s.status === 'in_progress' ? 'no transcript yet' : s.snippetSource === 'messages' ? 'no transcript, typed chat' : 'no transcript'
const notes = (s) => [s.pinnedAt ? 'pinned' : null, s.transcriptCount === 0 ? noTranscript(s) : null].filter(Boolean).join(', ') || '-'
// Typing moves a session up the list without adding spoken lines, so newer apps also show when
// listening last stopped: the skills pick the latest meeting by that, not by list position.
const lastListened = (s) => (s.status === 'in_progress' ? 'listening now' : s.transcriptCount === 0 ? '-' : date(s.endedAt))
const COLUMNS = 'id | title | started | length | status'
const NEWER_COLUMNS = 'id | title | started | last listened | last active | length | status | notes'
const summaryLine = (s) =>
  newerApp(s)
    ? `${s.id} | ${title(s)} | ${date(s.startedAt)} | ${lastListened(s)} | ${date(s.lastActivityAt)} | ${minutes(s)} | ${s.status} | ${notes(s)}`
    : `${s.id} | ${title(s)} | ${date(s.startedAt)} | ${minutes(s)} | ${s.status}`
const SNIPPET_SOURCES = { summary: 'app summary', transcripts: 'transcript', messages: 'typed chat', analyses: 'app answer', 'chat-turns': 'chat' }

const FIND_PAGE = 10
const LIST_MAX = 200 // the most one list call returns, in every app and CLI that shares sessions
const sessionPage = (query, limit) =>
  query ? cli(['sessions', 'search', '--limit', String(limit), query]) : cli(['sessions', 'list', '--limit', String(limit)])

const listing = (label, items, total, offset = 0) => {
  const range = offset ? `${offset + 1}-${offset + items.length}` : String(items.length)
  // Newer apps order by last activity, so a session continued today comes before one started yesterday.
  const lines = items.some(newerApp)
    ? [`${label}: ${range} of ${total} (most recently active first)`, NEWER_COLUMNS]
    : [`${label}: ${range} of ${total} (newest first)`, COLUMNS]
  for (const s of items) {
    const source = s.snippetSource ? ` (${SNIPPET_SOURCES[s.snippetSource] ?? s.snippetSource})` : ''
    lines.push(summaryLine(s) + (s.snippet ? `\n    match${source}: ${s.snippet.replace(/\s+/g, ' ').trim()}` : ''))
  }
  return lines
}

// Shows 10 sessions a page. A later page asks for every session up to it and shows the last 10,
// which needs no cursor, so it works the same with every CLI.
const find = (words, pageNumber) => {
  preflight()
  const query = words.join(' ').trim()
  const offset = (pageNumber - 1) * FIND_PAGE
  if (offset >= LIST_MAX) fail(`find shows at most ${LIST_MAX / FIND_PAGE} pages. Try more specific words.`, 2)
  const page = sessionPage(query, offset + FIND_PAGE)
  const all = page.items ?? []
  const items = all.slice(offset)
  const total = page.totalCount ?? all.length
  const label = query ? `Sessions matching "${query}"` : 'Most recent sessions'
  const lines = []
  if (offset && !items.length) lines.push(`${label}: no sessions on page ${pageNumber}; there are ${total}.`)
  else lines.push(...listing(label, items.map((s) => (query ? s : { ...s, snippet: undefined })), total, offset))
  if (!all.length) lines.push('No sessions found. Try other words, or run `find` with no words to see recent sessions.')
  const left = total - offset - items.length
  if (items.length && left > 0 && offset + FIND_PAGE < LIST_MAX) {
    const quoted = query ? `"${query.replace(/"/g, '')}" ` : ''
    lines.push(`--- ${left} more. Next ${Math.min(FIND_PAGE, left)}: run this script again with: find ${quoted}--page ${pageNumber + 1}`)
  } else if (items.length && left > 0) {
    lines.push(`--- ${left} more, but find can not page past the ${LIST_MAX} most recent sessions. Search with words that name the session instead.`)
  }
  process.stdout.write(lines.join('\n') + '\n')
}

// Picks the newest finished session that has spoken lines, so "my latest meeting" never lands on
// one that is still listening or holds no transcript, and says which newer sessions it passed.
// Newer apps count spoken lines in the list (`transcriptCount`) and order it by last activity,
// where typing moves a session up without new speech, so the pick is the latest `endedAt`. Older
// apps order by start and send no count, so the first finished session whose `sessions get`
// counts transcripts wins. Each `sessions get` holds one of the app's few read snapshots, so
// older apps are asked about only the newest few, which keeps other reads' snapshots alive.
const LATEST_GETS = 5
// Search also matches sessions that only mention the words: "standup" said in a planning call,
// or, in newer apps, typed chat and app answers. So the pick comes from the best kind of match
// that has a finished session with a transcript: title or summary, then transcript, then the rest.
// Older apps send no `snippetSource` and search only summaries and transcripts.
const MATCH_TIERS = { summary: 0, transcripts: 1 }
const latest = (words) => {
  preflight()
  const query = words.join(' ').trim()
  const page = sessionPage(query, LIST_MAX)
  const items = page.items ?? []
  const total = page.totalCount ?? items.length
  const scope = (n) => `${n} session${n === 1 ? '' : 's'}${query ? ` matching "${query}"` : ''}`
  if (!items.length) {
    process.stdout.write(
      query ? `No sessions match "${query}". Try fewer or other words, or run \`latest\` with no words.\n` : 'No sessions found.\n'
    )
    return
  }
  const newer = items.some(newerApp)
  const sourceOf = (s) =>
    s.snippetSource ?? (`${s.summaryTitle ?? ''} ${s.summaryDescription ?? ''}`.toLowerCase().includes(query.toLowerCase()) ? 'summary' : 'transcripts')
  const sourceName = (s) => SNIPPET_SOURCES[sourceOf(s)] ?? sourceOf(s)
  const tierOf = (s) => (query ? MATCH_TIERS[sourceOf(s)] ?? 2 : 0)
  const facts = new Map()
  let gets = 0
  let capped = false
  const check = (s) => {
    let spoken = s.transcriptCount
    let gone = false
    if (s.status === 'completed' && !Number.isFinite(spoken)) {
      gets++
      const meta = cli(['sessions', 'get', s.id], { missingOk: true })
      gone = meta === undefined
      spoken = meta?.counts?.transcripts
    }
    // A count the app does not send is no reason to pass a session over.
    const fact = { usable: !gone && s.status === 'completed' && (!Number.isFinite(spoken) || spoken > 0), gone }
    facts.set(s, fact)
    return fact
  }
  let best = null
  for (let tier = 0; tier <= 2 && !best; tier++) {
    for (const s of items.filter((item) => tierOf(item) === tier)) {
      // Nothing further down a newer app's list can have stopped listening later than the pick.
      if (best && newer && Number.isFinite(s.lastActivityAt) && s.lastActivityAt < best.endedAt) break
      // Each `sessions get` holds one of the few read snapshots of an older app, so ask about only a
      // few sessions and leave the rest to other reads.
      if (!newer && s.status === 'completed' && gets >= LATEST_GETS) {
        capped = true
        break
      }
      if (!check(s).usable) continue
      if (!best || (newer && s.endedAt > best.endedAt)) best = s
      if (!newer) break
    }
  }
  const lines = []
  if (best) {
    lines.push(`Latest finished session with a transcript, among ${scope(total)}:`, newer ? NEWER_COLUMNS : COLUMNS, summaryLine(best))
    const tier = tierOf(best)
    if (query && best.snippet) lines.push(`    match (${sourceName(best)}): ${best.snippet.replace(/\s+/g, ' ').trim()}`)
    if (tier === 1) lines.push('The words are in its transcript, not its title or summary: check that the match fits what the user asked.')
    if (tier === 2) lines.push(`The words match only its ${sourceName(best)}, not a title, summary or transcript: ask the user to confirm this is the session before you read it.`)
    const newerItems = items.slice(0, items.indexOf(best))
    const reason = (s) => {
      const fact = facts.get(s)
      if (fact?.gone) return 'it was deleted while this ran'
      if (s.status === 'in_progress') return 'ExtraBrain is still listening to it'
      if (s.status !== 'completed') return `its status is ${s.status}`
      return fact && !fact.usable ? 'it has no transcript' : null
    }
    const show = (heading, list, why) => {
      if (!list.length) return
      lines.push(heading)
      for (const s of list.slice(0, 5)) lines.push(`- "${title(s)}" (${date(s.startedAt)}): ${why(s)}`)
      if (list.length > 5) lines.push(`- and ${list.length - 5} more`)
    }
    show('Skipped newer sessions (tell the user):', newerItems.filter(reason), reason)
    show(
      'Newer sessions that only mention the words (not the one asked for):',
      newerItems.filter((s) => !reason(s) && tierOf(s) > tier),
      (s) => `"${query}" appears only in its ${sourceName(s)}`
    )
    lines.push(`Next: run this script again with: read ${best.id}`)
  } else {
    lines.push(`No finished session with a transcript among ${capped ? `the newest ${scope(gets)} checked` : scope(items.length)}${total > items.length ? ` (of ${total})` : ''}.`)
    lines.push(...listing(query ? `Newest sessions matching "${query}"` : 'Newest sessions', items.slice(0, 5).map((s) => ({ ...s, snippet: undefined })), total))
    if (capped) lines.push('Older sessions were not checked: run `find` to list them.')
  }
  process.stdout.write(lines.join('\n') + '\n')
}

// Newer apps tell the session open in the app (`selectedSessionId`) apart from the one receiving
// audio (`activeSessionId`). Older apps send only `activeSessionId`, which is null when not listening.
const current = () => {
  preflight()
  const now = cli(['sessions', 'current'])
  const selected = now.selectedSessionId ?? null
  const active = now.activeSessionId ?? null
  const lines = []
  const show = (label, id) => {
    const s = cli(['sessions', 'get', id])
    lines.push(label, newerApp(s) ? NEWER_COLUMNS : COLUMNS, summaryLine(s))
  }
  // CLI 0.1.17 and newer fill selectedSessionId from activeSessionId on older apps and say so.
  if (now.selectedSessionId !== undefined && now.selectionReported !== false) {
    if (selected) show(`Session open in the app${selected === active ? ', listening now' : ''}:`, selected)
    else lines.push('No session is open in the app.')
    if (active && active !== selected) show('Session listening now (not the one open in the app):', active)
  } else if (active) show('Session listening now:', active)
  else lines.push('No session is listening now. This ExtraBrain app reports only a session that is listening; run `find` to pick one.')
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
    // A session can be continued later. Each time listening starts, `startTimeMs` counts from zero
    // again, so rows that have both times are grouped into parts by when their count started
    // (`createdAt` minus the row's end, or its start when the end is unknown). Part 1 counts from
    // the session start, later parts from their own.
    const anchorOf = (r) =>
      Number.isFinite(r.startTimeMs) && Number.isFinite(r.createdAt)
        ? r.createdAt - (Number.isFinite(r.endTimeMs) && r.endTimeMs >= r.startTimeMs ? r.endTimeMs : r.startTimeMs) / 1000
        : NaN
    const anchors = transcript
      .map(anchorOf)
      .filter(Number.isFinite)
      .sort((a, b) => a - b)
    // In a newer app a session can be typed in first and listened to later, so date the first
    // listening run too when it started well after the session.
    const lateStart = newerApp(meta) && anchors.length > 0 && anchors[0] - base > PART_GAP_S
    const partStarts = [lateStart ? anchors[0] : base]
    anchors.forEach((anchor, i) => {
      if (i && anchor - anchors[i - 1] > PART_GAP_S) partStarts.push(anchor)
    })
    // Index of the last part that started at or before this time; part 1 when unknown.
    const partAt = (time) => {
      let part = 0
      for (let i = 1; i < partStarts.length; i++) if (Number.isFinite(time) && time >= partStarts[i] - 1) part = i
      return part
    }
    // Milliseconds from the start of the row's part, or NaN when unknown; clock() prints NaN as --:--.
    const sincePartStart = (createdAt, part) =>
      Number.isFinite(createdAt) ? Math.max(0, (createdAt - partStarts[part]) * 1000) : NaN
    const place = (row) => {
      const anchor = anchorOf(row)
      const part = partAt(Number.isFinite(anchor) ? anchor : row.createdAt)
      return { part, at: Number.isFinite(row.startTimeMs) ? row.startTimeMs : sincePartStart(row.createdAt, part) }
    }
    // Rows without a time go last; the sort is stable, so ties keep their oldest-first order.
    const byTime = (key) => (a, b) => {
      const [x, y] = [key(a), key(b)].map((v) => (Number.isFinite(v) ? v : Infinity))
      return x === y ? 0 : x - y
    }
    // The API returns newest first; reading needs oldest first.
    const rows = transcript
      .toReversed()
      .map((row) => ({
        ...place(row),
        who: row.audioSource === 'microphone' ? 'You' : row.speaker || 'Other',
        text: text(row.content).replace(/\s+/g, ' ').trim()
      }))
      .filter((row) => row.text)
      .sort(byTime((row) => row.at))
      .sort((a, b) => a.part - b.part)
    const turns = []
    for (const row of rows) {
      const last = turns.at(-1)
      if (last && last.part === row.part && last.who === row.who && row.at - last.end <= MERGE_GAP_MS && last.text.length + row.text.length < MERGE_MAX_CHARS) {
        last.text += ` ${row.text}`
        last.end = row.at
      } else turns.push({ ...row, end: row.at })
    }
    const parts = partStarts.length
    const stamp = (part, at) => (parts > 1 ? `[part ${part + 1}, ${clock(at)}]` : `[${clock(at)}]`)
    const mine = rows.filter((r) => r.who === 'You').length
    const others = [...new Set(rows.filter((r) => r.who !== 'You').map((r) => r.who))]
    // CLI 0.1.17 and newer export typed chat as messages.jsonl when the app serves it. Older CLIs
    // leave it out, so only the count from `sessions get` says it exists.
    const typed = existsSync(join(dir, 'messages.jsonl')) ? readJsonl(join(dir, 'messages.jsonl')) : null
    const typedMessages = typed ? typed.length : Number.isFinite(meta.counts?.messages) ? meta.counts.messages : 0
    const listened = parts > 1 || lateStart ? partStarts.map((_, i) => Math.max(0, ...rows.filter((r) => r.part === i && Number.isFinite(r.at)).map((r) => r.at))) : []
    const atLeast = `at least ${Math.max(1, Math.round(listened.reduce((a, b) => a + b, 0) / 60000))} min`
    const length = parts > 1 ? `${atLeast} in ${parts} parts` : lateStart ? atLeast : minutes(meta)
    const header = [
      `SESSION ${meta.id}`,
      `Title: ${title(meta)}`,
      newerApp(meta)
        ? `Started: ${date(meta.startedAt)} (local time) | Last active: ${date(meta.lastActivityAt)} | Length: ${length} | Status: ${meta.status}${meta.pinnedAt ? ' | Pinned' : ''}`
        : `Started: ${date(meta.startedAt)} (local time) | Length: ${minutes(meta)} | Status: ${meta.status}`,
      parts > 1
        ? `Listened ${parts} times: ${partStarts.map((start, i) => `part ${i + 1} started ${date(start)}`).join('; ')}. Times count from the start of each part.`
        : lateStart
          ? `Listening started ${date(partStarts[0])}, after the session was started. Times count from there.`
          : null,
      `Transcript: ${rows.length} lines, ${mine} from your microphone ("You"), others: ${others.join(', ') || 'none'}`,
      typedMessages
        ? `Typed chat: ${typedMessages} message${typedMessages === 1 ? '' : 's'} typed in the app, ${
            typed ? 'listed below, not part of the transcript' : 'not shown: this extrabrain CLI can not read typed chat, and `extrabrain update` adds it'
          }.`
        : null,
      meta.summaryDescription ? `App summary: ${meta.summaryDescription}` : null,
      `Complete export: ${manifest.retrieval?.complete === false ? 'NO, some records were unavailable' : 'yes'}`
    ].filter(Boolean)
    const extras = []
    if (questions.length) {
      extras.push('', 'Questions the app detected (oldest first):')
      for (const q of questions.toReversed().sort(byTime((q) => q.createdAt))) {
        const part = partAt(q.createdAt)
        extras.push(`- ${stamp(part, sincePartStart(q.createdAt, part))} ${text(q.questionText)}`)
      }
    }
    if (typed?.length) {
      extras.push('', 'Chat typed in the app (oldest first):')
      const sorted = typed.toReversed().sort(byTime((m) => m.createdAt))
      for (const m of sorted.slice(0, TYPED_MAX_MESSAGES)) {
        const prompt = text(m.prompt).replace(/\s+/g, ' ').trim()
        const shown = prompt.length > TYPED_MAX_CHARS ? `${prompt.slice(0, TYPED_MAX_CHARS)} [${prompt.length - TYPED_MAX_CHARS} more characters]` : prompt
        const action = typeof m.actionName === 'string' && m.actionName ? `(action: ${m.actionName}) ` : ''
        extras.push(`- ${date(m.createdAt)}: ${action}${shown || '(empty)'}`)
      }
      if (sorted.length > TYPED_MAX_MESSAGES) extras.push(`- (${sorted.length - TYPED_MAX_MESSAGES} more typed messages not shown)`)
    }
    const facts = readJsonl(join(dir, 'facts.jsonl')).filter((f) => f.status !== 'superseded')
    if (facts.length) {
      extras.push('', 'Facts the app noted:')
      for (const f of facts.slice(0, 15)) extras.push(`- ${text(f.factText)}`)
      if (facts.length > 15) extras.push(`- (${facts.length - 15} more facts not shown; the transcript is the source of truth)`)
    }
    const body = []
    for (const [i, t] of turns.entries()) {
      if (parts > 1 && t.part !== turns[i - 1]?.part) body.push(`--- Part ${t.part + 1}, started ${date(partStarts[t.part])}`)
      body.push(`${stamp(t.part, t.at)} ${t.who}: ${t.text}`)
    }
    if (!rows.length && typedMessages) {
      body.push(
        typed
          ? '(No transcript. This session holds only the typed chat listed above.)'
          : '(No transcript. This session holds only chat typed in the app, which this extrabrain CLI can not read.)'
      )
    } else if (!rows.length && newerApp(meta)) {
      body.push(meta.status === 'in_progress' ? '(No transcript yet. ExtraBrain is listening, and nothing has been transcribed.)' : '(No transcript and no typed chat.)')
    }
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
    out.push(
      `Transcript page ${page} of ${pages.length}. [mm:ss] is time from the start${parts > 1 ? ' of its part' : lateStart ? ' of listening' : ''}; "You" is the microphone.`
    )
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

// Only --page is an option; anything else that looks like one would become search words.
const pageOption = (args) => {
  const at = args.indexOf('--page')
  const page = at >= 0 ? Number(args[at + 1]) : 1
  if (at >= 0 && !(Number.isInteger(page) && page >= 1)) fail('--page needs a page number, such as --page 2', 2)
  const words = at >= 0 ? args.filter((_, i) => i !== at && i !== at + 1) : args
  const stray = words.find((word) => word.startsWith('--'))
  if (stray) fail(`Unknown option ${stray}. Usage: find [words...] [--page <n>]`, 2)
  return { words, page }
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'find') {
  const { words, page } = pageOption(rest)
  find(words, page)
} else if (command === 'latest') {
  const { words, page } = pageOption(rest)
  if (page !== 1) fail('latest has no pages. Use find --page to list more sessions.', 2)
  latest(words)
}
else if (command === 'current' && !rest.length) current()
else if (command === 'read' && rest[0]) {
  const at = rest.indexOf('--page')
  read(rest[0], at >= 0 ? Number(rest[at + 1]) || 1 : 1)
} else fail('Usage: node read-session.mjs find [words...] [--page <n>] | latest [words...] | current | read <session-id> [--page <n>]', 2)
