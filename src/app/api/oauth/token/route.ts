import { mcpEnabled, randomToken, sha256 } from "@/lib/mcp/crypto";
import { ACCESS_TTL_SECONDS, corsPreflight, json, oauthError, SCOPE } from "@/lib/mcp/oauth";
import { anonClient } from "@/lib/mcp/session";

async function form(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return new URLSearchParams(Object.entries(body).filter(([, v]) => typeof v === "string") as [string, string][]);
  }
  return new URLSearchParams(await req.text());
}

const tokens = (access: string, refresh: string, scope: string | null) =>
  json({ access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_SECONDS, refresh_token: refresh, scope: scope ?? SCOPE });

/** OAuth 2.1 token endpoint: authorization_code (with PKCE S256) and refresh_token, public clients. */
export async function POST(req: Request) {
  if (!mcpEnabled()) return json({ error: "not_found" }, 404);
  const p = await form(req);
  const clientId = p.get("client_id");
  if (!clientId) return oauthError("invalid_client", "client_id is required", 401);
  const supabase = anonClient();
  const access = randomToken();
  const refresh = randomToken();

  if (p.get("grant_type") === "authorization_code") {
    const code = p.get("code"), verifier = p.get("code_verifier"), redirectUri = p.get("redirect_uri");
    if (!code || !verifier || !redirectUri) return oauthError("invalid_request", "code, code_verifier and redirect_uri are required");
    if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return oauthError("invalid_grant", "Malformed code_verifier");
    const { data, error } = await supabase.rpc("mcp_exchange_code", {
      p_code_hash: sha256(code), p_client_id: clientId, p_redirect_uri: redirectUri, p_challenge: sha256(verifier),
      p_access_hash: sha256(access), p_refresh_hash: sha256(refresh), p_ttl_seconds: ACCESS_TTL_SECONDS,
    });
    if (error) return oauthError("server_error", "Could not issue tokens", 500);
    if (!data) return oauthError("invalid_grant", "The code is invalid, expired or already used");
    return tokens(access, refresh, (data as { scope: string | null }).scope);
  }

  if (p.get("grant_type") === "refresh_token") {
    const old = p.get("refresh_token");
    if (!old) return oauthError("invalid_request", "refresh_token is required");
    const { data, error } = await supabase.rpc("mcp_refresh", {
      p_refresh_hash: sha256(old), p_client_id: clientId, p_access_hash: sha256(access), p_new_refresh_hash: sha256(refresh), p_ttl_seconds: ACCESS_TTL_SECONDS,
    });
    if (error) return oauthError("server_error", "Could not refresh tokens", 500);
    if (!data) return oauthError("invalid_grant", "The refresh token is invalid or was revoked");
    return tokens(access, refresh, (data as { scope: string | null }).scope);
  }

  return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token");
}
export const OPTIONS = corsPreflight;
