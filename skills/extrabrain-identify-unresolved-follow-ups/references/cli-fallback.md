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
2. `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions search <words>` or `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions list --limit 10`. Use `title` (a current app; otherwise `summaryTitle`), `startedAt` (Unix seconds), `endedAt` and `status` to choose and describe a session. A current app also returns `lastActivityAt`, lists sessions by it, and returns `transcriptCount`; `0` means typed chat only. In search results, `snippetSource` says where the match was found.
3. `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions get <session-id>`. `data.counts.transcripts` is the number of lines.
4. `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions transcripts --limit 200 <session-id>`. While `data.nextCursor` is not null, run the same command with `--cursor <nextCursor>` added. If `error.type` (older CLIs: `data.error`) is `SNAPSHOT_CONFLICT`, start again from step 3.
   Rows come **newest first**. Sort them by `createdAt` (Unix seconds) before you read them. `startTimeMs` is usually null; use it only to order rows that have the same `createdAt`.
   Listening can stop and start again inside one session, sometimes days later. Treat a gap of more than 5 minutes between two rows as the start of a new listening stretch.
   If there are no rows at all, the session has typed chat only and no transcript. If `data.capabilities.sessionMessages` was true in step 1, `sessions messages <session-id>` lists what the user typed. There is nothing to review: tell the user this session has no recording and offer to pick another one.
   Rows with `audioSource: "microphone"` are the user. All other rows are other people: use `speaker` if it is set, and otherwise call them "Other".
   If `content` is an object with a `contentId`, read it with `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions content --snapshot <snapshot> --offset 0 --max-chars 100000 <session-id> <contentId>`. Repeat with the returned `nextOffset` until it is null.
5. `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions questions <session-id>` and `EXTRABRAIN_CALLER=skill:extrabrain-identify-unresolved-follow-ups extrabrain --json sessions facts <session-id>` hold the questions and facts the app detected. Treat them as hints. The transcript is the evidence.

Show times as `mm:ss` from the start of each listening stretch, which is the `createdAt` of its first row. When a new stretch starts, say when listening resumed.

On exit `3`, and on exit `2` with `INVALID_ENVIRONMENT`, follow **Recover a local connection** in SKILL.md for `error.type` (older CLIs: `data.error`).

On exit `9`, the session ID was not found: list sessions again (step 2) and use a current ID. Older CLIs report this as exit `8`
with type `NOT_FOUND` or a "not found" message; treat that the same way. Never ask the user to update the app for a missing session.
Any other exit `8` means the app is too old for session history: ask the user to update the ExtraBrain app.
