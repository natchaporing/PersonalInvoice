import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/** A random URL-safe token (256 bits). */
export const randomToken = () => randomBytes(32).toString("base64url");

/** SHA-256, base64url: how tokens and codes are stored, and the PKCE S256 transform. */
export const sha256 = (s: string) => createHash("sha256").update(s).digest("base64url");

function key(): Buffer {
  const secret = process.env.MCP_SECRET;
  if (!secret || secret.length < 32) throw new Error("MCP_SECRET is not set (32+ characters)");
  return createHash("sha256").update(secret).digest();
}

/** The MCP connector is switched on only when the server has its encryption secret. */
export const mcpEnabled = () => (process.env.MCP_SECRET?.length ?? 0) >= 32;

/** AES-256-GCM: iv.tag.ciphertext, base64url. */
export function seal(value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString("base64url")).join(".");
}

export function unseal<T>(sealed: string): T {
  const [iv, tag, body] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString("utf8")) as T;
}
