import { mcpEnabled, randomToken } from "@/lib/mcp/crypto";
import { corsPreflight, json, oauthError } from "@/lib/mcp/oauth";
import { anonClient } from "@/lib/mcp/session";

/** RFC 7591 dynamic client registration, for public clients (PKCE, no secret). */
export async function POST(req: Request) {
  if (!mcpEnabled()) return json({ error: "not_found" }, 404);
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return oauthError("invalid_client_metadata", "Body must be JSON");
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string") : [];
  if (!uris.length || uris.length > 10 || uris.some((u) => u.length > 2000)) return oauthError("invalid_redirect_uri", "Give 1 to 10 redirect_uris");
  const name = typeof body.client_name === "string" ? body.client_name.slice(0, 200) : "MCP client";
  const clientId = `tra_${randomToken()}`;
  const { error } = await anonClient().rpc("mcp_register_client", { p_id: clientId, p_name: name, p_redirect_uris: uris });
  if (error) return oauthError("invalid_redirect_uri", error.message);
  return json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
  );
}
export const OPTIONS = corsPreflight;
