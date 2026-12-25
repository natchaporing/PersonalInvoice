import "server-only";
import { anonClient } from "@/lib/mcp/session";

export interface AuthorizeRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scope: string | null;
}

export type Checked =
  | { ok: true; req: AuthorizeRequest }
  /** The client or redirect_uri can't be trusted: show the error here, never redirect. */
  | { ok: false; fatal: true }
  /** A valid client sent a bad request: tell it through its redirect_uri. */
  | { ok: false; fatal: false; redirect: string };

const get = (p: Record<string, string | string[] | undefined> | FormData, k: string) => {
  const v = p instanceof FormData ? p.get(k) : p[k];
  return typeof v === "string" && v ? v : null;
};

export function withParams(uri: string, params: Record<string, string | null>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
}

/** Validate an OAuth authorization request (from the query string, or the consent form's hidden fields). */
export async function checkAuthorizeRequest(p: Record<string, string | string[] | undefined> | FormData): Promise<Checked> {
  const clientId = get(p, "client_id"), redirectUri = get(p, "redirect_uri");
  if (!clientId || !redirectUri) return { ok: false, fatal: true };
  const { data } = await anonClient().rpc("mcp_client", { p_id: clientId });
  const client = data as { name: string; redirect_uris: string[] } | null;
  if (!client || !client.redirect_uris.includes(redirectUri)) return { ok: false, fatal: true };
  const state = get(p, "state");
  const challenge = get(p, "code_challenge");
  const bad = (description: string) => ({ ok: false as const, fatal: false as const, redirect: withParams(redirectUri, { error: "invalid_request", error_description: description, state }) });
  if (get(p, "response_type") !== "code") return { ok: false, fatal: false, redirect: withParams(redirectUri, { error: "unsupported_response_type", state }) };
  if (!challenge || !/^[A-Za-z0-9\-_]{43}$/.test(challenge)) return bad("code_challenge (S256) is required");
  if ((get(p, "code_challenge_method") ?? "plain") !== "S256") return bad("code_challenge_method must be S256");
  return { ok: true, req: { clientId, clientName: client.name, redirectUri, state, codeChallenge: challenge, scope: get(p, "scope") } };
}
