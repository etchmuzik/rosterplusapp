import { assert, assertEquals } from '@std/assert';
import {
  datePrompt,
  escapeHtml,
  formatArtistCard,
  formatAvailability,
  formatRider,
  formatRoster,
  parseCallback,
  parseCommand,
  parseDate,
  parseDatePromptRef,
  parseStartPayload,
  profileUrl,
  sanitizeSearch,
} from './logic.ts';
import type { Artist } from './types.ts';

const ID = 'b3c1d2e4-5f60-4a7b-8c9d-0e1f2a3b4c5d';
const artist = (over: Partial<Artist> = {}): Artist => ({
  id: ID,
  handle: 'test-artist',
  stage_name: 'Test Artist',
  genre: ['Afro House', 'Melodic'],
  cities_active: ['Dubai', 'Cairo'],
  verified: true,
  tech_rider: [
    { category: 'DJ Equipment', item: '2x CDJ-3000' },
    { category: 'DJ Equipment', item: '1x DJM-A9' },
    { category: 'Hospitality', item: 'Still water' },
  ],
  rider_url: null,
  ...over,
});
const TODAY = new Date('2026-12-03T10:00:00Z');

Deno.test('escapeHtml escapes the characters Telegram HTML mode needs', () => {
  assertEquals(escapeHtml('<b>A & "B"</b>'), '&lt;b&gt;A &amp; &quot;B&quot;&lt;/b&gt;');
});

Deno.test('parseCommand reads command, bot suffix and args', () => {
  assertEquals(parseCommand('/start artist_layla'), { command: 'start', args: 'artist_layla' });
  assertEquals(parseCommand('/roster@RostrPlusBot afro house'), { command: 'roster', args: 'afro house' });
  assertEquals(parseCommand('/HELP'), { command: 'help', args: '' });
  assertEquals(parseCommand('hello'), null);
  assertEquals(parseCommand(''), null);
});

Deno.test('parseStartPayload accepts artist_<handle> only', () => {
  assertEquals(parseStartPayload('artist_layla-noor'), { kind: 'artist', handle: 'layla-noor' });
  assertEquals(parseStartPayload('artist_Layla-Noor'), { kind: 'artist', handle: 'layla-noor' });
  assertEquals(parseStartPayload(''), null);
  assertEquals(parseStartPayload('artist_'), null);
  assertEquals(parseStartPayload('artist_bad%handle'), null);
  assertEquals(parseStartPayload('promo_x'), null);
  assertEquals(parseStartPayload(`artist_${'a'.repeat(61)}`), null);
});

Deno.test('sanitizeSearch strips filter syntax and caps length', () => {
  assertEquals(sanitizeSearch('  Afro   House '), 'Afro House');
  assertEquals(sanitizeSearch('a,b.c(d)*%_'), 'a b c d');
  assertEquals(sanitizeSearch('عمرو دياب'), 'عمرو دياب');
  assertEquals(sanitizeSearch('x'.repeat(50)).length, 30);
  assertEquals(sanitizeSearch('!!!'), '');
});

Deno.test('parseDate accepts ISO and day-first formats', () => {
  assertEquals(parseDate('2027-01-15', TODAY), { ok: true, date: '2027-01-15' });
  assertEquals(parseDate('15/01/2027', TODAY), { ok: true, date: '2027-01-15' });
  assertEquals(parseDate('15.1.2027', TODAY), { ok: true, date: '2027-01-15' });
  assertEquals(parseDate(' 3-12-2026 ', TODAY), { ok: true, date: '2026-12-03' });
});

Deno.test('parseDate rejects junk, impossible, past and far-future dates', () => {
  assertEquals(parseDate('tomorrow', TODAY).ok, false);
  assertEquals(parseDate('2027-02-30', TODAY).ok, false);
  assertEquals(parseDate('31/04/2027', TODAY).ok, false);
  assertEquals(parseDate('2026-12-02', TODAY).ok, false);
  assertEquals(parseDate('2029-01-01', TODAY).ok, false);
});

Deno.test('profileUrl prefers the handle link', () => {
  assertEquals(profileUrl(artist()), 'https://rosterplus.io/a/test-artist');
  assertEquals(profileUrl(artist({ handle: null })), `https://rosterplus.io/profile.html?id=${ID}`);
});

Deno.test('formatArtistCard shows name, genres, cities and never a fee', () => {
  const reply = formatArtistCard(artist({ stage_name: 'A <b>' }));
  assert(reply.text.includes('A &lt;b&gt;'));
  assert(reply.text.includes('Afro House, Melodic'));
  assert(reply.text.includes('Dubai, Cairo'));
  assert(!/fee|AED|EUR/i.test(reply.text));
  const flat = (reply.buttons ?? []).flat();
  assertEquals(flat.find((b) => b.callbackData === `check:${ID}`)?.text, 'Check a date');
  assertEquals(flat.find((b) => b.callbackData === `rider:${ID}`)?.text, 'Get rider');
  assertEquals(flat.find((b) => b.url)?.url, 'https://rosterplus.io/a/test-artist');
});

Deno.test('formatRider groups items by category', () => {
  const text = formatRider(artist()).text;
  assert(text.indexOf('DJ Equipment') < text.indexOf('2x CDJ-3000'));
  assert(text.includes('1x DJM-A9'));
  assertEquals(text.split('DJ Equipment').length - 1, 1);
});

Deno.test('formatRider handles a missing or malformed rider', () => {
  assert(formatRider(artist({ tech_rider: null })).text.includes('No technical rider'));
  assert(formatRider(artist({ tech_rider: 'oops' })).text.includes('No technical rider'));
  assert(formatRider(artist({ tech_rider: [{ nope: 1 }] })).text.includes('No technical rider'));
  const withUrl = formatRider(artist({ tech_rider: null, rider_url: 'https://x.test/r.pdf' }));
  assert(withUrl.text.includes('https://x.test/r.pdf'));
});

Deno.test('formatRider ignores a non-https rider_url', () => {
  const text = formatRider(artist({ tech_rider: null, rider_url: 'javascript:alert(1)' })).text;
  assert(!text.includes('javascript'));
});

Deno.test('formatAvailability says free or not available with reason', () => {
  const free = formatAvailability(artist(), '2027-01-15', { available: true, reason: null });
  assert(free.text.includes('free on 15 Jan 2027'));
  const busy = formatAvailability(artist(), '2027-01-15', { available: false, reason: 'Booked <x>' });
  assert(busy.text.includes('not available on 15 Jan 2027'));
  assert(busy.text.includes('Booked &lt;x&gt;'));
});

Deno.test('formatRoster lists artists with card buttons and a More button', () => {
  const page = formatRoster([artist()], 'afro', 0, true);
  const flat = (page.buttons ?? []).flat();
  assertEquals(flat.at(0)?.callbackData, `card:${ID}`);
  const more = flat.find((b) => b.text === 'More');
  assertEquals(more?.callbackData, 'more:5:afro');
  for (const b of flat) {
    if (b.callbackData) assert(new TextEncoder().encode(b.callbackData).length <= 64);
  }
  assert(formatRoster([], 'zzz', 0, false).text.includes('No artists'));
});

Deno.test('datePrompt round-trips the artist id through the reply', () => {
  const prompt = datePrompt(artist());
  assertEquals(prompt.forceReply?.placeholder, 'YYYY-MM-DD');
  assertEquals(parseDatePromptRef(prompt.text), ID);
  assertEquals(parseDatePromptRef('some other message'), null);
});

Deno.test('parseCallback validates every shape', () => {
  assertEquals(parseCallback(`card:${ID}`), { kind: 'card', artistId: ID });
  assertEquals(parseCallback(`rider:${ID}`), { kind: 'rider', artistId: ID });
  assertEquals(parseCallback(`check:${ID}`), { kind: 'check', artistId: ID });
  assertEquals(parseCallback('more:10:afro house'), { kind: 'more', offset: 10, query: 'afro house' });
  assertEquals(parseCallback('card:not-a-uuid'), null);
  assertEquals(parseCallback('more:-5:x'), null);
  assertEquals(parseCallback('delete:everything'), null);
  assertEquals(parseCallback(undefined), null);
});
