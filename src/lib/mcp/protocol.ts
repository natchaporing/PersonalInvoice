// Minimal MCP server over Streamable HTTP, stateless: every POST carries one JSON-RPC message (or a batch) and gets JSON back.
import "server-only";
import { callTool, toolList } from "./tools";
import type { McpContext } from "./session";

export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const LATEST_VERSION = SUPPORTED_VERSIONS[0];

const INSTRUCTIONS =
  "Tra is the owner's Thai tax-document app (quotations, invoices, tax invoices, receipts, credit/debit notes, commissions). " +
  "Amounts are in Thai baht. You can read data, create and update customers, and create, change or delete DRAFT documents; issuing a document (which gives it a legal number) " +
  "is done by the owner in Tra, so after creating a draft give them its url. Dates are YYYY-MM-DD, Bangkok time.";

export interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

type RpcResponse = { jsonrpc: "2.0"; id: string | number | null } & ({ result: unknown } | { error: { code: number; message: string } });

const ok = (id: RpcMessage["id"], result: unknown): RpcResponse => ({ jsonrpc: "2.0", id: id ?? null, result });
const fail = (id: RpcMessage["id"], code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** Handle one message. Notifications (no id) get no response. */
export async function handleMessage(ctx: McpContext & { origin: string }, msg: RpcMessage): Promise<RpcResponse | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(msg?.id, -32600, "Invalid Request");
  const isNotification = msg.id === undefined;
  if (isNotification) return null;
  switch (msg.method) {
    case "initialize": {
      const asked = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : LATEST_VERSION;
      return ok(msg.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : LATEST_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "tra", title: "Tra", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok(msg.id, {});
    case "tools/list":
      return ok(msg.id, { tools: toolList() });
    case "tools/call": {
      const name = msg.params?.name;
      if (typeof name !== "string") return fail(msg.id, -32602, "Missing tool name");
      const result = await callTool(ctx, name, msg.params?.arguments);
      return result ? ok(msg.id, result) : fail(msg.id, -32602, `Unknown tool: ${name}`);
    }
    case "resources/list":
      return ok(msg.id, { resources: [] });
    case "prompts/list":
      return ok(msg.id, { prompts: [] });
    default:
      return fail(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}
