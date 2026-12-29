import "server-only";
import { createClient as createSupabase, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { supabaseEnv } from "@/lib/supabase/server";
import { seal, sha256, unseal } from "./crypto";

export type DB = SupabaseClient<Database>;

/** The Supabase session a grant acts with: its own session, signed in on the consent page, never the browser's. */
export interface StoredSession {
  access_token: string;
  refresh_token: string;
  expires_at: number; // seconds since epoch
}

/** A client without a session of its own (anon key), for the OAuth functions. */
export function anonClient(): DB {
  const { url, key } = supabaseEnv();
  return createSupabase<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}

/** A client that acts as the signed-in owner, so row-level security applies exactly as in the app. */
export function clientFor(accessToken: string): DB {
  const { url, key } = supabaseEnv();
  return createSupabase<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    // x-tra-via marks what this client writes as done through the connector in the activity log.
    global: { headers: { Authorization: `Bearer ${accessToken}`, "x-tra-via": "claude" } },
  });
}

export interface McpContext {
  supabase: DB;
  ownerId: string;
  grantId: string;
  client: string;
}

/** Resolve a bearer token to the owner's database client, refreshing the Supabase session when it is about to expire. */
export async function contextForToken(token: string): Promise<McpContext | null> {
  const anon = anonClient();
  const accessHash = sha256(token);
  const { data, error } = await anon.rpc("mcp_grant", { p_access_hash: accessHash });
  if (error || !data) return null;
  const g = data as { id: string; owner_id: string; session: string; client: string };
  let s: StoredSession;
  try {
    s = unseal<StoredSession>(g.session);
  } catch {
    return null;
  }
  if (s.expires_at - Date.now() / 1000 < 120) {
    const { data: refreshed, error: rErr } = await anon.auth.refreshSession({ refresh_token: s.refresh_token });
    if (rErr || !refreshed.session) return null;
    const r = refreshed.session;
    s = { access_token: r.access_token, refresh_token: r.refresh_token, expires_at: r.expires_at ?? Math.floor(Date.now() / 1000) + 3600 };
    await anon.rpc("mcp_save_session", { p_access_hash: accessHash, p_session: seal(s) });
  }
  return { supabase: clientFor(s.access_token), ownerId: g.owner_id, grantId: g.id, client: g.client };
}
