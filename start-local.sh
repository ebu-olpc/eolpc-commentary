#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Contributors to the EBU Open Live Production Cloud project
# SPDX-License-Identifier: Apache-2.0

# Run the commentary app on this machine.
#
#   ./start-local.sh            first run: asks for your instances and token, then starts
#   ./start-local.sh --setup    change the saved settings
#   ./start-local.sh --check    only test the connections
#
# Settings are saved in .env next to this script (never committed). On Windows,
# run start-local.cmd, or this script from Git Bash.
set -euo pipefail

cd "$(dirname "$0")"
ENV_FILE=.env
MODE=${1:-start}

die() { echo "error: $*" >&2; exit 1; }

# ---- Requirements ----------------------------------------------------------
command -v node >/dev/null || die "Node.js is not installed (https://nodejs.org, version 20 or newer)."
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 20 ] || die "Node.js 20 or newer is needed (found $(node -v))."
NPM=npm
command -v npm >/dev/null || NPM=npm.cmd

# ---- Settings --------------------------------------------------------------
# Read KEY=VALUE lines without executing the file.
get() {
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | tr -d '\r'
}

ask() { # ask VAR "Question" "default" [secret]
  local var=$1 question=$2 default=$3 secret=${4:-} answer shown
  if [ -n "$secret" ] && [ -n "$default" ]; then shown="(saved, Enter keeps it)"; else shown=$default; fi
  if [ -n "$secret" ]; then
    read -r -s -p "$question ${shown:+[$shown]}: " answer; echo
  else
    # -e: line editing, so arrow keys move the cursor instead of ending up in the answer.
    read -e -r -p "$question ${shown:+[$shown]}: " answer
  fi
  # Ignore surrounding spaces and a stray CR from pasted text.
  answer=$(printf '%s' "$answer" | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
  # Hidden input shows nothing, so confirm the length (catches a value pasted twice).
  [ -n "$secret" ] && [ -n "$answer" ] && echo "  (received ${#answer} characters)"
  printf -v "$var" '%s' "${answer:-$default}"
}

suggest_password() { node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("base64url"))'; }

ask_secret() { # ask_secret VAR "What it is" [suggest]  — sets VAR and VAR_FROM (one of them empty)
  local var=$1 what=$2 suggest=${3:-} from_var="${1}_FROM" choice saved_from saved_value pw
  saved_from=$(get "$from_var"); saved_value=$(get "$var")
  echo
  echo "$what"
  echo "  1) From a secret manager (recommended): only a reference is saved, the value stays out of .env"
  echo "  2) Enter it here: the value is saved in .env on this computer"
  local default_choice=1
  [ -z "$saved_from" ] && [ -n "$saved_value" ] && default_choice=2
  read -r -p "Choose 1 or 2 [$default_choice]: " choice
  choice=${choice:-$default_choice}
  if [ "$choice" = 1 ]; then
    echo "  Reference, one of:"
    echo "    scw:<secret-id>[@<region>]   Scaleway Secret Manager (uses your scw CLI login)"
    echo "    file:<path>                  a file holding the value"
    echo "    cmd:<command>                any command that prints it (Vault, 1Password, AWS, ...)"
    ask "$from_var" "  Reference" "$saved_from"
    [[ "${!from_var}" =~ ^(scw|file|cmd):.+ ]] || die "The reference must start with scw:, file: or cmd:"
    printf -v "$var" '%s' ""
  else
    printf -v "$from_var" '%s' ""
    if [ -n "$suggest" ] && [ -z "$saved_value" ]; then
      pw=$(suggest_password)
      echo "  Not using a secret manager? Then use a strong password. Suggested (Enter accepts it):"
      echo "    $pw"
      ask "$var" "  Password (Enter = the suggested one)" "" secret
      [ -n "${!var}" ] || printf -v "$var" '%s' "$pw"
    else
      ask "$var" "  Value" "$saved_value" secret
    fi
  fi
}

setup() {
  echo
  echo "== Commentary app — local settings =="
  echo "Find the EOLPC backend URL by opening <your Studio URL>/env-config.js"
  echo "in a browser where you are logged in to OSC (OPEN_LIVE_URL in that file)."
  echo
  echo "Leave it empty to use only Local SRT productions (vMix, OB van, encoder)."
  # OPEN_LIVE_URL is the setting's earlier name: offered as the default, written back as EOLPC_URL.
  local eolpc_default
  eolpc_default=$(get EOLPC_URL)
  [ -n "$eolpc_default" ] || eolpc_default=$(get OPEN_LIVE_URL)
  ask EOLPC_URL "EOLPC backend URL (https://<tenant>-<name>.eyevinn-open-live.auto.prod-se.osaas.io)" "$eolpc_default"
  ask INTERCOM_URL "Open Intercom URL (https://<tenant>-<name>.eyevinn-intercom-manager.auto.prod-se.osaas.io)" "$(get INTERCOM_URL)"
  ask_secret OSC_PAT "OSC personal access token (app.osaas.io → Settings → API)"
  echo
  echo "Productions (date, sources, positions, intercom lines) are planned on the producer page."
  echo "Optional: a CouchDB keeps that list in one place for every machine. Empty = a"
  echo "local productions.json on this computer."
  ask PRODUCTIONS_DB_URL "Production database URL (https://<tenant>-<name>.apache-couchdb.auto.prod-se.osaas.io)" "$(get PRODUCTIONS_DB_URL)"
  if [ -n "$PRODUCTIONS_DB_URL" ]; then
    ask PRODUCTIONS_DB_USER "Database user" "$(get PRODUCTIONS_DB_USER)"
    PRODUCTIONS_DB_USER=${PRODUCTIONS_DB_USER:-admin}
    ask_secret PRODUCTIONS_DB_PASSWORD "Database password" suggest
  fi
  echo
  echo "Producer sign-in (optional): producers sign in with your organisation's accounts"
  echo "(OpenID Connect, e.g. Google https://accounts.google.com). Empty = the producer"
  echo "page uses the producer link printed at start. Commentators never sign in: their"
  echo "invite link is all they need."
  ask OIDC_ISSUER "Sign-in issuer URL" "$(get OIDC_ISSUER)"
  if [ -n "$OIDC_ISSUER" ]; then
    [[ "$OIDC_ISSUER" =~ ^https:// ]] || die "Issuer URL must start with https://"
    ask OIDC_CLIENT_ID "OAuth client ID" "$(get OIDC_CLIENT_ID)"
    ask_secret OIDC_CLIENT_SECRET "OAuth client secret"
    ask OIDC_NAME "Name on the sign-in button" "$(get OIDC_NAME)"
    ask PRODUCER_EMAILS "Who may sign in (@your-domain and/or addresses, comma separated)" "$(get PRODUCER_EMAILS)"
  fi
  ask PORT "Local port" "$(get PORT)"
  PORT=${PORT:-8080}

  [ -z "$EOLPC_URL" ] || [[ "$EOLPC_URL" =~ ^https?:// ]] || die "EOLPC URL must start with https://"
  [[ "$INTERCOM_URL" =~ ^https?:// ]] || die "Intercom URL must start with https://"
  [ -z "$PRODUCTIONS_DB_URL" ] || [[ "$PRODUCTIONS_DB_URL" =~ ^https?:// ]] || die "Database URL must start with https://"
  [[ "$PORT" =~ ^[0-9]{2,5}$ ]] && [ "$PORT" -le 65535 ] || die "Local port must be a number, e.g. 8080"

  # Values not asked for here are kept.
  local keep_producer keep_bridge keep_secret keep_dbname keep_retention
  keep_producer=$(get PRODUCER_KEY); keep_bridge=$(get BRIDGE_TOKEN); keep_secret=$(get INSTANCE_SECRET)
  keep_dbname=$(get PRODUCTIONS_DB_NAME); keep_retention=$(get PRODUCTION_RETENTION_DAYS)
  local keep_until keep_tz keep_secret_from keep_producer_from keep_bridge_from
  keep_until=$(get PRODUCER_SESSION_UNTIL); keep_tz=$(get PRODUCER_TIMEZONE)
  keep_secret_from=$(get INSTANCE_SECRET_FROM); keep_producer_from=$(get PRODUCER_KEY_FROM); keep_bridge_from=$(get BRIDGE_TOKEN_FROM)
  local keep_app_url
  keep_app_url=$(get APP_URL)

  umask 077
  cat > "$ENV_FILE" <<EOF
# Written by start-local.sh — may contain secrets, never commit this file.
# A setting X_FROM (scw:, file: or cmd:) fetches X from a secret manager at start instead.
EOLPC_URL=${EOLPC_URL%/}
INTERCOM_URL=${INTERCOM_URL%/}
OSC_PAT=$OSC_PAT
OSC_PAT_FROM=$OSC_PAT_FROM
PORT=$PORT

# Production presets (empty URL = productions.json on this computer).
PRODUCTIONS_DB_URL=${PRODUCTIONS_DB_URL%/}
PRODUCTIONS_DB_USER=${PRODUCTIONS_DB_USER:-}
PRODUCTIONS_DB_PASSWORD=${PRODUCTIONS_DB_PASSWORD:-}
PRODUCTIONS_DB_PASSWORD_FROM=${PRODUCTIONS_DB_PASSWORD_FROM:-}
PRODUCTIONS_DB_NAME=$keep_dbname
# Days after the broadcast a production is deleted (default 7).
PRODUCTION_RETENTION_DAYS=$keep_retention

# Producer sign-in (optional, see README). Empty OIDC_ISSUER = producer key only.
OIDC_ISSUER=${OIDC_ISSUER%/}
OIDC_CLIENT_ID=${OIDC_CLIENT_ID:-}
OIDC_CLIENT_SECRET=${OIDC_CLIENT_SECRET:-}
OIDC_CLIENT_SECRET_FROM=${OIDC_CLIENT_SECRET_FROM:-}
OIDC_NAME=${OIDC_NAME:-}
PRODUCER_EMAILS=${PRODUCER_EMAILS:-}
PRODUCER_SESSION_UNTIL=$keep_until
PRODUCER_TIMEZONE=$keep_tz
APP_URL=$keep_app_url

# Leave empty to use keys derived from .instance-secret (producer link is printed at start).
PRODUCER_KEY=$keep_producer
PRODUCER_KEY_FROM=$keep_producer_from
BRIDGE_TOKEN=$keep_bridge
BRIDGE_TOKEN_FROM=$keep_bridge_from
INSTANCE_SECRET=$keep_secret
INSTANCE_SECRET_FROM=$keep_secret_from
EOF
  echo "Saved settings to $ENV_FILE"
}

if [ "$MODE" = "--setup" ] || [ ! -f "$ENV_FILE" ]; then
  setup
fi

# ---- Check -----------------------------------------------------------------
echo
echo "== Checking connections =="
if ! node --env-file="$ENV_FILE" server/preflight.mjs; then
  echo
  echo "Fix the settings with: ./start-local.sh --setup"
  exit 1
fi
[ "$MODE" = "--check" ] && exit 0

# ---- Build and start -------------------------------------------------------
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules ]; then
  echo
  echo "== Installing dependencies =="
  "$NPM" install --no-audit --no-fund
  touch node_modules
fi

echo
echo "== Building =="
"$NPM" run build --silent

echo
echo "== Starting (Ctrl+C to stop) =="
exec node --env-file="$ENV_FILE" server/index.mjs
