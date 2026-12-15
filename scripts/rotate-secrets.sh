#!/usr/bin/env bash
# Rotates chatbot secrets in .env.local AND Vercel (chatbot-tegk, production)
# without ever printing a secret value.
#
# Usage (run in your own terminal, from the clinic-chatbot folder):
#   bash scripts/rotate-secrets.sh            # rotate BOOKING_TOKEN_KEY, BOOKING_ADMIN_SECRET, GOOGLE_CLIENT_SECRET, TURNSTILE_SECRET_KEY
#   bash scripts/rotate-secrets.sh resend     # rotate RESEND_API_KEY only (after the domain is verified in Resend)
#   bash scripts/rotate-secrets.sh admin      # rotate BOOKING_ADMIN_SECRET only (after the clinic has connected)
#   bash scripts/rotate-secrets.sh google     # re-enter GOOGLE_CLIENT_SECRET only
#   bash scripts/rotate-secrets.sh turnstile  # re-enter TURNSTILE_SECRET_KEY only
#   bash scripts/rotate-secrets.sh schedule   # new shared token chatbot <-> order platform
#                                             # (ORDER_PLATFORM_SCHEDULE_TOKEN here = SCHEDULE_API_TOKEN there)
#
# Interactive (hidden input) - run it in a real terminal, not through Claude's
# shell, so pasted values never reach a session log. Connect/disconnect links
# for YING MA go to ~/yingma-connect-links.txt (chmod 600). Afterwards,
# redeploy production (vercel redeploy, or push to main).
set -euo pipefail

SCOPE="leteatgoserver-5967s-projects"
PROJECT="chatbot-tegk"
CLINIC_ID="2d506dc4-58ad-4c17-bd7c-0ffc1120e926"
BASE="https://booking.agoraproduction.ca"
URL_FILE="$HOME/yingma-connect-links.txt"
ENV_FILE=".env.local"

[ -f "$ENV_FILE" ] || { echo "Run this from the clinic-chatbot folder (no .env.local here)."; exit 1; }
VC="npx --yes vercel@latest"

echo "== Vercel login check =="
$VC whoami --scope "$SCOPE" >/dev/null 2>&1 || $VC login
$VC link --yes --project "$PROJECT" --scope "$SCOPE" >/dev/null

set_local() { # key, value via env var NEWVAL
  KEY="$1" NEWVAL="$NEWVAL" python3 - "$ENV_FILE" <<'PY'
import os, re, sys
path, key, val = sys.argv[1], os.environ["KEY"], os.environ["NEWVAL"]
src = open(path).read()
line = f'{key}="{val}"'
if re.search(rf"^{key}=.*$", src, flags=re.M):
    src = re.sub(rf"^{key}=.*$", lambda m: line, src, count=1, flags=re.M)
else:
    src = src.rstrip("\n") + "\n" + line + "\n"
open(path, "w").write(src)
PY
}

set_vercel() { # key, value via env var NEWVAL
  printf '%s' "$NEWVAL" | $VC env add "$1" production --sensitive --force --yes --scope "$SCOPE" >/dev/null
}

rotate() { # key
  set_local "$1"; set_vercel "$1"; echo "  ✓ $1 (.env.local + Vercel)"
}

ask() { # key, prompt
  local v="" re=".+"
  case "$2" in
    *GOOGLE*)    re='^GOCSPX-[A-Za-z0-9_-]{20,40}$' ;;
    *TURNSTILE*) re='^0x[A-Za-z0-9_-]{20,60}$' ;;
    *RESEND*)    re='^re_[A-Za-z0-9_]{10,80}$' ;;
  esac
  while :; do
    read -r -s -p "$2: " v; echo
    v="$(printf '%s' "$v" | tr -d '[:space:]')"
    [[ "$v" =~ $re ]] && break
    echo "  ✗ That doesn't look right (pasted twice or extra text?). Try again."
  done
  NEWVAL="$v"
}

write_links() {
  local s; s=$(grep '^BOOKING_ADMIN_SECRET=' "$ENV_FILE" | cut -d= -f2- | tr -d '"')
  umask 077
  cat > "$URL_FILE" <<EOF
# Send the CONNECT link to the clinic owner privately. Do not paste it anywhere else.
CONNECT:    $BASE/api/google/connect?clinicId=$CLINIC_ID&secret=$s
DISCONNECT: $BASE/api/google/disconnect?clinicId=$CLINIC_ID&secret=$s
EOF
  echo "  ✓ connect/disconnect links written to $URL_FILE (only you can read it)"
}

# The order platform (agency team) serves /api/schedule; the chatbot reads it.
OP_SCOPE="team_XPAp5b8evy9bWrwMwp1LZkxe"
OP_PROJECT="order-platform"
OP_URL="https://order-platform-jet.vercel.app"
OP_ENV_FILE="../order-platform/.env.local"

schedule_token() {
  NEWVAL=$(openssl rand -hex 32)
  rotate ORDER_PLATFORM_SCHEDULE_TOKEN
  local tmp; tmp=$(mktemp -d)
  ( cd "$tmp" && $VC link --yes --project "$OP_PROJECT" --scope "$OP_SCOPE" >/dev/null \
      && printf '%s' "$NEWVAL" | $VC env add SCHEDULE_API_TOKEN production --sensitive --force --yes --scope "$OP_SCOPE" >/dev/null )
  rm -rf "$tmp"
  echo "  ✓ SCHEDULE_API_TOKEN (order-platform Vercel)"
  if [ -f "$OP_ENV_FILE" ]; then ENV_FILE="$OP_ENV_FILE" set_local SCHEDULE_API_TOKEN; echo "  ✓ SCHEDULE_API_TOKEN (order-platform .env.local)"; fi
  NEWVAL="$OP_URL"; set_local ORDER_PLATFORM_URL
  printf '%s' "$OP_URL" | $VC env add ORDER_PLATFORM_URL production --force --yes --scope "$SCOPE" >/dev/null
  echo "  ✓ ORDER_PLATFORM_URL = $OP_URL (.env.local + Vercel)"
  echo "  Redeploy BOTH apps (order-platform first)."
}

MODE="${1:-all}"
case "$MODE" in
  all)
    echo "== Generating new keys =="
    NEWVAL=$(openssl rand -base64 32); rotate BOOKING_TOKEN_KEY
    NEWVAL=$(openssl rand -hex 24);    rotate BOOKING_ADMIN_SECRET
    echo "== Paste new values (input is hidden) =="
    ask x "New GOOGLE_CLIENT_SECRET";  rotate GOOGLE_CLIENT_SECRET
    ask x "New TURNSTILE_SECRET_KEY";  rotate TURNSTILE_SECRET_KEY
    write_links ;;
  google)
    ask x "New GOOGLE_CLIENT_SECRET (paste once, then Enter)"; rotate GOOGLE_CLIENT_SECRET ;;
  turnstile)
    ask x "New TURNSTILE_SECRET_KEY (paste once, then Enter)"; rotate TURNSTILE_SECRET_KEY; write_links ;;
  resend)
    ask x "New RESEND_API_KEY"; rotate RESEND_API_KEY ;;
  schedule)
    schedule_token ;;
  admin)
    NEWVAL=$(openssl rand -hex 24); rotate BOOKING_ADMIN_SECRET; write_links ;;
  *) echo "unknown mode: $MODE"; exit 1 ;;
esac
unset NEWVAL
echo "Done. Tell Claude to redeploy production."
