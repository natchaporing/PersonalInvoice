import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getProfile } from "@/lib/data/documents";
import { todayBangkok } from "@/lib/domain/documents";
import { receiptNotes } from "@/lib/domain/receipts";
import type { Database } from "@/lib/supabase/database.types";

type DB = SupabaseClient<Database>;

/**
 * Draft receipt for an issued invoice (a receipt/tax invoice, or a plain receipt when it carries no VAT): same lines and
 * totals, dated today (the VAT tax point for services), linked to the invoice. An invoice has one receipt: if there is one
 * already (draft or issued), that one comes back with created false.
 */
export async function writeReceiptDraft(
  supabase: DB, ownerId: string, invoiceId: string,
): Promise<{ id: string; created: boolean; quotationId: string | null } | { error: string }> {
  const { data: inv } = await supabase.from("documents").select("*").eq("id", invoiceId).eq("doc_type", "invoice").maybeSingle();
  if (!inv || (inv.status !== "issued" && inv.status !== "paid")) return { error: "Only an issued invoice can get a receipt/tax invoice." };

  const { data: existing } = await supabase.from("documents").select("id").eq("source_document_id", invoiceId).neq("status", "void").limit(1);
  if (existing?.length) return { id: existing[0].id, created: false, quotationId: inv.quotation_id };

  const profile = await getProfile(supabase, ownerId);
  if (inv.vat > 0 && profile && !profile.vat_registered)
    return { error: "This invoice charges VAT, but you are not VAT-registered. Void it and issue one without VAT." };

  const [{ data: lines }, { data: payments }] = await Promise.all([
    supabase.from("document_lines").select("*").eq("document_id", invoiceId).order("position"),
    supabase.from("payments").select("paid_on").eq("document_id", invoiceId).order("paid_on"),
  ]);
  const { data: doc, error } = await supabase
    .from("documents")
    .insert({
      doc_type: inv.vat > 0 ? "receipt_tax_invoice" : "receipt",
      customer_id: inv.customer_id,
      issue_date: todayBangkok(),
      due_date: null,
      lang: inv.lang,
      prices_include_vat: inv.prices_include_vat,
      vat_bps: inv.vat_bps,
      wht_bps: inv.wht_bps,
      discount: inv.discount,
      subtotal: inv.subtotal,
      taxable: inv.taxable,
      vat: inv.vat,
      total: inv.total,
      wht: inv.wht,
      net_receivable: inv.net_receivable,
      notes: receiptNotes(inv.number ?? "", (payments ?? []).map((p) => p.paid_on)),
      signer_id: inv.signer_id,
      approver_id: inv.approver_id,
      show_unit: inv.show_unit,
      show_product_code: inv.show_product_code,
      quotation_id: inv.quotation_id,
      installment_id: inv.installment_id,
      source_document_id: inv.id,
    })
    .select("id")
    .single();
  if (error) return { error: error.message };
  const ins = await supabase.from("document_lines").insert(
    (lines ?? []).map((l) => ({
      document_id: doc.id,
      position: l.position,
      description_th: l.description_th,
      description_en: l.description_en,
      qty_milli: l.qty_milli,
      unit: l.unit,
      unit_price: l.unit_price,
      discount: l.discount,
      vat_bps: l.vat_bps,
      product_code: l.product_code,
      amount: l.amount,
    })),
  );
  if (ins.error) {
    // Without its lines the draft is useless and would block a second try.
    await supabase.from("documents").delete().eq("id", doc.id).eq("status", "draft");
    return { error: ins.error.message };
  }
  return { id: doc.id, created: true, quotationId: inv.quotation_id };
}
