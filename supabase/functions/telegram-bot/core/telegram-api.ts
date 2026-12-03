// Telegram Bot API over fetch. Standard Web APIs only.

import type { Button, Messenger, Reply } from './types.ts';

export interface TelegramOptions {
  readonly token: string;
  readonly fetch: typeof fetch;
  /** Override for tests or a future Telegram-hosted runtime. */
  readonly apiBase?: string;
}

const toInline = (b: Button) =>
  b.url ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.callbackData ?? '' };

function replyMarkup(reply: Reply): Record<string, unknown> | undefined {
  if (reply.forceReply) return { force_reply: true, input_field_placeholder: reply.forceReply.placeholder };
  if (reply.buttons?.length) return { inline_keyboard: reply.buttons.map((row) => row.map(toInline)) };
  return undefined;
}

export function createTelegramMessenger(opts: TelegramOptions): Messenger {
  const base = `${opts.apiBase ?? 'https://api.telegram.org'}/bot${opts.token}`;

  async function call(method: string, body: Record<string, unknown>): Promise<void> {
    const res = await opts.fetch(`${base}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const detail = await res.json().then((j) => (j as { description?: string }).description ?? '').catch(() => '');
      // The URL holds the token, so it never goes into the error.
      throw new Error(`Telegram ${method} failed: ${res.status} ${detail}`.trim());
    }
    await res.body?.cancel();
  }

  return {
    send: (chatId, reply) => {
      const markup = replyMarkup(reply);
      return call('sendMessage', {
        chat_id: chatId,
        text: reply.text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(markup ? { reply_markup: markup } : {}),
      });
    },
    answerCallback: (id) => call('answerCallbackQuery', { callback_query_id: id }),
  };
}
