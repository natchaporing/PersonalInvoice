import { mcpEnabled } from "@/lib/mcp/crypto";
import { corsPreflight, json, publicOrigin, resourceMetadataUrl } from "@/lib/mcp/oauth";
import { handleMessage, type RpcMessage } from "@/lib/mcp/protocol";
import { contextForToken } from "@/lib/mcp/session";

export const dynamic = "force-dynamic";

function unauthorized(req: Request, description = "Sign in to Tra to connect") {
  return json({ error: "invalid_token", error_description: description }, 401, {
    "www-authenticate": `Bearer resource_metadata="${resourceMetadataUrl(publicOrigin(req))}", error="invalid_token", error_description="${description}"`,
  });
}

export async function POST(req: Request) {
  if (!mcpEnabled()) return json({ error: "The MCP connector is not switched on for this server" }, 404);
  const auth = req.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim();
  if (!token) return unauthorized(req);
  const ctx = await contextForToken(token);
  if (!ctx) return unauthorized(req, "The access token is invalid or expired");

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  const origin = publicOrigin(req);
  const messages = (Array.isArray(body) ? body : [body]) as RpcMessage[];

  // Traffic data the Computer Crime Act asks to keep, as for visits to the app.
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? req.headers.get("x-real-ip") ?? "";
  const calls = messages.filter((m) => m?.method === "tools/call").map((m) => String(m.params?.name ?? ""));
  if (calls.length) {
    await ctx.supabase
      .rpc("log_access", { p_ip: ip, p_method: "MCP", p_path: `/api/mcp ${calls.join(",")}`, p_user_agent: `${ctx.client} · ${req.headers.get("user-agent") ?? ""}`.slice(0, 500) })
      .then(({ error }) => error && console.error("access log", error.message), (e) => console.error("access log", e));
  }

  const responses = (await Promise.all(messages.map((m) => handleMessage({ ...ctx, origin }, m)))).filter((r) => r !== null);
  if (!responses.length) return new Response(null, { status: 202, headers: { "access-control-allow-origin": "*" } });
  return json(Array.isArray(body) ? responses : responses[0]);
}

// Stateless server: no server-initiated stream, no sessions to end.
export function GET() {
  return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST, OPTIONS" } });
}
export function DELETE() {
  return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST, OPTIONS" } });
}
export const OPTIONS = corsPreflight;
