// delete-account
//
// Self-service account deletion (App Store Guideline 5.1.1(v) — apps that
// offer account creation must offer account deletion). Called by the iOS
// Settings "Delete account" flow and the web settings.html danger zone.
//
// Flow: verify the caller's JWT → require a typed "DELETE" confirmation →
// scrub the user's PII, cancel their open bookings, soft-delete + scrub
// their artist row, anonymize their profile into a tombstone, purge
// storage + email-log PII, audit the event, then HARD-delete the auth
// user. Apple requires real deletion (not deactivation); we hard-delete
// the auth user while preserving counterparty business records
// (bookings/contracts/messages of OTHER users) pointing at a "Deleted
// user" tombstone.
//
// The tombstone is possible because `profiles_id_fkey` (profiles.id →
// auth.users ON DELETE CASCADE) was dropped in migration
// `account_deletion_tombstone` — otherwise deleting the auth user would
// cascade into profiles→artists deletion, which the NO ACTION FKs on
// bookings/messages/invitations/venues reject.
//
// Auth model mirrors admin-user-action/index.ts (Bearer → service-role
// getUser), but here the only valid target is the caller themselves.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

// Operator accounts are deleted only via the console, never self-service.
const ADMIN_ALLOWLIST = ['beyondtech.eg@gmail.com', 'h.saied@outlook.com'];

function log(level: 'info' | 'warn' | 'error', event: string, data: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, event, fn: 'delete-account', ...data }));
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    log('error', 'misconfigured');
    return json({ error: 'misconfigured' }, 500);
  }

  // 1. Verify the caller's JWT (the session token the SDK attaches).
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    log('warn', 'no_bearer');
    return json({ error: 'unauthorized' }, 401);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });

  const { data: authData, error: authErr } = await admin.auth.getUser(authHeader.replace('Bearer ', ''));
  if (authErr || !authData?.user) {
    log('warn', 'invalid_token');
    return json({ error: 'unauthorized' }, 401);
  }
  const userId = authData.user.id;
  const userEmail = (authData.user.email || '').toLowerCase();

  // 2. Server-side echo of the type-to-confirm. Defends against CSRF and
  //    accidental POSTs — the body must carry the exact word.
  let payload: { confirm?: string; source?: string };
  try { payload = await req.json(); } catch (_) { return json({ error: 'invalid_body' }, 400); }
  if (String(payload.confirm || '') !== 'DELETE') {
    log('warn', 'confirm_mismatch');
    return json({ error: 'confirm_mismatch' }, 400);
  }
  const source = typeof payload.source === 'string' ? payload.source.slice(0, 32) : 'unknown';

  // 3. Operator accounts are never self-deletable.
  if (userEmail && ADMIN_ALLOWLIST.includes(userEmail)) {
    log('warn', 'admin_account', { user: userId });
    return json({ error: 'admin_account' }, 403);
  }

  log('info', 'invoked', { user: userId, source });

  try {
    // Resolve the user's artist row id (if any) up front — needed both to
    // cancel artist-side bookings and to clear storage objects.
    const { data: artistRows } = await admin
      .from('artists')
      .select('id')
      .eq('profile_id', userId);
    const artistIds: string[] = (artistRows || []).map((r: { id: string }) => r.id);

    // 4. Cancel the user's OPEN bookings on both sides (courtesy to the
    //    counterparty). contracted/completed are business records — leave
    //    them. Valid statuses: inquiry|pending|confirmed|contracted|
    //    completed|cancelled.
    const openStatuses = ['inquiry', 'pending', 'confirmed'];
    await admin
      .from('bookings')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .in('status', openStatuses)
      .eq('promoter_id', userId);
    if (artistIds.length) {
      await admin
        .from('bookings')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .in('status', openStatuses)
        .in('artist_id', artistIds);
    }

    // 5. Soft-delete + scrub the artist row(s). They vanish from the
    //    directory/EPK (both clients filter deleted_at IS NULL). Keep
    //    stage_name + handle — they are the counterparty's booking record.
    if (artistIds.length) {
      await admin
        .from('artists')
        .update({
          deleted_at: new Date().toISOString(),
          status: 'inactive',
          social_links: {},
          tech_rider: null,
          rider_url: null,
          epk_url: null,
          epk_gallery: null,
          video_links: null,
          press_quotes: null,
          past_performances: null,
          blocked_dates: null,
          service_tags: null,
          featured_until: null,
        })
        .eq('profile_id', userId);
    }

    // 6. Tombstone the profile — the real PII deletion. The row survives
    //    (FK to auth.users dropped) so counterparty joins render
    //    "Deleted user" instead of breaking. Nulling email frees it for
    //    re-signup (the unique index is partial: WHERE email IS NOT NULL).
    await admin
      .from('profiles')
      .update({
        display_name: 'Deleted user',
        email: null,
        phone: null,
        company: null,
        bio: null,
        avatar_url: null,
        city: null,
        quick_replies: null,
        notification_prefs: { email: false, bookings: false, messages: false, contracts: false, payouts: false },
        deleted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId);
    // NB: `role` is intentionally NOT touched — the prevent_role_change
    // trigger raises on any role write, and the tombstone keeps its role
    // harmlessly.

    // 7. Purge the user's uploaded media (avatar + EPK gallery) from
    //    storage. Best-effort; failures here don't block the delete.
    try {
      const bucket = admin.storage.from('artist-media');
      const prefixes = [userId, ...artistIds];
      for (const prefix of prefixes) {
        const { data: objs } = await bucket.list(prefix);
        if (objs && objs.length) {
          await bucket.remove(objs.map((o: { name: string }) => `${prefix}/${o.name}`));
        }
      }
    } catch (e) {
      log('warn', 'storage_purge_failed', { err: String(e) });
    }

    // 8. Scrub PII from the email log.
    if (userEmail) {
      try {
        await admin.from('email_events').update({ to_email: 'deleted' }).ilike('to_email', userEmail);
      } catch (e) {
        log('warn', 'email_events_scrub_failed', { err: String(e) });
      }
    }

    // 9. Audit BEFORE the hard delete (actor_id flips to NULL via SET NULL
    //    once the auth user is gone — the meta keeps the trace).
    try {
      await admin.from('admin_audit_log').insert({
        actor_id: userId,
        actor_email: userEmail || null,
        action: 'user.self_delete',
        target_type: 'user',
        target_id: userId,
        before_value: { artist_ids: artistIds },
        after_value: { tombstoned: true },
        meta: { source },
      });
    } catch (e) {
      log('warn', 'audit_insert_failed', { err: String(e) });
    }

    // 10. Hard-delete the auth user. Apple-compliant real deletion;
    //     cascades auth.* internals + device_tokens + notifications +
    //     reviews. Steps 4-9 are idempotent, so a retry after a failure
    //     here is safe.
    const { error: delErr } = await admin.auth.admin.deleteUser(userId);
    if (delErr) {
      log('error', 'auth_delete_failed', { err: delErr.message });
      return json({ error: 'delete_failed', detail: delErr.message }, 500);
    }

    log('info', 'deleted', { user: userId, source });
    return json({ success: true });
  } catch (e) {
    log('error', 'unhandled', { err: String(e) });
    return json({ error: 'internal', detail: String(e) }, 500);
  }
});
