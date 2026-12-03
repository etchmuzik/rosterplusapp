// ROSTR+ data over plain PostgREST HTTP (no supabase-js), so the core has no
// runtime-specific imports. Uses the PUBLIC anon key: RLS applies, and the
// bot can read only what a logged-out visitor to rosterplus.io can read.

import type { Artist, ArtistRepo, Availability, SearchPage } from './types.ts';

export interface RestOptions {
  readonly url: string;
  readonly anonKey: string;
  readonly fetch: typeof fetch;
}

// Never select fee columns: the bot must not show prices in chat.
const COLUMNS = 'id,handle,stage_name,genre,cities_active,verified,tech_rider,rider_url';

const ROSTER_CAP = 500;
const normalize = (s: string) => s.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();

const strings = (v: unknown): readonly string[] | null =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;

function toArtist(row: unknown): Artist | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.stage_name !== 'string') return null;
  return {
    id: r.id,
    handle: typeof r.handle === 'string' ? r.handle : null,
    stage_name: r.stage_name,
    genre: strings(r.genre),
    cities_active: strings(r.cities_active),
    verified: typeof r.verified === 'boolean' ? r.verified : null,
    tech_rider: r.tech_rider ?? null,
    rider_url: typeof r.rider_url === 'string' ? r.rider_url : null,
  };
}

export function createRestArtistRepo(opts: RestOptions): ArtistRepo {
  const base = opts.url.replace(/\/+$/, '');
  const headers = {
    apikey: opts.anonKey,
    authorization: `Bearer ${opts.anonKey}`,
    'content-type': 'application/json',
  };

  async function request(path: string, init: RequestInit = {}): Promise<unknown> {
    const res = await opts.fetch(`${base}${path}`, { ...init, headers });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`ROSTR+ API ${res.status} on ${path.split('?')[0]}`);
    }
    return await res.json();
  }

  async function artists(filters: Record<string, string>): Promise<Artist[]> {
    const q = new URLSearchParams({ select: COLUMNS, status: 'eq.active', deleted_at: 'is.null', ...filters });
    const rows = await request(`/rest/v1/artists?${q}`);
    return (Array.isArray(rows) ? rows : []).map(toArtist).filter((a): a is Artist => a !== null);
  }

  return {
    async findByHandle(handle: string): Promise<Artist | null> {
      // handle is pre-validated to [a-z0-9-]: no ilike wildcards can get in.
      return (await artists({ handle: `ilike.${handle}`, limit: '1' })).at(0) ?? null;
    },

    async findById(id: string): Promise<Artist | null> {
      return (await artists({ id: `eq.${id}`, limit: '1' })).at(0) ?? null;
    },

    async search(query: string, offset: number, limit: number): Promise<SearchPage> {
      // Genre values are free text with mixed spelling ("House", "house",
      // "afro-house"), which PostgREST array filters can't match loosely.
      // The public roster is small, so match in memory. Past ~500 active
      // artists, replace this with a server-side search RPC.
      const roster = await artists({ order: 'stage_name.asc', limit: String(ROSTER_CAP) });
      const q = normalize(query);
      const hits = q
        ? roster.filter((a) => [a.stage_name, ...(a.genre ?? [])].some((s) => normalize(s).includes(q)))
        : roster;
      return { artists: hits.slice(offset, offset + limit), hasMore: hits.length > offset + limit };
    },

    async checkAvailability(artistId: string, isoDate: string): Promise<Availability> {
      const data = await request('/rest/v1/rpc/check_availability', {
        method: 'POST',
        body: JSON.stringify({ p_artist_id: artistId, p_event_date: isoDate }),
      });
      const row = (Array.isArray(data) ? data.at(0) : data) as Record<string, unknown> | undefined;
      if (!row || typeof row.available !== 'boolean') throw new Error('ROSTR+ API: unexpected availability shape');
      return { available: row.available, reason: typeof row.reason === 'string' ? row.reason : null };
    },
  };
}
