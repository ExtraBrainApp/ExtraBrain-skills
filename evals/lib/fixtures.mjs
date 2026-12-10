// Loads fixture sessions and their expected findings.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const EVALS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
export const FIXTURES_DIR = join(EVALS_DIR, 'fixtures')
const SESSIONS_DIR = join(FIXTURES_DIR, 'sessions')

export const loadSessions = () =>
  readdirSync(SESSIONS_DIR)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.expected.json'))
    .map((f) => JSON.parse(readFileSync(join(SESSIONS_DIR, f), 'utf8')))

export const loadSession = (id) => {
  const file = join(SESSIONS_DIR, `${id}.json`)
  if (!existsSync(file)) throw new Error(`Unknown fixture session ${id}`)
  return JSON.parse(readFileSync(file, 'utf8'))
}

export const loadExpected = (id) => {
  const file = join(SESSIONS_DIR, `${id}.expected.json`)
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

export const speaker = (who) => (who === 'You' || who.startsWith('You/') ? 'You' : who)

/** The transcript as read-session.mjs shows it, one row per line, for the LLM judge. */
export const renderTranscript = (session) =>
  [
    `Session title: ${session.summaryTitle}`,
    `Status: ${session.status}`,
    ...session.transcript.map(([at, who, text]) => `[${at}] ${speaker(who)}: ${text}`)
  ].join('\n')

/** Every time a reply may cite: transcript rows and app-detected questions. */
export const sessionTimes = (session) => [
  ...session.transcript.map(([at]) => at),
  ...(session.questions ?? []).map(([at]) => at)
]
