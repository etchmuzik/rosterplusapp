# ROSTR+ Telegram bot: layout and porting

The bot is built to run on Supabase Edge Functions today and move to **Telegram Serverless** (free hosting via
@BotFather, announced 2 Dec 2026, no API or launch date yet) by replacing one small file.

## Layout

| Path                      | Runtime-specific?       | What it is                                                          |
| ------------------------- | ----------------------- | ------------------------------------------------------------------- |
| `index.ts`                | **Yes (Supabase/Deno)** | 3-line adapter: `Deno.serve(createBot(Deno.env.get))`               |
| `core/app.ts`             | No                      | Two entry points (below)                                            |
| `core/handlers.ts`        | No                      | Routes one update to a reply                                        |
| `core/logic.ts`           | No                      | Parsing and message formatting, no I/O                              |
| `core/telegram-api.ts`    | No                      | Bot API over `fetch`                                                |
| `core/rosterplus-rest.ts` | No                      | ROSTR+ data over PostgREST HTTP, **anon key**                       |
| `core/env.ts`             | No                      | Reads and validates config from any env source                      |
| `core/types.ts`           | No                      | Shared types, including the `ArtistRepo` and `Messenger` interfaces |

`core/` uses only standard Web APIs (`fetch`, `Request`, `Response`, `TextEncoder`, `URLSearchParams`,
`crypto.randomUUID` in tests). It has no remote imports and no `Deno.*` calls, so it should run on any host with those
APIs (Bun, Node 18+, Cloudflare Workers, and we expect Telegram's runtime). **Tested on Deno only** so far: run the
tests on a new host before moving.

## Entry points

- `createBot(getEnv, { fetch?, now? })` returns `(Request) => Promise<Response>`. Use this on any host that receives
  Telegram's webhook as HTTP. It checks the `X-Telegram-Bot-Api-Secret-Token` header, then handles the update, and
  always answers 200 for valid updates so Telegram does not redeliver.
- `createUpdateHandler(getEnv, { fetch?, now? })` returns
  `(update) => Promise<'handled' | 'ignored' | 'failed' | 'misconfigured'>`. Use this if a host calls the bot with the
  update object directly instead of an HTTP webhook. It does not need a webhook secret.

## Config

| Name                      | Required        | Notes                                                    |
| ------------------------- | --------------- | -------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`      | Yes             | From @BotFather                                          |
| `TELEGRAM_WEBHOOK_SECRET` | For `createBot` | 32–256 chars `A-Za-z0-9_-`                               |
| `ROSTR_API_URL`           | Yes*            | Falls back to `SUPABASE_URL` (auto-set on Supabase)      |
| `ROSTR_ANON_KEY`          | Yes*            | Falls back to `SUPABASE_ANON_KEY` (auto-set on Supabase) |
| `BEYOND_TEAM_URL`         | No              | https link shown in `/help`                              |

\* On a non-Supabase host, set the `ROSTR_*` names. The anon key is the same public key the website ships; it is not a
secret, and RLS applies to it.

## Rules that keep it portable

1. **No state in the process.** Nothing is kept between updates in memory. The date check carries the artist id inside
   the prompt message (`ref <uuid>`) and reads it back from `reply_to_message`.
2. **All I/O behind interfaces.** `ArtistRepo` (data) and `Messenger` (Telegram) are injected. Week 2+ state
   (`telegram_links`, sessions, processed `update_id`s) goes behind new interfaces in `core/types.ts`, with the Supabase
   implementation in its own file, never called directly from `handlers.ts`.
3. **Supabase stays the system of record for bookings.** Even after a move, bookings, artists and availability are read
   and written through ROSTR+'s API, so web, iOS and the bot see the same data.
4. **Week 2 writes need a user-scoped path, not the service role.** Booking writes must run as the linked ROSTR+ user
   (or through a narrowly scoped RPC), so RLS keeps one party out of another's bookings.

## Moving to Telegram Serverless (checklist for when it ships)

- [ ] Read its runtime docs: does it give `fetch`, `Request`/`Response`, env or secrets, and does it deliver updates as
      HTTP or as an object?
- [ ] Add an adapter next to `index.ts` (for example `telegram-serverless.ts`) that calls `createBot` (HTTP) or
      `createUpdateHandler` (object), passing its env getter.
- [ ] Set `TELEGRAM_BOT_TOKEN`, `ROSTR_API_URL`, `ROSTR_ANON_KEY` (and `TELEGRAM_WEBHOOK_SECRET` if HTTP) in its secret
      store.
- [ ] Run `deno task test` (the core tests do not depend on the host).
- [ ] Switch delivery: `deleteWebhook` on the Supabase URL, then enable Telegram's native delivery or `setWebhook` to
      the new URL.
- [ ] Watch for a day, then remove the Supabase deploy.

## Commands

```bash
deno task test    # 46 unit tests, no network
deno task check   # type-check, lint, format
../../../scripts/telegram-bot-setup.sh   # one-time deploy + webhook (needs token)
```
