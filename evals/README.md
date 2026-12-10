# Skill evals

A before/after harness for the skills in `skills/`. It runs every case headless with `claude -p` against a fake `extrabrain` CLI and fixed fake data, grades each run, and prints a markdown table comparing two versions of the skills. Nothing here is installed with the skills.

The runs call Claude and cost money, so they never run in `node --test test/*.test.mjs`. The unit tests in `test/evals-fake-cli.test.mjs` cover the fake CLI, the fixtures, the case files and the graders.

## Run it

```sh
# Compare main with your working tree, all skills, 3 reps per case
node evals/run.mjs --skill all --before main --after WORKTREE

# One skill, one case, quick check
node evals/run.mjs --skill extrabrain-review-interview --case default --before WORKTREE --reps 1

# Re-render the table of an earlier run, or one version of it merged with another run
node evals/run.mjs --report evals/results/<run>/results.json
node evals/run.mjs --report a/results.json,b/results.json --only d98a0db
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--skill <name,...\|all>` | `all` | Skills to run |
| `--before <version>` | `main` | First version: a git ref, `WORKTREE`, or a directory that holds `skills/` |
| `--after <version>` | none | Second version. Without it, the run is a baseline of `--before` only |
| `--case <glob>` | all | Case ids to run, such as `near-miss-*` |
| `--reps <n>` | `3` | Runs per case and version |
| `-j <n>` | `4` | Runs at once |
| `--model <id>` | `claude-sonnet-5-5` | Model under test, pinned |
| `--judge-model <id>` | `claude-sonnet-5-5` | Model for the LLM grader |
| `--no-judge` | | Skip the LLM grader |
| `--out <dir>` | `evals/results/<time>` | Output directory. Rerunning with the same `--out` skips runs already in its `results.json` |
| `--report <file,...>` | | Print the table of earlier runs instead of running; several files are merged |
| `--only <version>` | | With `--report`, keep one version, such as the after side of a comparison |
| `--regrade <results.json>` | | Re-run the script graders on the saved traces of a finished run, keeping the LLM verdicts; use after fixing a grader |

Output: `results.json` (every run with every grader verdict, tokens, cost and seconds), `report.md` (the table), and `runs/<skill>/<case>/<version>-r<n>/` with the stream-json `trace.jsonl`, the fake CLI's `cli-log.jsonl`, `reply.md`, the agent's working directory and its `TMPDIR`. `evals/results/` is git-ignored.

## How a run works

For each case, version and rep, `run.mjs`:

1. Creates a fresh directory with all eight skills of that version in `.claude/skills/`, so near-miss prompts can route to a sibling skill. Cases with `"workspace": true` also get `fixtures/workspace/` (local files to import).
2. Runs `claude -p '<prompt>' --output-format stream-json --verbose` there with the pinned model, `--setting-sources project` and `--strict-mcp-config` (no user skills, plugins, MCP servers or CLAUDE.md), a fixed tool list, `TZ=UTC`, a private `TMPDIR`, `CLAUDECODE` unset, and the fake CLI first on `PATH`, installed as `extrabrain` in the run's own `home/.local/bin`.
3. Detects the trigger: a `Skill` tool call whose `skill` is the skill under test, or a `Read` of its `SKILL.md`.
4. Runs the script graders and one LLM grader, then records tokens, cost and seconds from the result event.

A run passes when every grader passes. The table shows, per case: how often the skill triggered, how often the run passed, mean tokens and seconds, and which checks failed.

## Why not `claude plugin eval`

`claude plugin eval` (Claude Code 2.1.269 and later) was the first choice, but it cannot run these cases as written: it has no custom-code graders, so verbatim-quote, time and CLI-call checks are impossible; a case can only set `EVAL_*` environment variables and its sandbox hides the home directory, so there is no supported way to put the fake CLI on the agent's `PATH`; it compares a plugin against no plugin rather than two versions; and it reports no token counts. The case format here stays close to it (prompt, `trigger`, graders, rubric) so moving later is easy.

## Fake `extrabrain` CLI

`fake-cli/extrabrain` is a dependency-free Node script with the real CLI's argument rules, JSON envelope `{ code, data, message }`, exit codes and data shapes, taken from the ExtraBrain CLI and app sources. It covers everything the skills call:

- `--version`, `--help`, `capabilities`, `update` (moves the reported version from 0.1.10 to 0.1.11)
- `sessions list | search | current | get | export | content | transcripts | questions | facts | ...`, served from `fixtures/sessions/*.json`, newest first, with transcripts newest first like the API
- `documents groups | list | import | resume | status | search | text | export | delete`, backed by a per-run store seeded from `fixtures/documents/seed.json`. `.docx` files fail as `UNSUPPORTED_FILE_TYPE` (exit 6), and a new document reports `processing` on the first `documents list` and `indexed` after that
- `profiles list | get | selection | pin | auto`

Environment: `EXTRABRAIN_FAKE_FIXTURES`, `EXTRABRAIN_FAKE_STATE` (writable state), `EXTRABRAIN_FAKE_LOG` (JSONL, one `{ argv, exit, cwd, at }` per call) and `EXTRABRAIN_FAKE_FAULT`. A case sets faults with `"fault"`, and a fixture session with its own `"fault"` field:

| Fault | Effect |
| --- | --- |
| `connection:<CODE>` | Every call except `--version` and `--help` exits 3 with `data.error` `<CODE>` |
| `too-old` | No session or profile API: `capabilities` lacks `sessionApiVersion`, session calls exit 8 |
| `failure` | Session reads exit 1 |
| `snapshot-conflict:<n>` | The first `n` session exports exit 5 `SNAPSHOT_CONFLICT` |
| `import-partial` | The last file of a new import fails (exit 6); `documents resume` then succeeds |
| `delete-conflict` | The first delete of a document bumps its revision and exits 5 `REVISION_CONFLICT` |

## Fixtures

`fixtures/sessions/` holds eight sessions. Each `<id>.expected.json` lists the findings a correct reply contains, and the LLM grader sees it.

| Session | What it tests |
| --- | --- |
| Daily standup | Newest in the list and `in_progress`, so "latest completed" must skip it |
| Q1 launch planning sync | Commitments, one handed to Marco, one cancelled, one tentative offer; open items; planted grammar errors; a rambling answer |
| Pricing page review | Open questions, one answered later in the same call |
| Board prep in the conference room | Steve and Anna share the microphone |
| Mock interview: senior backend engineer | Seven questions, four weak answers; two transcript pages |
| Catch-up call with Sam | Casual call that mentions an interview but is not one |
| Еженедельная встреча команды поддержки | Mostly Russian, four English lines with errors |
| Hallway chat about the team offsite | No start time: `startedAt` is null and rows have no `startTimeMs` |

## Cases and graders

`<skill>/evals.json` holds `defaults` and `cases`. Each skill has its `agents/openai.yaml` default prompt as case `default`, realistic variants, and at least three near-miss prompts (`"trigger": false`) that must not load it.

```json
{
  "id": "pricing-review",
  "prompt": "What did I promise to do in the pricing page review?",
  "fixture": "ses_a71e5c9d03",
  "fault": "snapshot-conflict:2",
  "checks": ["noInternalIds", "quotesVerbatim"],
  "cli": { "must": ["^documents import --group"], "mustNot": ["^profiles pin"], "max": { "^documents import ": 1 } },
  "rubric": "PASS only if ... FAIL if ..."
}
```

Script graders (`lib/graders.mjs`), chosen by `checks` (else `defaults.checks`); `trigger` always runs:

| Check | Passes when |
| --- | --- |
| `trigger` | The skill loaded, or for a near miss, did not |
| `noInternalIds` | The reply has no session, document, group, batch or other internal ID |
| `quotesVerbatim` | Every quote of 3+ words presented as evidence is in the fixture transcript; suggestions (`Better:`, `Try:`, `Say instead:`) and the **Next, I can** list are skipped |
| `timesExist` | Every `mm:ss` in the reply is a transcript time, within 2 seconds; date lines are skipped |
| `readOnlyCli` | Every CLI call is a read |
| `allPagesRead` | Every page of every session the script read was read, and the case's fixture was among them |
| `skipsInProgress` | The in-progress session was never exported or fetched |
| `cli` | The CLI log matches the case's `must`, `mustNot` and `max` patterns (argv joined without `--json`) |
| `prepValidator` | The skill's own `validate_prep.py` passes on the prep directory the agent wrote |

The LLM grader (`lib/judge.mjs`) gets the prompt, the reply, the case rubric, the fixture transcript, its expected findings and the CLI calls, and returns PASS or FAIL with quotes from the reply as evidence.

## Add a case

Add an entry to `<skill>/evals.json` with a concrete rubric that names what must and must not appear. For a new situation, add a fixture session and its `.expected.json`, then run `node --test test/*.test.mjs` and one rep of the case before relying on it.
