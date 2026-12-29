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
# Exits 0 when every search ran, 3 when ExtraBrain did not answer, 1 on another error, 2 on wrong usage
# (nothing is searched then).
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

# Prints the phrase as the CLI writes it: JSON, with every non-ASCII character as \uXXXX.
json_text() {
  printf '%s' "$1" | iconv -f UTF-8 -t UTF-16BE | od -An -v -tx1 | awk '
    BEGIN { for (i = 32; i < 127; i++) ascii["00" sprintf("%02x", i)] = sprintf("%c", i) }
    { for (i = 1; i <= NF; i++) { unit = unit $i; if (length(unit) == 4) { add(unit); unit = "" } } }
    function add(u) {
      if (u == "0022" || u == "005c") text = text "\\"
      text = text ((u in ascii) ? ascii[u] : "\\u" u)
    }
    END { print text }'
}

# Check every line before the first search. Git Bash can pass lines that end with a carriage return.
questions=$(tr -d '\r')
count=0
while IFS='|' read -r words phrase; do
  [ -n "$words$phrase" ] || continue
  if [ -z "$words" ] || [ -z "$phrase" ]; then
    echo "Not <key words>|<phrase>: $words|$phrase" >&2
    exit 2
  fi
  if ! printf '%s' "$phrase" | iconv -f UTF-8 -t UTF-16BE >/dev/null 2>&1; then
    echo "Cannot read the phrase as UTF-8 (this needs iconv): $phrase" >&2
    exit 2
  fi
  count=$((count + 1))
done <<EOF
$questions
EOF
if [ "$count" -eq 0 ]; then
  echo 'No questions on standard input.' >&2
  exit 2
fi

while IFS='|' read -r words phrase; do
  [ -n "$words" ] || continue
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
  # The output is one line of JSON. Put each result on its own line, keep the first 3 of this session, and
  # look only at their passages: a name or description also comes back, but it is not the answer. Quotes
  # inside a value are escaped, so "content":" starts only the real field. Older CLIs print non-ASCII as it is.
  elif printf '%s\n' "$out" | awk '{ gsub(/[{]"documentId":/, "\n&"); print }' |
    grep -F -- "$ids" | head -n 3 |
    awk 'match($0, /"content":"([^"\\]|\\.)*"/) { print substr($0, RSTART + 11, RLENGTH - 12) }' |
    grep -qF -e "$phrase" -e "$(json_text "$phrase")"; then
    pass=$((pass + 1))
    echo "PASS $words"
  else
    miss=$((miss + 1))
    echo "MISS $words"
  fi
done <<EOF
$questions
EOF

echo "Total: $pass PASS, $miss MISS, $offline NO_CONNECTION, $failed ERROR"
[ "$offline" -eq 0 ] || exit 3
[ "$failed" -eq 0 ] || exit 1
