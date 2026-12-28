#!/bin/sh
# Check that ExtraBrain's search finds the answers in the documents of one session.
#
# Usage: sh check-search.sh "<search name>" <document-id>... <<'QUESTIONS'
#        <key words of a question>|<phrase from its answer>
#        QUESTIONS
#
# Prints one line per question and a total:
#   PASS           the phrase is in the first 3 results from the given documents
#   MISS           the search ran, and it is not
#   NO_CONNECTION  ExtraBrain did not answer, so nothing was checked
#   ERROR          the search failed for another reason
# Exits 0 when every search ran, 3 when ExtraBrain did not answer, 1 on another error, 2 on wrong usage.
#
# The two preparation skills have identical copies of this file.

if [ "$#" -lt 2 ]; then
  echo 'Usage: sh check-search.sh "<search name>" <document-id>... < questions' >&2
  exit 2
fi
name=$1
shift

# The CLI cannot limit a search to chosen documents, so keep the results that have one of these IDs.
ids=
for id; do
  if [ -z "$id" ]; then
    echo 'A document ID is empty.' >&2
    exit 2
  fi
  ids="${ids}${ids:+
}\"documentId\":\"$id\""
done

skill=$(sed -n 's/^name: *//p' "$(dirname "$0")/../SKILL.md" | head -n 1 | tr -d '\r')
pass=0 miss=0 offline=0 failed=0

while IFS='|' read -r words phrase || [ -n "$words" ]; do
  [ -n "$words" ] || continue
  if [ -z "$phrase" ]; then
    echo "No phrase after | for: $words" >&2
    exit 2
  fi
  out=$(EXTRABRAIN_CALLER="skill:$skill" extrabrain --json documents search --limit 20 "$name $words" </dev/null)
  code=$?
  if [ "$code" -ne 0 ]; then
    # The error type, such as APP_NOT_RUNNING, is the first such word in every CLI version's output.
    reason=$(printf '%s\n' "$out" | grep -oE '[A-Z]+(_[A-Z]+)+' | head -n 1)
    if [ "$code" -eq 3 ]; then
      offline=$((offline + 1))
      echo "NO_CONNECTION $words (${reason:-exit 3})"
    else
      failed=$((failed + 1))
      echo "ERROR $words (exit $code${reason:+ $reason})"
    fi
  # The output is one line of JSON. Put each result on its own line; quotes inside a passage are escaped.
  elif printf '%s\n' "$out" | awk '{ gsub(/[{]"documentId":/, "\n&"); print }' |
    grep -F -- "$ids" | head -n 3 | grep -qF -- "$phrase"; then
    pass=$((pass + 1))
    echo "PASS $words"
  else
    miss=$((miss + 1))
    echo "MISS $words"
  fi
done

echo "Total: $pass PASS, $miss MISS, $offline NO_CONNECTION, $failed ERROR"
[ "$offline" -eq 0 ] || exit 3
[ "$failed" -eq 0 ] || exit 1
