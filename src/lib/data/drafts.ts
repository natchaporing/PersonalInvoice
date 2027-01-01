import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getProfile } from "@/lib/data/documents";
import { type DocumentInput, isAdjustment, isTaxDocument, NOT_VAT_REGISTERED, totalsFor } from "@/lib/domain/documents";
import type { Database } from "@/lib/supabase/database.types";
import { lineAmount } from "@/lib/thai/money";

type DB = SupabaseClient<Database>;

/** Create (id null) or update a draft from validated input. Totals are always recomputed here from the lines. */
export async function writeDraft(supabase: DB, ownerId: string, id: string | null, input: DocumentInput): Promise<{ id: string } | { error: string }> {
  const profile = await getProfile(supabase, ownerId);
  const vatBps = profile?.default_vat_bps ?? 700;
  const t = totalsFor(input, vatBps);
  if (profile && !profile.vat_registered && (isTaxDocument(input.type) || t.vat > 0)) return { error: NOT_VAT_REGISTERED };

  if (isAdjustment(input.type) && input.refDocumentId) {
    const { data: ref } = await supabase.from("documents").select("status, doc_type").eq("id", input.refDocumentId).maybeSingle();
    if (!ref || ref.status === "draft" || ref.status === "void") return { error: "The original document must be issued and not void." };
  }

  const row = {
    doc_type: input.type,
    customer_id: input.customerId,
    issue_date: input.issueDate,
    due_date: input.dueDate ?? null,
    valid_until: input.validUntil ?? null,
    reply_by: input.replyBy ?? null,
    show_product_code: input.showProductCode,
    show_unit: input.showUnit,
    signer_id: input.signerId ?? null,
    approver_id: input.approverId ?? null,
    lang: input.lang,
    prices_include_vat: input.pricesIncludeVat,
    vat_bps: vatBps,
    wht_bps: input.whtBps,
    discount: t.discount,
    subtotal: t.subtotal,
    taxable: t.taxable,
    vat: t.vat,
    total: t.total,
    wht: t.wht,
    net_receivable: t.netReceivable,
    notes: input.notes ?? null,
    ref_document_id: isAdjustment(input.type) ? input.refDocumentId ?? null : null,
    reason: isAdjustment(input.type) ? input.reason ?? null : null,
  };

  let docId = id;
  if (docId) {
    const { error } = await supabase.from("documents").update(row).eq("id", docId).eq("status", "draft");
    if (error) return { error: error.message };
    const del = await supabase.from("document_lines").delete().eq("document_id", docId);
    if (del.error) return { error: del.error.message };
  } else {
    const { data, error } = await supabase.from("documents").insert(row).select("id").single();
    if (error) return { error: error.message };
    docId = data.id;
  }

  const lines = input.lines.map((l, i) => ({
    document_id: docId!,
    position: i + 1,
    description_th: l.descriptionTh,
    description_en: l.descriptionEn ?? null,
    qty_milli: l.qtyMilli,
    unit: l.unit,
    unit_price: l.unitPrice,
    product_code: l.productCode ?? null,
    discount: Math.min(l.discount, lineAmount(l)),
    vat_bps: l.vatBps,
    amount: lineAmount(l) - Math.min(l.discount, lineAmount(l)),
  }));
  const ins = await supabase.from("document_lines").insert(lines);
  if (ins.error) return { error: ins.error.message };
  return { id: docId! };
}
