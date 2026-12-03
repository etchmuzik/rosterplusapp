// The portable entry point. createBot() returns a standard
// (Request) => Promise<Response> handler, which is the shape every modern
// JS host accepts: Supabase Edge (Deno.serve), Deno Deploy, Cloudflare
// Workers, Bun, Node 18+ — and, we expect, Telegram Serverless.
// See ../PORTING.md.

import { handleUpdate } from './handlers.ts';
import { type EnvGetter, readBotEnv } from './env.ts';
import { createRestArtistRepo } from './rosterplus-rest.ts';
import { createTelegramMessenger } from './telegram-api.ts';
import type { Deps, TgUpdate } from './types.ts';

export interface HostOptions {
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
}

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

function constantTimeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

const isUpdate = (v: unknown): v is TgUpdate =>
  !!v && typeof v === 'object' && typeof (v as TgUpdate).update_id === 'number';

export type UpdateOutcome = 'handled' | 'ignored' | 'failed' | 'misconfigured';

/**
 * Transport-free entry: hand it a parsed Telegram update. Use this on a
 * host that invokes the bot with the update itself instead of an HTTP
 * webhook (one possible shape for Telegram Serverless).
 */
export function createUpdateHandler(
  getEnv: EnvGetter,
  host: HostOptions = {},
  opts: { readonly requireWebhookSecret?: boolean } = {},
): (update: unknown) => Promise<UpdateOutcome> {
  const fetchImpl = host.fetch ?? globalThis.fetch.bind(globalThis);
  const cfg = readBotEnv(getEnv, { requireWebhookSecret: opts.requireWebhookSecret ?? false });
  if (!cfg.ok) console.error('telegram-bot: misconfigured', { problems: cfg.problems });

  const deps: Deps | null = cfg.ok
    ? {
      repo: createRestArtistRepo({ url: cfg.env.apiUrl, anonKey: cfg.env.anonKey, fetch: fetchImpl }),
      messenger: createTelegramMessenger({ token: cfg.env.botToken, fetch: fetchImpl }),
      config: { teamUrl: cfg.env.teamUrl },
      today: host.now ?? (() => new Date()),
    }
    : null;

  return async (update: unknown): Promise<UpdateOutcome> => {
    if (!deps) return 'misconfigured';
    if (!isUpdate(update)) return 'ignored';
    try {
      await handleUpdate(update, deps);
      return 'handled';
    } catch (err) {
      console.error('telegram-bot: update failed', {
        updateId: update.update_id,
        error: err instanceof Error ? err.message : String(err),
      });
      return 'failed';
    }
  };
}

/** HTTP webhook entry: a standard (Request) => Promise<Response> handler. */
export function createBot(getEnv: EnvGetter, host: HostOptions = {}): (req: Request) => Promise<Response> {
  const cfg = readBotEnv(getEnv, { requireWebhookSecret: true });
  const onUpdate = createUpdateHandler(getEnv, host, { requireWebhookSecret: true });

  return async (req: Request): Promise<Response> => {
    if (!cfg.ok) return text('bot misconfigured', 500);
    if (req.method !== 'POST') return text('method not allowed', 405);

    const given = req.headers.get('x-telegram-bot-api-secret-token') ?? '';
    if (!constantTimeEqual(given, cfg.env.webhookSecret)) return text('unauthorized', 401);

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return text('bad json', 400);
    }
    // Reply 200 even when handling failed: a non-2xx makes Telegram
    // redeliver the same update over and over.
    const outcome = await onUpdate(body);
    return text(outcome === 'ignored' ? 'ignored' : 'ok', 200);
  };
}
