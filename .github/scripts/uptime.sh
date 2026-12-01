#!/usr/bin/env bash
# Uptime check for the Cuewell website, Supabase project and latest release.
#
# Run by .github/workflows/uptime.yml every hour. The pricing check queries the
# database, which also keeps the Supabase free-plan project from pausing.
# Uses only public endpoints and the public anon key; it needs no secrets.
# GITHUB_TOKEN, when set, only raises the GitHub API rate limit.
#
# Runs locally too (bash 3.2+, curl, jq):  .github/scripts/uptime.sh
set -euo pipefail

SITE_URL="https://cuewell.chaudharyankit.in"
CLOUD_CONFIG_URL="$SITE_URL/cloud-config.js"
SUPABASE_URL="https://cduxtfixdbhckroekjsl.supabase.co"
PACKS_URL="$SUPABASE_URL/rest/v1/packs?select=id&active=eq.true"
FUNCTION_URL="$SUPABASE_URL/functions/v1/account"
REPO="${GITHUB_REPOSITORY:-ankit1324/cuewell-releases}"

ATTEMPTS=3
RETRY_DELAY="${RETRY_DELAY:-10}"
CURL_OPTS=(--silent --show-error --connect-timeout 5 --max-time 10)

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
BODY="$WORK_DIR/body"
HEADERS="$WORK_DIR/headers"
ERRORS="$WORK_DIR/errors"

# State for the check that is running. Checks set FAIL_REASON and return 1.
FAIL_REASON=""
ELAPSED=0      # seconds spent in HTTP requests during the current attempt
HTTP_CODE=""
SUMMARY_ROWS=""

# --- helpers ----------------------------------------------------------------

# http [curl args...] URL
# Writes the body to $BODY and headers to $HEADERS, sets HTTP_CODE, and adds
# the request time to ELAPSED. Returns 1 (with FAIL_REASON) if curl fails.
http() {
  local out
  : >"$BODY"
  : >"$HEADERS"
  if ! out="$(curl "${CURL_OPTS[@]}" -o "$BODY" -D "$HEADERS" \
      -w '%{http_code} %{time_total}' "$@" 2>"$ERRORS")"; then
    FAIL_REASON="request failed: $(sed 's/^curl: //' "$ERRORS" | head -n 1)"
    return 1
  fi
  HTTP_CODE="${out%% *}"
  ELAPSED="$(awk -v a="$ELAPSED" -v b="${out##* }" 'BEGIN { print a + b }')"
}

# expect_status CODE... : fail unless HTTP_CODE is one of the given codes.
expect_status() {
  local code
  for code in "$@"; do
    [ "$HTTP_CODE" = "$code" ] && return 0
  done
  FAIL_REASON="HTTP $HTTP_CODE (expected $*)"
  return 1
}

ms() { awk -v s="$1" 'BEGIN { printf "%d", s * 1000 + 0.5 }'; }

# One line for a GitHub Actions annotation: no newlines, % escaped.
annotation_text() {
  printf '%s' "$1" | tr '\r\n' '  ' | sed 's/%/%25/g'
}

# --- checks -----------------------------------------------------------------

check_website() {
  http "$SITE_URL/" || return 1
  expect_status 200 || return 1
  if ! grep -q "Cuewell" "$BODY"; then
    FAIL_REASON="page does not contain \"Cuewell\""
    return 1
  fi
}

# Prints the anonKey value from cloud-config.js, or fails.
fetch_anon_key() {
  local key
  http "$CLOUD_CONFIG_URL" || return 1
  expect_status 200 || { FAIL_REASON="cloud-config.js: $FAIL_REASON"; return 1; }
  key="$(sed -n "s/.*anonKey:[[:space:]]*['\"]\([^'\"]*\)['\"].*/\1/p" "$BODY" | head -n 1)"
  if [ -z "$key" ]; then
    FAIL_REASON="could not parse anonKey from $CLOUD_CONFIG_URL"
    return 1
  fi
  ANON_KEY="$key"
}

check_pricing() {
  local count
  ANON_KEY=""
  fetch_anon_key || return 1
  http -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY" "$PACKS_URL" || return 1
  expect_status 200 || return 1
  if ! count="$(jq -e 'if type == "array" then length else error("not an array") end' "$BODY" 2>/dev/null)"; then
    FAIL_REASON="response is not a JSON array"
    return 1
  fi
  if [ "$count" -lt 1 ]; then
    FAIL_REASON="no active packs returned"
    return 1
  fi
}

check_edge_functions() {
  http -X OPTIONS \
    -H "Origin: $SITE_URL" \
    -H "Access-Control-Request-Method: GET" \
    "$FUNCTION_URL" || return 1
  expect_status 204 200 || return 1
  if ! grep -qi '^access-control-allow-origin:' "$HEADERS"; then
    FAIL_REASON="preflight response has no access-control-allow-origin header"
    return 1
  fi
}

check_release_download() {
  local auth=() url
  if [ -n "${GITHUB_TOKEN:-}" ]; then
    auth=(-H "Authorization: Bearer $GITHUB_TOKEN")
  fi
  # "${auth[@]+...}" keeps bash 3.2 happy with an empty array under set -u.
  http ${auth[@]+"${auth[@]}"} -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/$REPO/releases/latest" || return 1
  expect_status 200 || { FAIL_REASON="latest release API: $FAIL_REASON"; return 1; }
  url="$(jq -r '[.assets[] | select(.name | endswith("-mac-arm64.dmg"))][0].browser_download_url // empty' "$BODY")"
  if [ -z "$url" ]; then
    FAIL_REASON="latest release ($(jq -r '.tag_name' "$BODY")) has no -mac-arm64.dmg asset"
    return 1
  fi
  # HEAD request, following the redirect to the asset storage. No token here.
  http --head --location "$url" || return 1
  expect_status 200 || { FAIL_REASON="$url: $FAIL_REASON"; return 1; }
}

# --- runner -----------------------------------------------------------------

# run_check "Name" function : retries, logs, records a summary row.
run_check() {
  local name="$1" fn="$2" attempt=1 status latency
  while :; do
    FAIL_REASON=""
    ELAPSED=0
    if "$fn"; then
      status="pass"
      break
    fi
    echo "  $name: attempt $attempt/$ATTEMPTS failed: $FAIL_REASON"
    if [ "$attempt" -ge "$ATTEMPTS" ]; then
      status="fail"
      break
    fi
    attempt=$((attempt + 1))
    sleep "$RETRY_DELAY"
  done

  latency="$(ms "$ELAPSED")"
  if [ "$status" = "pass" ]; then
    echo "PASS  $name  ${latency} ms (attempt $attempt)"
    SUMMARY_ROWS="$SUMMARY_ROWS| $name | ✅ pass | ${latency} ms | |"$'\n'
    return 0
  fi
  echo "FAIL  $name  ${latency} ms: $FAIL_REASON"
  echo "::error title=Uptime: $name::$(annotation_text "$name failed after $ATTEMPTS attempts: $FAIL_REASON")"
  SUMMARY_ROWS="$SUMMARY_ROWS| $name | ❌ fail | ${latency} ms | $(printf '%s' "$FAIL_REASON" | tr '|\r\n' '/  ') |"$'\n'
  return 1
}

write_summary() {
  local failures="$1" verdict="All checks passed."
  [ "$failures" -gt 0 ] && verdict="$failures check(s) failed."
  [ -n "${GITHUB_STEP_SUMMARY:-}" ] || return 0
  {
    echo "## Uptime"
    echo
    echo "$verdict"
    echo
    echo "| Check | Result | Latency | Detail |"
    echo "|---|---|---|---|"
    printf '%s' "$SUMMARY_ROWS"
    echo
    echo "Latency is the request time of the last attempt."
  } >>"$GITHUB_STEP_SUMMARY"
}

main() {
  local failures=0
  run_check "Website" check_website || failures=$((failures + 1))
  run_check "Pricing (database)" check_pricing || failures=$((failures + 1))
  run_check "Edge Functions" check_edge_functions || failures=$((failures + 1))
  run_check "macOS arm64 download" check_release_download || failures=$((failures + 1))
  write_summary "$failures"
  if [ "$failures" -gt 0 ]; then
    echo "$failures check(s) failed."
    exit 1
  fi
  echo "All checks passed."
}

main "$@"
