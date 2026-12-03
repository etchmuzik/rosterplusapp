// Shared types for the ROSTR+ Telegram bot (week 1: read-only).
// Kept free of remote imports so the logic + handlers can be unit-tested
// with `deno test` and no network.

export interface Artist {
  readonly id: string;
  readonly handle: string | null;
  readonly stage_name: string;
  readonly genre: readonly string[] | null;
  readonly cities_active: readonly string[] | null;
  readonly verified: boolean | null;
  readonly tech_rider: unknown;
  readonly rider_url: string | null;
}

export interface Availability {
  readonly available: boolean;
  readonly reason: string | null;
}

export interface SearchPage {
  readonly artists: readonly Artist[];
  readonly hasMore: boolean;
}

/** Read-only data access. Week 1 runs it with the anon key, so RLS applies. */
export interface ArtistRepo {
  findByHandle(handle: string): Promise<Artist | null>;
  findById(id: string): Promise<Artist | null>;
  search(query: string, offset: number, limit: number): Promise<SearchPage>;
  checkAvailability(artistId: string, isoDate: string): Promise<Availability>;
}

export interface Button {
  readonly text: string;
  readonly callbackData?: string;
  readonly url?: string;
}

export interface Reply {
  readonly text: string;
  readonly buttons?: readonly (readonly Button[])[];
  readonly forceReply?: { readonly placeholder: string };
}

export interface Messenger {
  send(chatId: number, reply: Reply): Promise<void>;
  answerCallback(callbackQueryId: string): Promise<void>;
}

export interface BotConfig {
  /** Optional link to a human on the Beyond team, shown in /help. */
  readonly teamUrl: string | null;
}

export interface Deps {
  readonly repo: ArtistRepo;
  readonly messenger: Messenger;
  readonly config: BotConfig;
  readonly today: () => Date;
}

// Minimal slice of the Telegram Bot API Update object that we read.
export interface TgMessage {
  readonly message_id: number;
  readonly chat: { readonly id: number; readonly type: string };
  readonly text?: string;
  readonly reply_to_message?: { readonly text?: string };
}

export interface TgCallbackQuery {
  readonly id: string;
  readonly data?: string;
  readonly message?: { readonly chat: { readonly id: number } };
}

export interface TgUpdate {
  readonly update_id: number;
  readonly message?: TgMessage;
  readonly callback_query?: TgCallbackQuery;
}
