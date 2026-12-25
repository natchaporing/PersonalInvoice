import { mcpEnabled } from "@/lib/mcp/crypto";
import { corsPreflight, json, protectedResourceMetadata, publicOrigin } from "@/lib/mcp/oauth";

// Also answers /.well-known/oauth-protected-resource/api/mcp (RFC 9728 path-suffixed form).
export function GET(req: Request) {
  if (!mcpEnabled()) return json({ error: "not_found" }, 404);
  return json(protectedResourceMetadata(publicOrigin(req)));
}
export const OPTIONS = corsPreflight;
