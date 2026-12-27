# Reading a session without Node.js

Use this only when `node` is not available. Run every command with `--json`. The reply is
`{ "code": number, "data": object | null, "message": string }`, and any non-zero code is a failure.
On a failure, newer CLIs add `"error": { "type", "message", "hint", "retryable", "details" }`. Branch on
`error.type` and the exit code, not on the message text. Older CLIs have no `error` object; use `data.error` as the type.
Newer CLIs escape non-ASCII characters as `\uXXXX` in `--json` output; decode them before you quote text to the user.

Run every `extrabrain` command as `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain ...`, as the examples
show, so ExtraBrain can tell which skill ran it. That prefix is bash syntax: in PowerShell, do not copy it,
and instead start each command line with `$env:EXTRABRAIN_CALLER='skill:extrabrain-identify-unresolved-follow-ups';`, as in
`$env:EXTRABRAIN_CALLER='skill:extrabrain-identify-unresolved-follow-ups'; extrabrain --json capabilities`.

1. `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json capabilities`. You need `data.sessionApiVersion` to be `"v1"` and `data.capabilities.sessionData` to be true.
2. `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions search <words>` or `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions list --limit 10`. Use `title` (older apps: `summaryTitle`), `startedAt` (Unix seconds), `endedAt` and `status` to choose and describe a session. `status` and `endedAt` describe listening: `in_progress` means ExtraBrain is listening now, and `endedAt` is when listening last stopped, so in a newer app a continued session can span days.
   Sessions come most recent first. Newer apps order them by `lastActivityAt`, and typing in an old session moves it to the top without new spoken lines; older apps order by `startedAt`. For "latest", take the `completed` session with a transcript whose `endedAt` (when listening last stopped) is latest. Older apps send no `transcriptCount`, so check `counts.transcripts` from `sessions get` (step 3) and pass over a session with 0. If no listed session fits, page with `--cursor <nextCursor>` (or ask for up to `--limit 200`) before you say nothing matched. With `--since <seconds>` and `--until <seconds>`, newer apps match `since` on last activity and `until` on start, so a range finds every session active in it; older apps match both on start.
   `pinnedAt` is set when the user pinned the session in the app. `transcriptCount: 0` means no spoken lines yet: the session just started listening, or holds only typed chat. There is nothing to review: say so and offer another session. Typed chat (`sessions messages`, CLI 0.1.17 and newer) is not part of the transcript.
   For the session open in the app now, run `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions current`. Newer apps return it as `selectedSessionId`. `activeSessionId` is only the session receiving audio and is null when nothing is listening. Older apps report only that; CLI 0.1.17 and newer then copy it into `selectedSessionId` and add `selectionReported: false`.
3. `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions get <session-id>`. `data.counts.transcripts` is the number of lines.
4. `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions transcripts --limit 200 <session-id>`. While `data.nextCursor` is not null, run the same command with `--cursor <nextCursor>` added. If `error.type` (older CLIs: `data.error`) is `SNAPSHOT_CONFLICT`, start again from step 3.
   Rows come **newest first**. Sort them by `startTimeMs` before you read them. When `startTimeMs` is null, use `createdAt - startedAt` instead.
   A continued session restarts `startTimeMs` at zero each time listening starts. If `createdAt - startTimeMs / 1000` jumps by minutes between rows, the later rows are a new part: read the parts in that order, and give times in a later part from its own start, with its date. If it is already minutes after `startedAt` for the first rows, listening started later than the session (it was typed in first): date those lines from then.
   Rows with `audioSource: "microphone"` are the user. All other rows are other people: use `speaker` if it is set, and otherwise call them "Other".
   If `content` is an object with a `contentId`, read it with `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions content --snapshot <snapshot> --offset 0 --max-chars 100000 <session-id> <contentId>`. Repeat with the returned `nextOffset` until it is null.
5. `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions questions <session-id>` and `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions facts <session-id>` hold the questions and facts the app detected. Treat them as hints. The transcript is the evidence.

Show times as `mm:ss` from the start of the session.

On exit `3`, and on exit `2` with `INVALID_ENVIRONMENT`, follow **Recover a local connection** in SKILL.md for `error.type` (older CLIs: `data.error`).

On exit `9`, the session ID was not found: list sessions again (step 2) and use a current ID. Older CLIs report this as exit `8`
with type `NOT_FOUND` or a "not found" message; treat that the same way. Never ask the user to update the app for a missing session.
Any other exit `8` means the app is too old for session history: ask the user to update the ExtraBrain app.
