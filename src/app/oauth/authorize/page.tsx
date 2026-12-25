import { Check, X } from "lucide-react";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { getMessages } from "@/lib/i18n/server";
import { mcpEnabled } from "@/lib/mcp/crypto";
import { createClient } from "@/lib/supabase/server";
import { ConsentForm } from "./consent-form";
import { checkAuthorizeRequest } from "./request";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  return { title: `${(await getMessages()).mcp.eyebrow} · Tra`, robots: { index: false } };
}

const FIELDS = ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource"];

export default async function Authorize({ searchParams }: PageProps<"/oauth/authorize">) {
  const m = await getMessages();
  if (!mcpEnabled()) return <AuthShell eyebrow={m.mcp.eyebrow} title={m.mcp.badRequestTitle} subtitle={m.mcp.off}>{null}</AuthShell>;
  const params = await searchParams;
  const checked = await checkAuthorizeRequest(params);
  if (!checked.ok) {
    if (!checked.fatal) redirect(checked.redirect);
    return <AuthShell eyebrow={m.mcp.eyebrow} title={m.mcp.badRequestTitle} subtitle={m.mcp.badClient}>{null}</AuthShell>;
  }
  const { req } = checked;
  const hidden = Object.fromEntries(FIELDS.map((k) => [k, params[k]]).filter((e): e is [string, string] => typeof e[1] === "string"));
  // Prefill the email when the owner is already signed in to Tra in this browser.
  const { data } = await (await createClient()).auth.getUser();

  return (
    <AuthShell eyebrow={m.mcp.eyebrow} title={m.mcp.title(req.clientName)} subtitle={m.mcp.subtitle}>
      <div className="mt-5 grid gap-4 text-sm">
        <div>
          <div className="font-semibold">{m.mcp.canTitle}</div>
          <ul className="mt-1.5 grid gap-1">
            {m.mcp.can.map((t) => <li key={t} className="flex gap-2"><Check aria-hidden className="mt-0.5 size-4 shrink-0 text-cobalt" />{t}</li>)}
          </ul>
        </div>
        <div>
          <div className="font-semibold">{m.mcp.cannotTitle}</div>
          <ul className="mt-1.5 grid gap-1">
            {m.mcp.cannot.map((t) => <li key={t} className="flex gap-2"><X aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />{t}</li>)}
          </ul>
        </div>
        <p className="text-muted-foreground">{m.mcp.confirmNote} {m.mcp.redirectNote(new URL(req.redirectUri).host)}</p>
      </div>
      <ConsentForm hidden={hidden} email={data.user?.email} />
    </AuthShell>
  );
}
