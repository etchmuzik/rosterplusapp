// Pure parsing + formatting for the ROSTR+ Telegram bot.
// No I/O and no runtime-specific APIs: safe to run on any JS host.

import type { Artist, Availability, Button, Reply } from './types.ts';

export const SITE_URL = 'https://rosterplus.io';
export const PAGE_SIZE = 5;
const MAX_SEARCH = 30;
const MAX_DAYS_AHEAD = 730;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HANDLE = /^[a-z0-9-]{1,60}$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function escapeHtml(s: string): string {
  return String(s ?? '').replace(/[&<>"]/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] ?? c
  ));
}

export interface Command {
  readonly command: string;
  readonly args: string;
}

export function parseCommand(text: string): Command | null {
  const m = /^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  return { command: m[1].toLowerCase(), args: (m[2] ?? '').trim() };
}

export type StartPayload = { readonly kind: 'artist'; readonly handle: string };

export function parseStartPayload(payload: string): StartPayload | null {
  const m = /^artist_(.+)$/.exec(payload.trim());
  if (!m) return null;
  const handle = m[1].toLowerCase();
  return HANDLE.test(handle) ? { kind: 'artist', handle } : null;
}

/** Letters (any script), digits, spaces and hyphens only, so the text is safe inside a PostgREST filter. */
export function sanitizeSearch(q: string): string {
  return q
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SEARCH)
    .trim();
}

export type DateResult =
  | { readonly ok: true; readonly date: string }
  | { readonly ok: false; readonly error: string };

const pad = (n: number) => String(n).padStart(2, '0');

function utcDay(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export function parseDate(input: string, today: Date): DateResult {
  const s = input.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  const dayFirst = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  const parts = iso
    ? { y: +iso[1], m: +iso[2], d: +iso[3] }
    : dayFirst
    ? { y: +dayFirst[3], m: +dayFirst[2], d: +dayFirst[1] }
    : null;
  if (!parts) return { ok: false, error: 'Send the date like 2027-01-15 or 15/01/2027.' };

  const t = Date.UTC(parts.y, parts.m - 1, parts.d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== parts.y || back.getUTCMonth() !== parts.m - 1 || back.getUTCDate() !== parts.d) {
    return { ok: false, error: "That date doesn't exist. Try again." };
  }
  const days = (t - utcDay(today)) / 864e5;
  if (days < 0) return { ok: false, error: 'That date has passed. Send a future date.' };
  if (days > MAX_DAYS_AHEAD) return { ok: false, error: 'Pick a date within the next two years.' };
  return { ok: true, date: `${parts.y}-${pad(parts.m)}-${pad(parts.d)}` };
}

export function humanDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return `${d} ${MONTHS.at(m - 1) ?? ''} ${y}`;
}

export function profileUrl(a: Artist): string {
  return a.handle
    ? `${SITE_URL}/a/${encodeURIComponent(a.handle)}`
    : `${SITE_URL}/profile.html?id=${encodeURIComponent(a.id)}`;
}

const list = (xs: readonly string[] | null) => (xs ?? []).filter(Boolean).join(', ');

export function formatArtistCard(a: Artist): Reply {
  const lines = [
    `<b>${escapeHtml(a.stage_name)}</b>${a.verified ? ' ✓' : ''}`,
    list(a.genre) && `Genres: ${escapeHtml(list(a.genre))}`,
    list(a.cities_active) && `Plays: ${escapeHtml(list(a.cities_active))}`,
  ].filter(Boolean);
  return {
    text: lines.join('\n'),
    buttons: [
      [
        { text: 'Check a date', callbackData: `check:${a.id}` },
        { text: 'Get rider', callbackData: `rider:${a.id}` },
      ],
      [{ text: 'Full profile', url: profileUrl(a) }],
    ],
  };
}

interface RiderItem {
  readonly category: string;
  readonly item: string;
}

function riderItems(raw: unknown): RiderItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((r): r is RiderItem =>
    !!r && typeof r === 'object' &&
    typeof (r as RiderItem).category === 'string' &&
    typeof (r as RiderItem).item === 'string'
  );
}

export function formatRider(a: Artist): Reply {
  const items = riderItems(a.tech_rider);
  const groups = items.reduce<Record<string, string[]>>((acc, r) => ({
    ...acc,
    [r.category]: [...(acc[r.category] ?? []), r.item],
  }), {});
  const body = Object.entries(groups).map(([cat, its]) =>
    `<b>${escapeHtml(cat)}</b>\n${its.map((i) => `• ${escapeHtml(i)}`).join('\n')}`
  );
  const url = a.rider_url && /^https:\/\//i.test(a.rider_url) ? a.rider_url : null;
  const head = `Technical rider: <b>${escapeHtml(a.stage_name)}</b>`;
  const parts = [
    head,
    body.length ? body.join('\n\n') : 'No technical rider on file yet.',
    url ? `Full rider: ${escapeHtml(url)}` : '',
  ].filter(Boolean);
  return { text: parts.join('\n\n'), buttons: [[{ text: 'Check a date', callbackData: `check:${a.id}` }]] };
}

export function formatAvailability(a: Artist, isoDate: string, r: Availability): Reply {
  const name = `<b>${escapeHtml(a.stage_name)}</b>`;
  const when = humanDate(isoDate);
  const text = r.available
    ? `${name} is free on ${when}.\n\nBooking requests from Telegram are coming soon. For now, book on ROSTR+.`
    : `${name} is not available on ${when}.${r.reason ? `\n${escapeHtml(r.reason)}` : ''}`;
  return {
    text,
    buttons: [
      [{ text: 'Check another date', callbackData: `check:${a.id}` }],
      [{ text: 'Open on ROSTR+', url: profileUrl(a) }],
    ],
  };
}

export function formatRoster(
  artists: readonly Artist[],
  query: string,
  offset: number,
  hasMore: boolean,
): Reply {
  if (artists.length === 0) {
    return {
      text: query ? `No artists match "${escapeHtml(query)}". Try a genre or another name.` : 'No artists found.',
    };
  }
  const rows: Button[][] = artists.map((a) => [{ text: a.stage_name, callbackData: `card:${a.id}` }]);
  const more = `more:${offset + PAGE_SIZE}:${query}`;
  const withMore = hasMore && new TextEncoder().encode(more).length <= 64
    ? [...rows, [{ text: 'More', callbackData: more }]]
    : rows;
  return { text: query ? `Artists matching "${escapeHtml(query)}":` : 'The roster:', buttons: withMore };
}

export function datePrompt(a: Artist): Reply {
  return {
    text: `Which date for <b>${escapeHtml(a.stage_name)}</b>? Reply with a date like 2027-01-15.\n\nref ${a.id}`,
    forceReply: { placeholder: 'YYYY-MM-DD' },
  };
}

export function parseDatePromptRef(text: string): string | null {
  const m = /\bref ([0-9a-f-]{36})\b/i.exec(text);
  return m && UUID.test(m[1]) ? m[1].toLowerCase() : null;
}

export type Callback =
  | { readonly kind: 'card' | 'rider' | 'check'; readonly artistId: string }
  | { readonly kind: 'more'; readonly offset: number; readonly query: string };

export function parseCallback(data: string | undefined): Callback | null {
  if (!data) return null;
  const idCb = /^(card|rider|check):(.+)$/.exec(data);
  if (idCb) {
    return UUID.test(idCb[2]) ? { kind: idCb[1] as 'card' | 'rider' | 'check', artistId: idCb[2].toLowerCase() } : null;
  }
  const more = /^more:(\d{1,4}):(.*)$/.exec(data);
  if (more) return { kind: 'more', offset: Number(more[1]), query: sanitizeSearch(more[2]) };
  return null;
}

export const WELCOME: Reply = {
  text: [
    '<b>ROSTR+ booking bot</b>',
    'Check which GCC artists are free on your date and get their rider.',
    '',
    'Send an artist name or a genre to search, or use /roster.',
  ].join('\n'),
};

export function helpReply(teamUrl: string | null): Reply {
  const text = [
    '/roster [name or genre]: search the roster',
    'Tap an artist for their card, rider and availability.',
    '/help: this message',
  ].join('\n');
  return teamUrl ? { text, buttons: [[{ text: 'Message the Beyond team', url: teamUrl }]] } : { text };
}

export const ERROR_REPLY: Reply = { text: 'Something went wrong on our side. Try again in a minute, or send /help.' };
