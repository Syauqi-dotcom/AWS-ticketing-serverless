#!/usr/bin/env bash
# End-to-end check of every endpoint and error code from the brief.
#   ./scripts/smoke-test.sh [http://host:3000]   (defaults to .deploy/url, then localhost)
set -uo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
URL="${1:-$(cat "$ROOT_DIR/.deploy/url" 2>/dev/null || echo http://localhost:3000)}"
PASS=0; FAILED=0

# check <expected-status> <description> <curl args...>; leaves response body in $BODY
check() {
  local want="$1" desc="$2"; shift 2
  local out code
  out="$(curl -s -m 10 -w $'\n%{http_code}' "$@")"
  code="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
  if [[ "$code" == "$want" ]]; then
    printf '  \033[32mPASS\033[0m %-3s %s\n' "$code" "$desc"; PASS=$((PASS+1))
  else
    printf '  \033[31mFAIL\033[0m got %s, want %s: %s\n       %s\n' "$code" "$want" "$desc" "$BODY"; FAILED=$((FAILED+1))
  fi
}
JSON=(-H "Content-Type: application/json")

echo "Testing ${URL}"
check 200 "GET /health" "$URL/health"
check 201 "POST /tickets (create)" -X POST "${JSON[@]}" "$URL/tickets" \
  -d '{"title":"Wifi lab down","description":"Room 3, since 08:00","priority":"high"}'
ID="$(grep -o '"ticketId":"[^"]*"' <<<"$BODY" | cut -d'"' -f4)"
[[ -n "$ID" ]] || { echo "  could not read ticketId; stopping"; exit 1; }
echo "       ticketId=$ID"
check 200 "GET /tickets/{id}" "$URL/tickets/$ID"
check 200 "GET /tickets (list)" "$URL/tickets"
grep -q "$ID" <<<"$BODY" || { echo "  new ticket missing from list"; FAILED=$((FAILED+1)); }
check 200 "PUT /tickets/{id} status=in_progress" -X PUT "${JSON[@]}" "$URL/tickets/$ID" -d '{"status":"in_progress"}'
grep -q '"status":"in_progress"' <<<"$BODY" || { echo "  status not updated"; FAILED=$((FAILED+1)); }
check 200 "PUT /tickets/{id} status=closed" -X PUT "${JSON[@]}" "$URL/tickets/$ID" -d '{"status":"closed"}'
check 204 "DELETE /tickets/{id}" -X DELETE "$URL/tickets/$ID"
check 404 "GET deleted ticket" "$URL/tickets/$ID"
check 400 "POST without title" -X POST "${JSON[@]}" "$URL/tickets" -d '{}'
check 400 "POST invalid priority" -X POST "${JSON[@]}" "$URL/tickets" -d '{"title":"x","priority":"urgent"}'
check 400 "POST malformed JSON" -X POST "${JSON[@]}" "$URL/tickets" -d '{"title":'
check 404 "GET unknown id" "$URL/tickets/does-not-exist"
check 400 "GET /tickets invalid status filter" "$URL/tickets?status=done"
check 200 "GET / (web UI)" "$URL/"

echo "Result: ${PASS} passed, ${FAILED} failed"
[[ "$FAILED" -eq 0 ]]
