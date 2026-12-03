#!/usr/bin/env bash
# One-time setup for the ROSTR+ Telegram bot (week 1, read-only).
#
# Before running:
#   1. Create the bot in Telegram with @BotFather (/newbot) and copy its token.
#   2. Export the token and a webhook secret in THIS shell, so they stay out of
#      shell history. The script never prints them; secrets go to Supabase via
#      a private temp file, and the token appears only in the Telegram API URL
#      that curl calls (that is how the Bot API works):
#        export TELEGRAM_BOT_TOKEN='<token from BotFather>'
#        export TELEGRAM_WEBHOOK_SECRET="$(openssl rand -hex 32)"
#      Optional: export BEYOND_TEAM_URL='https://t.me/<team handle>'
#   3. Be logged in to the Supabase CLI with access to the ROSTR+ project.
#
# What it does: stores the secrets in Supabase, deploys the telegram-bot
# function with JWT checks off (Telegram authenticates by the secret header),
# points Telegram's webhook at it and registers the command menu.

set -euo pipefail

PROJECT_REF="vgjmfpryobsuboukbemr"
FUNCTION_URL="https://${PROJECT_REF}.supabase.co/functions/v1/telegram-bot"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

: "${TELEGRAM_BOT_TOKEN:?export TELEGRAM_BOT_TOKEN first (see the header of this script)}"
: "${TELEGRAM_WEBHOOK_SECRET:?export TELEGRAM_WEBHOOK_SECRET first (see the header of this script)}"
if [[ ! "$TELEGRAM_WEBHOOK_SECRET" =~ ^[A-Za-z0-9_-]{32,256}$ ]]; then
  echo "TELEGRAM_WEBHOOK_SECRET must be 32-256 chars of A-Z a-z 0-9 _ -" >&2
  exit 1
fi

api() { # api <method> <json>  (token is read from env, never printed)
  curl -sS --fail-with-body -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/$1" \
    -H 'content-type: application/json' -d "$2"
  echo
}

echo "1/4 Storing secrets in Supabase…"
envfile="$(mktemp)"
chmod 600 "$envfile"
trap 'rm -f "$envfile"' EXIT
{
  printf 'TELEGRAM_BOT_TOKEN=%s\n' "$TELEGRAM_BOT_TOKEN"
  printf 'TELEGRAM_WEBHOOK_SECRET=%s\n' "$TELEGRAM_WEBHOOK_SECRET"
  [[ -n "${BEYOND_TEAM_URL:-}" ]] && printf 'BEYOND_TEAM_URL=%s\n' "$BEYOND_TEAM_URL"
} > "$envfile"
(cd "$ROOT" && supabase secrets set --project-ref "$PROJECT_REF" --env-file "$envfile" >/dev/null)

echo "2/4 Deploying telegram-bot…"
(cd "$ROOT" && supabase functions deploy telegram-bot --project-ref "$PROJECT_REF" --no-verify-jwt)

echo "3/4 Pointing Telegram at ${FUNCTION_URL}…"
api setWebhook "{\"url\":\"${FUNCTION_URL}\",\"secret_token\":\"${TELEGRAM_WEBHOOK_SECRET}\",\"allowed_updates\":[\"message\",\"callback_query\"],\"drop_pending_updates\":true}"

echo "4/4 Registering commands…"
api setMyCommands '{"commands":[{"command":"roster","description":"Search artists by name or genre"},{"command":"help","description":"How this bot works"}]}'

echo "Done. Check: open https://t.me/<your bot> and send /start"
