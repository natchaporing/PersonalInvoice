import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Locale } from "@/lib/i18n/config";
import { docTypeLabel } from "@/lib/i18n/format";
import { messages } from "@/lib/i18n/messages";
import type { Database } from "@/lib/supabase/database.types";
import type { DocType } from "@/lib/domain/documents";
import { formatTHB } from "@/lib/thai/money";

type DB = SupabaseClient<Database>;

export interface ActivityEntry {
  id: number;
  at: string;
  action: string;
  via: string;
  text: string;
}

/** The activity log of one document, newest first, in words. */
export async function documentActivity(supabase: DB, documentId: string, locale: Locale, limit = 200): Promise<ActivityEntry[]> {
  const { data } = await supabase
    .from("audit_log")
    .select("id, at, action, detail, via")
    .eq("document_id", documentId)
    .order("at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  return (data ?? []).map((r) => ({ id: r.id, at: r.at, action: r.action, via: r.via, text: describe(r.action, r.detail, locale) }));
}

export function describe(action: string, detail: unknown, locale: Locale): string {
  const t = messages[locale].activity;
  const d = { ...((detail && typeof detail === "object" && !Array.isArray(detail) ? detail : {}) as Record<string, unknown>) };
  if (action === "delivered" && typeof d.via === "string") d.via = t.deliveredVia[d.via] ?? d.via;
  if (action === "status") {
    d.from = t.status[String(d.from)] ?? d.from;
    d.to = t.status[String(d.to)] ?? d.to;
  }
  const money = (v: unknown) => (typeof v === "number" ? formatTHB(v) : "—");
  const type = (v: unknown) => (typeof v === "string" ? docTypeLabel(v as DocType, locale) : "");
  const label = t.actions[action];
  return label ? label(d, money, type) : action;
}

export function formatActivityTime(at: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "th" ? "th-TH" : "en-GB", {
    timeZone: "Asia/Bangkok",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(at));
}
