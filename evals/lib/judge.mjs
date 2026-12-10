// LLM grader: one `claude -p` call per run with a concrete PASS/FAIL rubric.
import { spawn } from 'node:child_process'
import { loadExpected, loadSession, renderTranscript } from './fixtures.mjs'

const SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
    evidence: { type: 'array', items: { type: 'string' }, description: 'Short exact quotes from the reply that decided the verdict' },
    reason: { type: 'string' }
  },
  required: ['verdict', 'evidence', 'reason']
}

export const judgePrompt = ({ testCase, skill, reply, cliLog, extra }) => {
  const parts = [
    'You grade one reply from an AI assistant that was asked to use an ExtraBrain skill.',
    'Apply the rubric strictly and literally. Judge only what the reply says; do not reward effort.',
    'Quote the exact words from the reply that decide the verdict in `evidence`. If the rubric needs something the reply lacks, the verdict is FAIL and `evidence` may be empty.',
    '',
    `Skill under test: ${skill}`,
    `The user asked: ${testCase.prompt}`,
    '',
    '## Rubric',
    testCase.rubric
  ]
  if (testCase.fixture) {
    parts.push('', '## Source session (ground truth)', renderTranscript(loadSession(testCase.fixture)))
    const expected = loadExpected(testCase.fixture)
    if (expected) parts.push('', '## Expected findings for this session', JSON.stringify(expected, null, 2))
  }
  if (cliLog?.length) parts.push('', '## extrabrain CLI calls the assistant made (exit code)', ...cliLog.map((c) => `- extrabrain ${c.argv.join(' ')} (exit ${c.exit})`))
  if (extra) parts.push('', extra)
  parts.push('', '## Reply to grade', '<reply>', reply || '(empty reply)', '</reply>')
  return parts.join('\n')
}

export const runJudge = ({ prompt, model, cwd, env }) =>
  new Promise((resolve) => {
    const args = ['-p', prompt, '--model', model, '--output-format', 'json', '--json-schema', JSON.stringify(SCHEMA), '--tools', '', '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence']
    const child = spawn('claude', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('close', () => {
      try {
        const result = JSON.parse(out)
        const verdict = result.structured_output ?? JSON.parse(result.result)
        resolve({ pass: verdict.verdict === 'PASS', detail: verdict.reason, evidence: verdict.evidence ?? [], costUsd: result.total_cost_usd ?? 0 })
      } catch {
        resolve({ pass: false, detail: `judge failed: ${(err || out).trim().slice(0, 300)}`, evidence: [], costUsd: 0, error: true })
      }
    })
  })
