import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/i18n/format";
import { getLocale, getMessages } from "@/lib/i18n/server";
import { mcpEnabled } from "@/lib/mcp/crypto";
import { requireUser } from "@/lib/supabase/server";
import { CopyUrl, Disconnect } from "./connection-ui";

export async function generateMetadata() {
  return { title: `${(await getMessages()).mcp.tab} · Tra` };
}

async function origin() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "http"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
}

export default async function Connections() {
  if (!mcpEnabled()) notFound();
  const { supabase } = await requireUser();
  const [{ data: grants }, m, locale, base] = await Promise.all([supabase.rpc("mcp_my_grants"), getMessages(), getLocale(), origin()]);
  const day = (iso: string) => formatDate(iso.slice(0, 10), locale);

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{m.mcp.howTitle}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          <ol className="list-decimal space-y-1 pl-5">{m.mcp.how.map((s) => <li key={s}>{s}</li>)}</ol>
          <div className="grid gap-1.5">
            <div className="font-medium">{m.mcp.serverUrl}</div>
            <CopyUrl url={`${base}/api/mcp`} />
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{m.mcp.listTitle}</CardTitle>
          <CardDescription>{m.mcp.listNote}</CardDescription>
        </CardHeader>
        <CardContent>
          {!grants?.length ? (
            <p className="text-sm text-muted-foreground">{m.mcp.none}</p>
          ) : (
            <ul className="divide-y">
              {grants.map((g) => (
                <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="font-medium">{g.client}</div>
                    <div className="text-sm text-muted-foreground">
                      {m.mcp.connectedOn(day(g.created_at))} · {g.last_used_at ? m.mcp.lastUsed(day(g.last_used_at)) : m.mcp.neverUsed}
                    </div>
                  </div>
                  <Disconnect id={g.id} client={g.client} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
