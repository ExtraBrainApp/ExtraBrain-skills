# Reference Documents Through the CLI

## Capabilities

Read `EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json capabilities` before document work and confirm the capability each
command needs in `data.capabilities`. CLI access must be on in Settings > Agent Skills.
ExtraBrain needs no pairing or token, but your host may need permission to connect to it.

| Commands | Required capability |
| --- | --- |
| `documents import`, `resume`, `status` | `documentImport` |
| `documents list` | `documentMetadata` |
| `documents groups` | `documentGroups` |
| `documents search` | `indexedSearch` |
| `documents text` | `extractedText` |
| `documents export` | `originalExport` |
| `documents delete` | `revisionSafeDelete` (CLI 0.1.14 and newer: also `documentMetadata`) |
| `documents groups delete` | `documentGroupDelete` and `documentGroups` (dry run: also `documentMetadata`); CLI 0.1.16 and newer |

## List documents

`EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents list` returns one page of `data.documents`. While `data.nextCursor`
is a non-empty string, run `EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents list --cursor <nextCursor>` and add that
page. A missing or null `nextCursor` is the last page. Stop after 40 pages, when `nextCursor`
repeats, or when a `--cursor` call fails with `UNKNOWN_FLAG`: then use the pages you have and
tell the user that the list may be incomplete and that updating the CLI (`extrabrain update`)
fixes it. Every `documents list` below means this loop: read every page before you conclude that
a document is absent or a group is complete.

## Import and verify

```sh
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents list
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents import -- "/absolute/path/to/report.pdf" "/absolute/path/to/notes.md"
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents status <batch-id>
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents status --item <item-id>
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents list
```

Use IDs returned by the import. Inspect every file result and each document's `extractionStatus`.
An accepted transfer alone does not make a document ready for search. It is ready only when its
status is `indexed`. `pending` and `processing` are still running, and `failed` or `cancelled`
means it is not usable; read `extractionError` to see why.

The current CLI accepts UTF-8 `.txt`, `.md`, and `.pdf` files, up to 10 MiB per file and
20 files per batch. It rejects symlinks and non-regular files. Quote paths and use `--` to
separate them from options. On Windows, pass native paths such as `C:\Users\me\notes.md` or
`C:/Users/me/notes.md`; in Git Bash, convert a POSIX path such as `/tmp/...` or `/c/...` with
`cygpath -m` first. Use `--recursive` only when the user intends to include nested directories. Directory import is additive: missing files
never delete existing documents.

For an interrupted or partial import, inspect the reported results and use its returned
resume ID to retry the same unchanged files:

```sh
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents resume <resume-id>
```

A changed source file requires a fresh import. Do not substitute a batch ID or item ID for
the local resume ID.

## Search and read

```sh
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents search --limit 10 "release risks"
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents text --generation <index-generation> --offset 0 --max-chars 5000 <document-id>
```

Search `--limit` accepts 1 to 20. Take `indexGeneration` from current document metadata. Text
reads are tied to that generation; if it changes, refresh metadata before reading again. Read the
text from `data.text`, never from `message`. `--max-chars` accepts up to 50000. When you need more
of the document and `data.nextOffset` is not null, run the same command with `--offset` set to
`nextOffset`. Extracted text supports search and analysis; use export for original bytes.

## Export an original

To write the exact original bytes to a new file:

```sh
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents export --output "/absolute/path/to/new-copy.pdf" <document-id>
```

Export requires available managed source bytes and a new output path. The CLI refuses to
overwrite an existing file. Report unavailable originals instead of reconstructing them from
extracted text.

## Delete one document

Delete only when the user explicitly requests it. List documents to identify the target and
read its current `revision`. Only when `extrabrain --version` shows 0.1.14 or newer (see
SKILL.md), preview the delete first; it changes nothing:

```sh
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents delete --dry-run --revision <revision> <document-id>
```

If `data.wouldDelete.displayName` is not the document the user asked for, show it to the user
and ask before deleting. Never pass `--dry-run` to an older CLI: 0.1.11 to 0.1.13 reject it with
exit 2 `UNKNOWN_FLAG`, and older CLIs ignore it and really delete. Then:

```sh
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents delete --revision <revision> <document-id>
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents list
```

Name the deleted document by `data.displayName` from the delete result. Older CLIs do not return
it; use the name from the list instead of reading the document again.

On a conflict, refresh metadata and ask the user to confirm deletion of the changed document.
Do not retry automatically with a newer revision.

## Delete a group and its documents

Deleting a group deletes the group and every document in it, as Delete group in the app does.
There is no option to keep or move the documents, and it cannot be undone. Delete a group only
when the user explicitly asks to delete the group or all of its documents; to remove some
documents, delete them one at a time instead. It needs `extrabrain --version` 0.1.16 or newer
and `documentGroupDelete` in `data.capabilities`. On an older CLI or app, do not work around it
by deleting the documents one by one; tell the user to update (exit `8` means the app is too old).

Find the group ID with `documents groups`, then preview the delete; it changes nothing:

```sh
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents groups
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents groups delete --dry-run --force-latest <group-id>
```

Show the user `data.wouldDelete.displayName`, `memberCount`, and the names in
`data.wouldDelete.documents`, and ask them to confirm. Only after they confirm, delete at the
revision you showed them:

```sh
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents groups delete --revision <wouldDelete.revision> <group-id>
EXTRABRAIN_CALLER=skill:use-extrabrain extrabrain --json documents groups
```

Never use `--force-latest` without `--dry-run`: it deletes whatever the group holds at that moment.
On `GROUP_REVISION_CONFLICT` (exit `5`) the group was renamed or its documents changed: run the
dry run again and confirm the new list with the user; never retry automatically.
`GROUP_DELETED` (exit `9`) means it is already gone. If a delete times out, run the same command
with the same `--revision` once: it returns the first result with `data.replayed: true`.
A `data.cleanupState` of `pending` or `failed` still means the documents are deleted.

## Handle failures

| Exit code | Response |
| --- | --- |
| `0` | Successful command; inspect its data and verify mutations. |
| `1` | Read `error.message` and `error.hint` (older CLIs: the message) and resolve the cause before retrying. `UNEXPECTED_ERROR` is a CLI failure; report it with the command you ran. |
| `2` | Usage error, reported even while the app is closed. Read `error.type` and `error.hint`, check `extrabrain help documents`, and correct the arguments. Do not add flags the help does not list. For `INVALID_ENVIRONMENT` (a blocked `EXTRABRAIN_PORT`), follow SKILL.md connection recovery instead. |
| `3` | Connection unavailable. Follow SKILL.md connection recovery; distinguish host permission denial from app/CLI-access/port problems. |
| `4` | The app or CLI predates URL-only access. Have the user update both. |
| `5` | Refresh metadata/status and resolve the reported conflict before retrying. For `REVISION_CONFLICT` on delete, list documents again and confirm the changed document with the user; never retry automatically. For `GROUP_REVISION_CONFLICT`, run the group dry run again and confirm with the user. For `IDEMPOTENCY_CONFLICT`, run the command without `--request-id`. For `GENERATION_CONFLICT`, use the current `indexGeneration` (`error.details.currentGeneration`). |
| `6` | Inspect every file result; resume only the same import intent. |
| `7` | The CLI could not use protected storage: the macOS Keychain, or on Windows the DPAPI-protected credential file under `%LOCALAPPDATA%\ExtraBrain`. Have the user restore access to it. |
| `8` | The app's API version or a required capability is unsupported (`UNSUPPORTED_API_VERSION`, `UNSUPPORTED_CAPABILITY`). Have the user update the app. Older CLIs also used exit `8` for missing items: if the type is `NOT_FOUND`, `GROUP_NOT_FOUND`, `TEXT_UNAVAILABLE` or `ORIGINAL_UNAVAILABLE`, or the message says not found, handle it as exit `9`. |
| `9` | Not found or unavailable. Follow `error.hint`, then by type: `NOT_FOUND` from `documents status`: use the batch or item ID from the import result (`documents list` has no batch IDs); other `NOT_FOUND` or `GROUP_NOT_FOUND`: list documents or groups again for current IDs; `GROUP_DELETED`: the group and its documents are already deleted; `TEXT_UNAVAILABLE`: the ID is fine but the text is not extracted, so check its `extractionStatus` in `documents list`; `ORIGINAL_UNAVAILABLE`: ExtraBrain no longer has the original file, so offer its extracted text with `documents text`; `RESUME_NOT_FOUND`: the resume ID is unknown, so check the documents list before importing the missing files again. Do not ask the user to update the app. |

The CLI connects to `127.0.0.1:37373` by default. Set `EXTRABRAIN_PORT` only when the app is
configured to use another local port. The CLI does not start the app. While CLI access is off, the app
cannot serve CLI document commands; use the app's native import UI when appropriate.
