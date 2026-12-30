#!/usr/bin/env bash
# =============================================================================
# Galley v3 — Tamper-Evident Audit Head External Anchoring Script
# =============================================================================
# Queries Galley's audit head endpoint (`GET /v1/audit/anchor`, falling back
# automatically to `GET /v1/audit/verify`), asserts hash-chain integrity,
# optionally wraps the record with an independent external HMAC-SHA256 seal,
# and appends the immutable anchor to one or more external WORM targets:
#
#   - s3      : AWS S3 / S3-compatible Object Lock WORM bucket
#   - syslog  : RFC 5424 structured event to local or remote SIEM collector
#   - git     : Append-only NDJSON ledger in a branch-protected Git repository
#   - webhook : HTTPS POST to an external SIEM HEC / compliance webhook
#   - file    : Append-only local NDJSON file (e.g. chattr +a volume)
#
# Exit codes:
#   0  Audit chain verified and anchored successfully
#   1  Configuration, network, authentication, or target delivery error
#   2  CRITICAL — Audit hash chain failed verification (tampering detected)
#
# Dependencies: bash 4+, curl, python3, and target CLI (`aws`, `logger`, `git`, `openssl`).
# =============================================================================

set -euo pipefail
umask 077

SCRIPT_NAME="$(basename "$0")"
DRY_RUN=0
CLI_TARGETS=""
CLI_ENDPOINT=""

usage() {
  cat <<EOF
Usage: ${SCRIPT_NAME} [OPTIONS]

Queries Galley's audit hash-chain head (/v1/audit/anchor or /v1/audit/verify)
and appends a tamper-evident anchor record to external immutable storage.

Options:
  -t, --target TARGETS     Comma-separated targets: s3,syslog,git,webhook,file
                           (overrides AUDIT_ANCHOR_TARGET)
  -e, --endpoint PATH      Audit endpoint path (default: /v1/audit/anchor with
                           automatic fallback to /v1/audit/verify on HTTP 404)
  -n, --dry-run            Fetch, verify, and print the anchor JSON without writing
  -h, --help               Show this help text

Authentication (provide ONE of):
  GALLEY_AUDIT_TOKEN       Bearer token for /v1/audit/anchor
  GALLEY_SESSION_COOKIE    Existing galley_session cookie value
  GALLEY_AUDIT_EMAIL + GALLEY_AUDIT_PASSWORD
                           Logs in ephemerally via /v1/auth/login and logs out on exit

Key environment variables:
  GALLEY_AUDIT_URL         Base HTTPS URL of Galley API (default: https://\${PUBLIC_DOMAIN})
  GALLEY_WEB_URL           Web origin for session login (default: GALLEY_AUDIT_URL)
  AUDIT_ANCHOR_TARGET      Comma-separated delivery targets (default: file in dry-run)
  AUDIT_ANCHOR_SIGNING_KEY Optional hex/secret key held OFF the DB host to add an
                           independent HMAC-SHA256 seal (openssl rand -hex 32)
  AUDIT_ALERT_WEBHOOK_URL  Optional webhook notified immediately if chain is invalid

Target variables:
  s3      : AUDIT_ANCHOR_S3_BUCKET (required), AUDIT_ANCHOR_S3_PREFIX (default: galley-audit-heads),
            AUDIT_ANCHOR_S3_LOCK_MODE (default: COMPLIANCE; set NONE to skip Object Lock),
            AUDIT_ANCHOR_S3_RETENTION_DAYS (default: 365), AUDIT_ANCHOR_S3_ENDPOINT (optional)
  syslog  : AUDIT_ANCHOR_SYSLOG_TAG (default: galley-audit-anchor),
            AUDIT_ANCHOR_SYSLOG_PRIORITY (default: authpriv.notice),
            AUDIT_ANCHOR_SYSLOG_SERVER (optional remote host),
            AUDIT_ANCHOR_SYSLOG_PORT (default: 514),
            AUDIT_ANCHOR_SYSLOG_PROTO (tcp|udp, default: tcp)
  git     : AUDIT_ANCHOR_GIT_DIR (required), AUDIT_ANCHOR_GIT_FILE (default: audit-heads.ndjson),
            AUDIT_ANCHOR_GIT_SIGN (0|1, default: 0), AUDIT_ANCHOR_GIT_PUSH (0|1, default: 0)
  webhook : AUDIT_ANCHOR_WEBHOOK_URL (required), AUDIT_ANCHOR_WEBHOOK_AUTH_HEADER (optional)
  file    : AUDIT_ANCHOR_FILE (required)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -t|--target)
      CLI_TARGETS="${2:?missing value for $1}"
      shift 2
      ;;
    -e|--endpoint)
      CLI_ENDPOINT="${2:?missing value for $1}"
      shift 2
      ;;
    -n|--dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[error] Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

for bin in curl python3; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "[error] Required binary not found: ${bin}" >&2
    exit 1
  fi
done

BASE_URL="${GALLEY_AUDIT_URL:-${API_URL:-}}"
if [[ -z "$BASE_URL" && -n "${PUBLIC_DOMAIN:-}" ]]; then
  BASE_URL="https://${PUBLIC_DOMAIN}"
fi
BASE_URL="${BASE_URL%/}"
if [[ -z "$BASE_URL" ]]; then
  echo "[error] Set GALLEY_AUDIT_URL (or PUBLIC_DOMAIN) to your Galley HTTPS base URL." >&2
  exit 1
fi

WEB_ORIGIN="${GALLEY_WEB_URL:-${WEB_URL:-$BASE_URL}}"
WEB_ORIGIN="${WEB_ORIGIN%/}"
TARGETS="${CLI_TARGETS:-${AUDIT_ANCHOR_TARGET:-}}"
PRIMARY_ENDPOINT="${CLI_ENDPOINT:-${GALLEY_AUDIT_ENDPOINT:-/v1/audit/anchor}}"

if [[ "$DRY_RUN" -eq 0 && -z "$TARGETS" ]]; then
  echo "[error] Set AUDIT_ANCHOR_TARGET (or pass --target s3|syslog|git|webhook|file) or use --dry-run." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/galley-audit-anchor.XXXXXX")"
COOKIE_JAR="${TMP_DIR}/cookies.txt"
CURL_AUTH_CFG="${TMP_DIR}/curl-auth.cfg"
RESP_FILE="${TMP_DIR}/response.json"
ANCHOR_FILE="${TMP_DIR}/anchor.json"
LOGGED_IN=0

cleanup() {
  if [[ "$LOGGED_IN" -eq 1 && -f "$COOKIE_JAR" ]]; then
    curl -sS --max-time 10 \
      -X POST \
      -H "Origin: ${WEB_ORIGIN}" \
      -b "$COOKIE_JAR" \
      "${BASE_URL}/v1/auth/logout" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

# -----------------------------------------------------------------------------
# 1. Authenticate without exposing secrets on the process command line
# -----------------------------------------------------------------------------
prepare_auth() {
  : > "$CURL_AUTH_CFG"
  if [[ -n "${GALLEY_AUDIT_TOKEN:-}" ]]; then
    printf 'header = "Authorization: Bearer %s"\n' "${GALLEY_AUDIT_TOKEN}" > "$CURL_AUTH_CFG"
    return 0
  fi

  if [[ -n "${GALLEY_SESSION_COOKIE:-}" ]]; then
    printf 'header = "Cookie: galley_session=%s"\n' "${GALLEY_SESSION_COOKIE}" > "$CURL_AUTH_CFG"
    return 0
  fi

  if [[ -n "${GALLEY_AUDIT_EMAIL:-}" && -n "${GALLEY_AUDIT_PASSWORD:-}" ]]; then
    local login_payload login_status
    login_payload="$(python3 -c 'import json, os; print(json.dumps({"email": os.environ["GALLEY_AUDIT_EMAIL"], "password": os.environ["GALLEY_AUDIT_PASSWORD"]}))')"
    login_status="$(
      printf '%s' "$login_payload" | curl -sS --max-time 20 \
        -o "${TMP_DIR}/login-resp.json" \
        -w '%{http_code}' \
        -X POST \
        -H "Content-Type: application/json" \
        -H "Origin: ${WEB_ORIGIN}" \
        -c "$COOKIE_JAR" \
        --data-binary @- \
        "${BASE_URL}/v1/auth/login"
    )"
    if [[ "$login_status" != "200" ]]; then
      echo "[error] Session login failed with HTTP ${login_status}." >&2
      exit 1
    fi
    LOGGED_IN=1
    printf 'cookie = "%s"\n' "$COOKIE_JAR" > "$CURL_AUTH_CFG"
    return 0
  fi

  echo "[error] Configure authentication: GALLEY_AUDIT_TOKEN, GALLEY_SESSION_COOKIE, or GALLEY_AUDIT_EMAIL + GALLEY_AUDIT_PASSWORD." >&2
  exit 1
}

fetch_endpoint() {
  local path="$1"
  curl -sS --max-time 30 \
    -o "$RESP_FILE" \
    -w '%{http_code}' \
    -H "Accept: application/json" \
    -K "$CURL_AUTH_CFG" \
    "${BASE_URL}${path}"
}

prepare_auth

# -----------------------------------------------------------------------------
# 2. Query /v1/audit/anchor with automatic fallback to /v1/audit/verify
# -----------------------------------------------------------------------------
USED_ENDPOINT="$PRIMARY_ENDPOINT"
HTTP_STATUS="$(fetch_endpoint "$USED_ENDPOINT")"

if [[ "$HTTP_STATUS" == "404" && "$USED_ENDPOINT" == "/v1/audit/anchor" && -z "$CLI_ENDPOINT" ]]; then
  USED_ENDPOINT="/v1/audit/verify"
  HTTP_STATUS="$(fetch_endpoint "$USED_ENDPOINT")"
fi

if [[ "$HTTP_STATUS" != "200" ]]; then
  echo "[error] Audit request to ${BASE_URL}${USED_ENDPOINT} failed with HTTP ${HTTP_STATUS}." >&2
  head -c 500 "$RESP_FILE" >&2 || true
  echo "" >&2
  exit 1
fi

# -----------------------------------------------------------------------------
# 3. Validate chain integrity and construct canonical tamper-evident anchor JSON
# -----------------------------------------------------------------------------
ANCHORED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export ANCHORED_AT BASE_URL USED_ENDPOINT RESP_FILE ANCHOR_FILE

PARSED_SUMMARY="$(
python3 - <<'PY'
import hashlib, hmac, json, os, sys

with open(os.environ["RESP_FILE"], "r", encoding="utf-8") as f:
    raw = json.load(f)

data = raw.get("data", raw) if isinstance(raw, dict) else {}
if not isinstance(data, dict):
    print("[error] Unexpected audit response shape.", file=sys.stderr)
    sys.exit(1)

valid = data.get("valid", data.get("chainValid", True))
head = data.get("head") or data.get("hash") or data.get("headHash")
entries = data.get("entries") if data.get("entries") is not None else data.get("seq", 0)
broken_at = data.get("brokenAt")
reason = data.get("reason")

if not isinstance(head, str) or len(head) < 32:
    print("[error] Audit response did not include a valid head hash.", file=sys.stderr)
    sys.exit(1)

if valid is not True:
    alert = {
        "severity": "CRITICAL",
        "event": "galley.audit.chain_invalid",
        "detected_at": os.environ["ANCHORED_AT"],
        "source_url": os.environ["BASE_URL"],
        "endpoint": os.environ["USED_ENDPOINT"],
        "entries": entries,
        "head": head,
        "broken_at": broken_at,
        "reason": reason,
    }
    with open(os.environ["ANCHOR_FILE"], "w", encoding="utf-8") as out:
        json.dump(alert, out, sort_keys=True, separators=(",", ":"))
    print(f"[CRITICAL] Audit hash chain verification FAILED (broken_at={broken_at}, reason={reason}, head={head})", file=sys.stderr)
    sys.exit(2)

record = {
    "schema": "galley.audit_anchor.v1",
    "anchored_at": os.environ["ANCHORED_AT"],
    "source_url": os.environ["BASE_URL"],
    "endpoint": os.environ["USED_ENDPOINT"],
    "valid": True,
    "entries": int(entries),
    "head": head,
}

for key in ("tenantId", "tenant_id", "seq", "anchoredAt", "anchored_at", "signature", "seal", "algorithm", "keyId", "key_id"):
    if key in data and data[key] is not None and key not in ("anchored_at",):
        record[f"server_{key}"] = data[key]

canonical_payload = json.dumps(record, sort_keys=True, separators=(",", ":")).encode("utf-8")
record["record_sha256"] = hashlib.sha256(canonical_payload).hexdigest()

signing_key = os.environ.get("AUDIT_ANCHOR_SIGNING_KEY", "").strip()
if signing_key:
    record["anchor_hmac_sha256"] = hmac.new(signing_key.encode("utf-8"), canonical_payload, hashlib.sha256).hexdigest()

with open(os.environ["ANCHOR_FILE"], "w", encoding="utf-8") as out:
    json.dump(record, out, sort_keys=True, separators=(",", ":"))
    out.write("\n")

print(f"{int(entries)} {head}")
PY
)" || {
  RC=$?
  if [[ "$RC" -eq 2 && -n "${AUDIT_ALERT_WEBHOOK_URL:-}" ]]; then
    curl -sS --max-time 15 -X POST \
      -H "Content-Type: application/json" \
      --data-binary "@${ANCHOR_FILE}" \
      "${AUDIT_ALERT_WEBHOOK_URL}" >/dev/null 2>&1 || true
  fi
  exit "$RC"
}

read -r AUDIT_ENTRIES AUDIT_HEAD <<< "$PARSED_SUMMARY"
HEAD_SHORT="${AUDIT_HEAD:0:12}"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[dry-run] Verified audit chain (entries=${AUDIT_ENTRIES}, head=${AUDIT_HEAD}):"
  cat "$ANCHOR_FILE"
  exit 0
fi

# -----------------------------------------------------------------------------
# 4. Delivery handlers for immutable external targets
# -----------------------------------------------------------------------------
deliver_s3() {
  command -v aws >/dev/null 2>&1 || { echo "[error] aws CLI is required for target 's3'." >&2; return 1; }
  local bucket="${AUDIT_ANCHOR_S3_BUCKET:?set AUDIT_ANCHOR_S3_BUCKET for s3 target}"
  local prefix="${AUDIT_ANCHOR_S3_PREFIX:-galley-audit-heads}"
  local lock_mode="${AUDIT_ANCHOR_S3_LOCK_MODE:-COMPLIANCE}"
  local retention_days="${AUDIT_ANCHOR_S3_RETENTION_DAYS:-365}"
  local date_path ts_slug key retain_until

  prefix="${prefix#/}"
  prefix="${prefix%/}"
  date_path="$(date -u +%Y/%m/%d)"
  ts_slug="$(date -u +%Y%m%dT%H%M%SZ)"
  key="${prefix}/${date_path}/${ts_slug}-seq${AUDIT_ENTRIES}-${HEAD_SHORT}.json"

  local -a args=(
    s3api put-object
    --bucket "$bucket"
    --key "$key"
    --body "$ANCHOR_FILE"
    --content-type "application/json"
    --checksum-algorithm SHA256
    --metadata "galley-audit-entries=${AUDIT_ENTRIES},galley-audit-head=${AUDIT_HEAD}"
  )

  if [[ -n "${AUDIT_ANCHOR_S3_ENDPOINT:-}" ]]; then
    args+=(--endpoint-url "${AUDIT_ANCHOR_S3_ENDPOINT}")
  fi

  if [[ "${lock_mode}" != "NONE" ]]; then
    retain_until="$(python3 -c "import datetime; print((datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=int('${retention_days}'))).strftime('%Y-%m-%dT%H:%M:%SZ'))")"
    args+=(--object-lock-mode "$lock_mode" --object-lock-retain-until-date "$retain_until")
  fi

  aws "${args[@]}" >/dev/null
  echo "[ok] Anchored to s3://${bucket}/${key} (lock=${lock_mode}, entries=${AUDIT_ENTRIES}, head=${HEAD_SHORT})"
}

deliver_syslog() {
  command -v logger >/dev/null 2>&1 || { echo "[error] logger binary is required for target 'syslog'." >&2; return 1; }
  local tag="${AUDIT_ANCHOR_SYSLOG_TAG:-galley-audit-anchor}"
  local priority="${AUDIT_ANCHOR_SYSLOG_PRIORITY:-authpriv.notice}"
  local payload
  payload="$(tr -d '\n' < "$ANCHOR_FILE")"

  local -a args=(-p "$priority" -t "$tag")
  if [[ -n "${AUDIT_ANCHOR_SYSLOG_SERVER:-}" ]]; then
    local port="${AUDIT_ANCHOR_SYSLOG_PORT:-514}"
    local proto="${AUDIT_ANCHOR_SYSLOG_PROTO:-tcp}"
    args+=(--rfc5424 -n "${AUDIT_ANCHOR_SYSLOG_SERVER}" -P "$port")
    if [[ "$proto" == "tcp" ]]; then
      args+=(-T)
    else
      args+=(-d)
    fi
  fi

  logger "${args[@]}" -- "$payload"
  echo "[ok] Anchored to syslog (tag=${tag}, entries=${AUDIT_ENTRIES}, head=${HEAD_SHORT})"
}

deliver_git() {
  command -v git >/dev/null 2>&1 || { echo "[error] git is required for target 'git'." >&2; return 1; }
  local repo="${AUDIT_ANCHOR_GIT_DIR:?set AUDIT_ANCHOR_GIT_DIR for git target}"
  local rel_file="${AUDIT_ANCHOR_GIT_FILE:-audit-heads.ndjson}"
  local sign="${AUDIT_ANCHOR_GIT_SIGN:-0}"
  local push="${AUDIT_ANCHOR_GIT_PUSH:-0}"

  if [[ ! -d "${repo}/.git" ]]; then
    echo "[error] AUDIT_ANCHOR_GIT_DIR is not a Git repository: ${repo}" >&2
    return 1
  fi

  cat "$ANCHOR_FILE" >> "${repo}/${rel_file}"
  git -C "$repo" add -- "$rel_file"

  local -a commit_args=(commit -m "audit: anchor head ${HEAD_SHORT} (entries=${AUDIT_ENTRIES}) at ${ANCHORED_AT}")
  if [[ "$sign" == "1" ]]; then
    commit_args+=(-S)
  fi
  git -C "$repo" "${commit_args[@]}" >/dev/null

  if [[ "$push" == "1" ]]; then
    git -C "$repo" push >/dev/null
  fi
  echo "[ok] Anchored to git repo ${repo}/${rel_file} (entries=${AUDIT_ENTRIES}, head=${HEAD_SHORT}, push=${push})"
}

deliver_webhook() {
  local url="${AUDIT_ANCHOR_WEBHOOK_URL:?set AUDIT_ANCHOR_WEBHOOK_URL for webhook target}"
  local wh_cfg="${TMP_DIR}/webhook-auth.cfg"
  : > "$wh_cfg"
  if [[ -n "${AUDIT_ANCHOR_WEBHOOK_AUTH_HEADER:-}" ]]; then
    printf 'header = "%s"\n' "${AUDIT_ANCHOR_WEBHOOK_AUTH_HEADER}" > "$wh_cfg"
  fi

  local status
  status="$(
    curl -sS --max-time 20 \
      -o "${TMP_DIR}/webhook-resp.txt" \
      -w '%{http_code}' \
      -X POST \
      -H "Content-Type: application/json" \
      -H "X-Galley-Audit-Head: ${AUDIT_HEAD}" \
      -H "X-Galley-Audit-Entries: ${AUDIT_ENTRIES}" \
      -K "$wh_cfg" \
      --data-binary "@${ANCHOR_FILE}" \
      "$url"
  )"
  if [[ ! "$status" =~ ^2[0-9][0-9]$ ]]; then
    echo "[error] Webhook anchor delivery failed with HTTP ${status}." >&2
    return 1
  fi
  echo "[ok] Anchored to webhook (http=${status}, entries=${AUDIT_ENTRIES}, head=${HEAD_SHORT})"
}

deliver_file() {
  local target_file="${AUDIT_ANCHOR_FILE:?set AUDIT_ANCHOR_FILE for file target}"
  mkdir -p "$(dirname "$target_file")"
  cat "$ANCHOR_FILE" >> "$target_file"
  echo "[ok] Anchored to file ${target_file} (entries=${AUDIT_ENTRIES}, head=${HEAD_SHORT})"
}

IFS=',' read -r -a TARGET_LIST <<< "$TARGETS"
for raw_target in "${TARGET_LIST[@]}"; do
  target="$(echo "$raw_target" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
  [[ -z "$target" ]] && continue
  case "$target" in
    s3)      deliver_s3 ;;
    syslog)  deliver_syslog ;;
    git)     deliver_git ;;
    webhook) deliver_webhook ;;
    file)    deliver_file ;;
    *)
      echo "[error] Unsupported AUDIT_ANCHOR_TARGET: ${target} (expected s3, syslog, git, webhook, or file)" >&2
      exit 1
      ;;
  esac
done
