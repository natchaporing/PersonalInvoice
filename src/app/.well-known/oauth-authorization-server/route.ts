import { mcpEnabled } from "@/lib/mcp/crypto";
import { authorizationServerMetadata, corsPreflight, json, publicOrigin } from "@/lib/mcp/oauth";

export function GET(req: Request) {
  if (!mcpEnabled()) return json({ error: "not_found" }, 404);
  return json(authorizationServerMetadata(publicOrigin(req)));
}
export const OPTIONS = corsPreflight;
