import { assert, assertEquals } from '@std/assert';
import { handleUpdate } from './handlers.ts';
import type { Artist, ArtistRepo, Deps, Reply, TgUpdate } from './types.ts';

const ID = 'b3c1d2e4-5f60-4a7b-8c9d-0e1f2a3b4c5d';
const CHAT = 4242;
const ARTIST: Artist = {
  id: ID,
  handle: 'test-artist',
  stage_name: 'Test Artist',
  genre: ['Afro House'],
  cities_active: ['Dubai'],
  verified: true,
  tech_rider: [{ category: 'DJ Equipment', item: '2x CDJ-3000' }],
  rider_url: null,
};

interface Harness {
  readonly deps: Deps;
  readonly sent: { chatId: number; reply: Reply }[];
  readonly answered: string[];
  readonly calls: string[];
}

function harness(repoOver: Partial<ArtistRepo> = {}, teamUrl: string | null = null): Harness {
  const sent: { chatId: number; reply: Reply }[] = [];
  const answered: string[] = [];
  const calls: string[] = [];
  const repo: ArtistRepo = {
    findByHandle: (h) => {
      calls.push(`handle:${h}`);
      return Promise.resolve(h === 'test-artist' ? ARTIST : null);
    },
    findById: (id) => {
      calls.push(`id:${id}`);
      return Promise.resolve(id === ID ? ARTIST : null);
    },
    search: (q, offset, limit) => {
      calls.push(`search:${q}:${offset}:${limit}`);
      return Promise.resolve({ artists: q ? [ARTIST] : [], hasMore: false });
    },
    checkAvailability: (id, date) => {
      calls.push(`avail:${id}:${date}`);
      return Promise.resolve({ available: true, reason: null });
    },
    ...repoOver,
  };
  const deps: Deps = {
    repo,
    messenger: {
      send: (chatId, reply) => {
        sent.push({ chatId, reply });
        return Promise.resolve();
      },
      answerCallback: (id) => {
        answered.push(id);
        return Promise.resolve();
      },
    },
    config: { teamUrl },
    today: () => new Date('2026-12-03T10:00:00Z'),
  };
  return { deps, sent, answered, calls };
}

const msg = (text: string, extra: Record<string, unknown> = {}): TgUpdate => ({
  update_id: 1,
  message: { message_id: 1, chat: { id: CHAT, type: 'private' }, text, ...extra },
});
const cb = (data: string): TgUpdate => ({
  update_id: 2,
  callback_query: { id: 'cb1', data, message: { chat: { id: CHAT } } },
});

Deno.test('/start with an artist deep link sends that artist card', async () => {
  const h = harness();
  await handleUpdate(msg('/start artist_test-artist'), h.deps);
  assertEquals(h.calls, ['handle:test-artist']);
  assertEquals(h.sent.length, 1);
  assertEquals(h.sent.at(0)?.chatId, CHAT);
  assert(h.sent.at(0)?.reply.text.includes('Test Artist'));
});

Deno.test('/start with an unknown handle says so and offers the roster', async () => {
  const h = harness();
  await handleUpdate(msg('/start artist_nobody'), h.deps);
  assert(h.sent.at(0)?.reply.text.includes("couldn't find"));
});

Deno.test('plain /start sends the welcome text', async () => {
  const h = harness();
  await handleUpdate(msg('/start'), h.deps);
  assert(h.sent.at(0)?.reply.text.includes('ROSTR+'));
  assertEquals(h.calls, []);
});

Deno.test('/roster and free text both search', async () => {
  const h = harness();
  await handleUpdate(msg('/roster afro'), h.deps);
  await handleUpdate(msg('afro house'), h.deps);
  assertEquals(h.calls, ['search:afro:0:5', 'search:afro house:0:5']);
});

Deno.test('/help includes the team button only when configured', async () => {
  const without = harness();
  await handleUpdate(msg('/help'), without.deps);
  assertEquals((without.sent.at(0)?.reply.buttons ?? []).flat().length, 0);
  const withTeam = harness({}, 'https://t.me/beyond_team');
  await handleUpdate(msg('/help'), withTeam.deps);
  assertEquals((withTeam.sent.at(0)?.reply.buttons ?? []).flat().at(0)?.url, 'https://t.me/beyond_team');
});

Deno.test('callbacks are always answered and routed', async () => {
  const h = harness();
  await handleUpdate(cb(`rider:${ID}`), h.deps);
  await handleUpdate(cb(`check:${ID}`), h.deps);
  await handleUpdate(cb('more:5:afro'), h.deps);
  assertEquals(h.answered, ['cb1', 'cb1', 'cb1']);
  assert(h.sent.at(0)?.reply.text.includes('2x CDJ-3000'));
  assertEquals(h.sent.at(1)?.reply.forceReply?.placeholder, 'YYYY-MM-DD');
  assertEquals(h.calls.at(-1), 'search:afro:5:5');
});

Deno.test('a forged callback is answered but does nothing', async () => {
  const h = harness();
  await handleUpdate(cb('drop:table'), h.deps);
  assertEquals(h.answered, ['cb1']);
  assertEquals(h.sent.length, 0);
  assertEquals(h.calls, []);
});

Deno.test('a reply to the date prompt checks availability', async () => {
  const h = harness();
  await handleUpdate(cb(`check:${ID}`), h.deps);
  const promptText = h.sent.at(0)?.reply.text ?? '';
  await handleUpdate(msg('15/01/2027', { reply_to_message: { text: promptText } }), h.deps);
  assertEquals(h.calls.at(-1), `avail:${ID}:2027-01-15`);
  assert(h.sent.at(-1)?.reply.text.includes('free on 15 Jan 2027'));
});

Deno.test('a bad date gets an explanation and no lookup', async () => {
  const h = harness();
  await handleUpdate(cb(`check:${ID}`), h.deps);
  const promptText = h.sent.at(0)?.reply.text ?? '';
  await handleUpdate(msg('someday', { reply_to_message: { text: promptText } }), h.deps);
  assert(!h.calls.some((c) => c.startsWith('avail:')));
  assertEquals(h.sent.at(-1)?.reply.forceReply?.placeholder, 'YYYY-MM-DD');
});

Deno.test('group chats are ignored', async () => {
  const h = harness();
  await handleUpdate(
    { update_id: 3, message: { message_id: 1, chat: { id: -100, type: 'group' }, text: '/roster' } },
    h.deps,
  );
  assertEquals(h.sent.length, 0);
});

Deno.test('a repo failure becomes a friendly message, not a crash', async () => {
  const h = harness({ search: () => Promise.reject(new Error('db down')) });
  await handleUpdate(msg('/roster afro'), h.deps);
  assert(h.sent.at(0)?.reply.text.includes('went wrong'));
  assert(!h.sent.at(0)?.reply.text.includes('db down'));
});

Deno.test('updates with nothing we handle are ignored', async () => {
  const h = harness();
  await handleUpdate({ update_id: 9 }, h.deps);
  await handleUpdate(msg(''), h.deps);
  assertEquals(h.sent.length, 0);
});

Deno.test('a failed callback answer still sends the reply', async () => {
  const h = harness();
  const deps = {
    ...h.deps,
    messenger: { ...h.deps.messenger, answerCallback: () => Promise.reject(new Error('query too old')) },
  };
  await handleUpdate(cb(`rider:${ID}`), deps);
  assert(h.sent.at(0)?.reply.text.includes('2x CDJ-3000'));
});
