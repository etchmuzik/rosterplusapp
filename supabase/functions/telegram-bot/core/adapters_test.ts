import { assert, assertEquals, assertRejects } from '@std/assert';
import { createRestArtistRepo } from './rosterplus-rest.ts';
import { createTelegramMessenger } from './telegram-api.ts';
import { readBotEnv } from './env.ts';
import { createBot, createUpdateHandler } from './app.ts';

const ID = 'b3c1d2e4-5f60-4a7b-8c9d-0e1f2a3b4c5d';
const ROW = {
  id: ID,
  handle: 'test-artist',
  stage_name: 'Test Artist',
  genre: ['Afro House'],
  cities_active: ['Dubai'],
  verified: true,
  tech_rider: [],
  rider_url: null,
};

type Call = { url: string; init: RequestInit };
function fakeFetch(responder: (url: string, init: RequestInit) => Response) {
  const calls: Call[] = [];
  const f = (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, init });
    return Promise.resolve(responder(url, init));
  };
  return { fetch: f as typeof fetch, calls };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const REST = { url: 'https://proj.supabase.co', anonKey: 'anon-key' };

Deno.test('rest repo: findByHandle filters active, non-deleted, case-insensitive', async () => {
  const f = fakeFetch(() => json([ROW]));
  const repo = createRestArtistRepo({ ...REST, fetch: f.fetch });
  const a = await repo.findByHandle('test-artist');
  assertEquals(a?.id, ID);
  const u = new URL(f.calls[0].url);
  assertEquals(u.pathname, '/rest/v1/artists');
  assertEquals(u.searchParams.get('handle'), 'ilike.test-artist');
  assertEquals(u.searchParams.get('status'), 'eq.active');
  assertEquals(u.searchParams.get('deleted_at'), 'is.null');
  assert(!u.searchParams.get('select')?.includes('fee'));
  const h = new Headers(f.calls[0].init.headers);
  assertEquals(h.get('apikey'), 'anon-key');
  assertEquals(h.get('authorization'), 'Bearer anon-key');
});

const named = (stage_name: string, genre: string[]) => ({ ...ROW, id: crypto.randomUUID(), stage_name, genre });

Deno.test('rest repo: search matches name or genre, ignoring case and hyphens', async () => {
  const rows = [
    named('Alpha', ['afro-house']),
    named('Bravo', ['House']),
    named('Afrojack Tribute', ['Electronic']),
    named('Delta', ['Open Format']),
  ];
  const f = fakeFetch(() => json(rows));
  const repo = createRestArtistRepo({ ...REST, fetch: f.fetch });
  const names = async (q: string) => (await repo.search(q, 0, 5)).artists.map((a) => a.stage_name);
  assertEquals(await names('afro'), ['Alpha', 'Afrojack Tribute']);
  assertEquals(await names('Afro House'), ['Alpha']);
  assertEquals(await names('house'), ['Alpha', 'Bravo']);
  assertEquals(await names('open format'), ['Delta']);
  const u = new URL(f.calls[0].url);
  assertEquals(u.searchParams.get('order'), 'stage_name.asc');
  assertEquals(u.searchParams.get('limit'), '500');
});

Deno.test('rest repo: search pages through the matches', async () => {
  const rows = Array.from({ length: 7 }, (_, i) => named(`Artist ${i}`, ['House']));
  const f = fakeFetch(() => json(rows));
  const repo = createRestArtistRepo({ ...REST, fetch: f.fetch });
  const first = await repo.search('', 0, 5);
  const second = await repo.search('', 5, 5);
  assertEquals([first.artists.length, first.hasMore], [5, true]);
  assertEquals([second.artists.length, second.hasMore], [2, false]);
});

Deno.test('rest repo: drops malformed rows', async () => {
  const f = fakeFetch(() => json([{ id: 5 }, ROW, null]));
  const page = await createRestArtistRepo({ ...REST, fetch: f.fetch }).search('', 0, 5);
  assertEquals(page.artists.map((a) => a.id), [ID]);
});

Deno.test('rest repo: checkAvailability calls the public RPC', async () => {
  const f = fakeFetch(() => json([{ available: false, reason: 'Already booked' }]));
  const r = await createRestArtistRepo({ ...REST, fetch: f.fetch }).checkAvailability(ID, '2027-01-15');
  assertEquals(r, { available: false, reason: 'Already booked' });
  assertEquals(new URL(f.calls[0].url).pathname, '/rest/v1/rpc/check_availability');
  assertEquals(JSON.parse(String(f.calls[0].init.body)), { p_artist_id: ID, p_event_date: '2027-01-15' });
});

Deno.test('rest repo: an HTTP error throws without leaking the key', async () => {
  const f = fakeFetch(() => json({ message: 'boom' }, 500));
  const err = await assertRejects(() => createRestArtistRepo({ ...REST, fetch: f.fetch }).findById(ID));
  assert(!String(err).includes('anon-key'));
});

Deno.test('telegram messenger: sendMessage with HTML and inline buttons', async () => {
  const f = fakeFetch(() => json({ ok: true, result: {} }));
  const m = createTelegramMessenger({ token: 'T0K', fetch: f.fetch });
  await m.send(42, {
    text: '<b>x</b>',
    buttons: [[{ text: 'A', callbackData: 'card:1' }, { text: 'B', url: 'https://x.test' }]],
  });
  assertEquals(f.calls[0].url, 'https://api.telegram.org/botT0K/sendMessage');
  const body = JSON.parse(String(f.calls[0].init.body));
  assertEquals(body.parse_mode, 'HTML');
  assertEquals(body.chat_id, 42);
  assertEquals(body.reply_markup.inline_keyboard, [[{ text: 'A', callback_data: 'card:1' }, {
    text: 'B',
    url: 'https://x.test',
  }]]);
});

Deno.test('telegram messenger: force reply and callback answers', async () => {
  const f = fakeFetch(() => json({ ok: true, result: true }));
  const m = createTelegramMessenger({ token: 'T0K', fetch: f.fetch });
  await m.send(42, { text: 'date?', forceReply: { placeholder: 'YYYY-MM-DD' } });
  await m.answerCallback('cb9');
  const first = JSON.parse(String(f.calls[0].init.body));
  assertEquals(first.reply_markup, { force_reply: true, input_field_placeholder: 'YYYY-MM-DD' });
  assertEquals(f.calls[1].url, 'https://api.telegram.org/botT0K/answerCallbackQuery');
});

Deno.test('telegram messenger: API error throws without the token', async () => {
  const f = fakeFetch(() => json({ ok: false, description: 'Bad Request' }, 400));
  const err = await assertRejects(() => createTelegramMessenger({ token: 'T0K', fetch: f.fetch }).answerCallback('x'));
  assert(!String(err).includes('T0K'));
});

const GOOD_ENV: Record<string, string> = {
  TELEGRAM_BOT_TOKEN: '123:abc',
  TELEGRAM_WEBHOOK_SECRET: 's'.repeat(32),
  SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
};

Deno.test('env: reads ROSTR_* first, falls back to SUPABASE_*', () => {
  const r = readBotEnv((k) => ({ ...GOOD_ENV, ROSTR_API_URL: 'https://api.rosterplus.io' })[k]);
  assert(r.ok);
  if (r.ok) assertEquals(r.env.apiUrl, 'https://api.rosterplus.io');
});

Deno.test('env: names what is missing or weak', () => {
  const r = readBotEnv((k) => ({ ...GOOD_ENV, TELEGRAM_WEBHOOK_SECRET: 'short' })[k]);
  assertEquals(r.ok, false);
  if (!r.ok) assert(r.problems.some((p) => p.includes('TELEGRAM_WEBHOOK_SECRET')));
  const r2 = readBotEnv((k) => ({ ...GOOD_ENV, BEYOND_TEAM_URL: 'http://evil.test' })[k]);
  assertEquals(r2.ok, false);
});

function botWith(env: Record<string, string>) {
  const f = fakeFetch((url) => url.includes('api.telegram.org') ? json({ ok: true, result: true }) : json([ROW]));
  return { bot: createBot((k) => env[k], { fetch: f.fetch }), calls: f.calls };
}
const post = (body: unknown, secret?: string) =>
  new Request('https://fn.test/telegram-bot', {
    method: 'POST',
    headers: secret ? { 'x-telegram-bot-api-secret-token': secret } : {},
    body: JSON.stringify(body),
  });
const START = { update_id: 1, message: { message_id: 1, chat: { id: 7, type: 'private' }, text: '/start' } };

Deno.test('webhook: wrong or missing secret is refused before any work', async () => {
  const { bot, calls } = botWith(GOOD_ENV);
  assertEquals((await bot(post(START))).status, 401);
  assertEquals((await bot(post(START, 'nope'))).status, 401);
  assertEquals(calls.length, 0);
});

Deno.test('webhook: GET is refused', async () => {
  const { bot } = botWith(GOOD_ENV);
  assertEquals((await bot(new Request('https://fn.test/telegram-bot'))).status, 405);
});

Deno.test('webhook: a valid update is handled and acknowledged', async () => {
  const { bot, calls } = botWith(GOOD_ENV);
  const res = await bot(post(START, GOOD_ENV.TELEGRAM_WEBHOOK_SECRET));
  assertEquals(res.status, 200);
  assert(calls.some((c) => c.url.endsWith('/sendMessage')));
});

Deno.test('webhook: bad JSON is a 400, a non-update is ignored', async () => {
  const { bot } = botWith(GOOD_ENV);
  const bad = new Request('https://fn.test', {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': GOOD_ENV.TELEGRAM_WEBHOOK_SECRET },
    body: '{nope',
  });
  assertEquals((await bot(bad)).status, 400);
  assertEquals((await bot(post({ hello: 1 }, GOOD_ENV.TELEGRAM_WEBHOOK_SECRET))).status, 200);
});

Deno.test('webhook: a Telegram outage still returns 200 so Telegram does not retry-storm', async () => {
  const f = fakeFetch(() => json({ ok: false }, 502));
  const bot = createBot((k) => GOOD_ENV[k], { fetch: f.fetch });
  assertEquals((await bot(post(START, GOOD_ENV.TELEGRAM_WEBHOOK_SECRET))).status, 200);
});

Deno.test('webhook: misconfigured env returns 500 and names no secret', async () => {
  const { bot } = botWith({ ...GOOD_ENV, TELEGRAM_BOT_TOKEN: '' });
  const res = await bot(post(START, GOOD_ENV.TELEGRAM_WEBHOOK_SECRET));
  assertEquals(res.status, 500);
  assert(!(await res.text()).includes('abc'));
});

Deno.test('update handler: works without HTTP or a webhook secret', async () => {
  const f = fakeFetch((url) => url.includes('api.telegram.org') ? json({ ok: true, result: true }) : json([ROW]));
  const env: Record<string, string> = { ...GOOD_ENV, TELEGRAM_WEBHOOK_SECRET: '' };
  const onUpdate = createUpdateHandler((k) => env[k], { fetch: f.fetch });
  assertEquals(await onUpdate(START), 'handled');
  assertEquals(await onUpdate({ nope: true }), 'ignored');
  assert(f.calls.some((c) => c.url.endsWith('/sendMessage')));
});
