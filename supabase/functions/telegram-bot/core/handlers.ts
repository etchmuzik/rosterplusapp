// Routes one Telegram update to a reply. Stateless: everything it needs is
// in the update itself or behind the injected repo, so it runs the same on
// Supabase Edge Functions today and on Telegram Serverless later.

import {
  datePrompt,
  ERROR_REPLY,
  formatArtistCard,
  formatAvailability,
  formatRider,
  formatRoster,
  helpReply,
  PAGE_SIZE,
  parseCallback,
  parseCommand,
  parseDate,
  parseDatePromptRef,
  parseStartPayload,
  sanitizeSearch,
  WELCOME,
} from './logic.ts';
import type { Deps, Reply, TgCallbackQuery, TgMessage, TgUpdate } from './types.ts';

const NOT_FOUND: Reply = { text: "Sorry, I couldn't find that artist. Send a name or genre to search the roster." };

export async function handleUpdate(update: TgUpdate, deps: Deps): Promise<void> {
  if (update.callback_query) return await handleCallback(update.callback_query, deps);
  if (update.message) return await handleMessage(update.message, deps);
}

async function safely(chatId: number, deps: Deps, work: () => Promise<Reply | null>): Promise<void> {
  let reply: Reply | null;
  try {
    reply = await work();
  } catch (err) {
    console.error('telegram-bot: handler failed', { chatId, error: err instanceof Error ? err.message : String(err) });
    reply = ERROR_REPLY;
  }
  if (reply) await deps.messenger.send(chatId, reply);
}

async function handleMessage(msg: TgMessage, deps: Deps): Promise<void> {
  if (msg.chat.type !== 'private') return; // v1: private chats only
  const text = (msg.text ?? '').trim();
  if (!text) return;
  await safely(msg.chat.id, deps, () => replyToText(text, msg, deps));
}

async function replyToText(text: string, msg: TgMessage, deps: Deps): Promise<Reply | null> {
  const ref = msg.reply_to_message?.text ? parseDatePromptRef(msg.reply_to_message.text) : null;
  if (ref) return await answerDate(ref, text, deps);

  const cmd = parseCommand(text);
  if (!cmd) return await search(sanitizeSearch(text), 0, deps);

  switch (cmd.command) {
    case 'start': {
      const payload = parseStartPayload(cmd.args);
      if (!payload) return WELCOME;
      const artist = await deps.repo.findByHandle(payload.handle);
      return artist ? formatArtistCard(artist) : NOT_FOUND;
    }
    case 'roster':
      return await search(sanitizeSearch(cmd.args), 0, deps);
    case 'help':
      return helpReply(deps.config.teamUrl);
    default:
      return helpReply(deps.config.teamUrl);
  }
}

async function search(query: string, offset: number, deps: Deps): Promise<Reply> {
  const page = await deps.repo.search(query, offset, PAGE_SIZE);
  return formatRoster(page.artists, query, offset, page.hasMore);
}

async function answerDate(artistId: string, text: string, deps: Deps): Promise<Reply> {
  const artist = await deps.repo.findById(artistId);
  if (!artist) return NOT_FOUND;
  const parsed = parseDate(text, deps.today());
  if (!parsed.ok) return { ...datePrompt(artist), text: `${parsed.error}\n\n${datePrompt(artist).text}` };
  const result = await deps.repo.checkAvailability(artist.id, parsed.date);
  return formatAvailability(artist, parsed.date, result);
}

async function handleCallback(q: TgCallbackQuery, deps: Deps): Promise<void> {
  // Always answer, or the user's button spins until Telegram times out.
  // A failed answer (e.g. a stale button) must not block the real reply.
  await deps.messenger.answerCallback(q.id).catch((err) =>
    console.error('telegram-bot: answerCallback failed', { error: err instanceof Error ? err.message : String(err) })
  );
  const chatId = q.message?.chat.id;
  const cb = parseCallback(q.data);
  if (chatId === undefined || !cb) return;

  await safely(chatId, deps, async () => {
    if (cb.kind === 'more') return await search(cb.query, cb.offset, deps);
    const artist = await deps.repo.findById(cb.artistId);
    if (!artist) return NOT_FOUND;
    if (cb.kind === 'card') return formatArtistCard(artist);
    if (cb.kind === 'rider') return formatRider(artist);
    return datePrompt(artist);
  });
}
