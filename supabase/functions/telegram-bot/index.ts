// Supabase Edge Function adapter for the ROSTR+ Telegram bot.
// This file is the ONLY Supabase/Deno-specific code. Everything in ./core
// uses standard Web APIs so it can move to Telegram Serverless (or any
// other JS host) by swapping this file. See PORTING.md.
//
// Deploy with JWT verification OFF: Telegram cannot send a Supabase JWT.
// The function authenticates Telegram by the webhook secret header instead.
//   supabase functions deploy telegram-bot --no-verify-jwt

import { createBot } from './core/app.ts';

Deno.serve(createBot((name) => Deno.env.get(name)));
