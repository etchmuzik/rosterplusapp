// Reads + validates config from whatever env the host offers.
// ROSTR_* names are host-neutral; SUPABASE_* are the fallbacks Supabase
// Edge Functions inject automatically.

export interface BotEnv {
  readonly botToken: string;
  readonly webhookSecret: string;
  readonly apiUrl: string;
  readonly anonKey: string;
  readonly teamUrl: string | null;
}

export type EnvResult =
  | { readonly ok: true; readonly env: BotEnv }
  | { readonly ok: false; readonly problems: readonly string[] };

export type EnvGetter = (name: string) => string | undefined;

export function readBotEnv(get: EnvGetter, opts: { readonly requireWebhookSecret?: boolean } = {}): EnvResult {
  const pick = (...names: string[]) => names.map((n) => (get(n) ?? '').trim()).find(Boolean) ?? '';
  const botToken = pick('TELEGRAM_BOT_TOKEN');
  const webhookSecret = pick('TELEGRAM_WEBHOOK_SECRET');
  const apiUrl = pick('ROSTR_API_URL', 'SUPABASE_URL');
  const anonKey = pick('ROSTR_ANON_KEY', 'SUPABASE_ANON_KEY');
  const teamUrl = pick('BEYOND_TEAM_URL') || null;

  const problems = [
    !botToken && 'TELEGRAM_BOT_TOKEN is not set',
    (opts.requireWebhookSecret ?? true) && !/^[A-Za-z0-9_-]{32,256}$/.test(webhookSecret) &&
    'TELEGRAM_WEBHOOK_SECRET must be 32-256 characters of A-Z, a-z, 0-9, _ or -',
    !/^https:\/\//.test(apiUrl) && 'ROSTR_API_URL (or SUPABASE_URL) must be an https URL',
    !anonKey && 'ROSTR_ANON_KEY (or SUPABASE_ANON_KEY) is not set',
    teamUrl !== null && !/^https:\/\//.test(teamUrl) && 'BEYOND_TEAM_URL must be an https URL',
  ].filter((p): p is string => typeof p === 'string');

  return problems.length
    ? { ok: false, problems }
    : { ok: true, env: { botToken, webhookSecret, apiUrl, anonKey, teamUrl } };
}
