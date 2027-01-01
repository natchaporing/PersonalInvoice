import "server-only";
import { getProfile } from "@/lib/data/documents";
import { type DocType, DOC_TYPES, isAdjustment, plainType, isReceipt, sellerSnapshot, todayBangkok } from "@/lib/domain/documents";
import type { Lang } from "@/lib/document-view";
import type { Tables } from "@/lib/supabase/database.types";
import type { requireUser } from "@/lib/supabase/server";
import type { EditorLine, EditorValue } from "./editor";

type Supa = Awaited<ReturnType<typeof requireUser>>["supabase"];

const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const toLines = (rows: Tables<"document_lines">[]): EditorLine[] =>
  [...rows]
    .sort((a, b) => a.position - b.position)
    .map((l) => ({
      key: l.id,
      productCode: l.product_code ?? "",
      discount: l.discount ? (l.discount / 100).toFixed(2) : "",
      vatBps: l.vat_bps,
      descriptionTh: l.description_th,
      descriptionEn: l.description_en ?? "",
      qty: String(l.qty_milli / 1000),
      unit: l.unit,
      price: (l.unit_price / 100).toFixed(2),
    }));

export function valueFromDocument(doc: Tables<"documents">, lines: Tables<"document_lines">[]): EditorValue {
  return {
    type: doc.doc_type,
    customerId: doc.customer_id ?? "",
    issueDate: doc.issue_date,
    dueDate: doc.due_date ?? "",
    validUntil: doc.valid_until ?? "",
    replyBy: doc.reply_by ?? "",
    showProductCode: doc.show_product_code,
    showUnit: doc.show_unit,
    signerId: doc.signer_id ?? "",
    approverId: doc.approver_id ?? "",
    lang: doc.lang as Lang,
    pricesIncludeVat: doc.prices_include_vat,
    whtBps: doc.wht_bps,
    discount: doc.discount ? (doc.discount / 100).toFixed(2) : "0",
    notes: doc.notes ?? "",
    refDocumentId: doc.ref_document_id ?? "",
    reason: doc.reason ?? "",
    lines: toLines(lines),
  };
}

/** The same document for a business that is not VAT-registered: never a tax document, no VAT. */
export const withoutVat = (v: EditorValue): EditorValue => ({
  ...v, type: plainType(v.type), pricesIncludeVat: false, refDocumentId: "", reason: "", lines: v.lines.map((l) => ({ ...l, vatBps: 0 })),
});

/** Everything the editor needs besides the value itself. */
export async function editorContext(supabase: Supa, ownerId: string) {
  const [customers, items, profile, refs, signatories] = await Promise.all([
    supabase.from("customers").select("*").order("name_th"),
    supabase.from("items").select("*").order("name_th"),
    getProfile(supabase, ownerId),
    supabase
      .from("documents")
      .select("id, number, doc_type, customer_id, issue_date")
      .in("status", ["issued", "paid"])
      .order("issue_date", { ascending: false })
      .limit(300),
    supabase.from("signatories").select("*").order("name_th"),
  ]);
  return {
    customers: customers.data ?? [],
    items: items.data ?? [],
    seller: profile ? sellerSnapshot(profile) : null,
    vatRegistered: profile?.vat_registered ?? true,
    vatBps: profile?.default_vat_bps ?? 700,
    refs: refs.data ?? [],
    signatories: signatories.data ?? [],
  };
}

/** Initial value for a new document, optionally from ?type=, ?ref= (adjust an original) or ?copy= (duplicate). */
export async function initialValue(supabase: Supa, sp: Record<string, string | string[] | undefined>): Promise<EditorValue> {
  const today = todayBangkok();
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const requested = str("type");
  const type: DocType = DOC_TYPES.includes(requested as DocType) ? (requested as DocType) : "quotation";
  // Language and signers carry over from the last document, so they rarely need setting.
  const { data: last } = await supabase.from("documents").select("lang, signer_id, approver_id").order("created_at", { ascending: false }).limit(1).maybeSingle();
  const blank: EditorValue = {
    type,
    customerId: str("customer") ?? "",
    issueDate: today,
    // Both are set whatever the type, so switching type keeps a sensible date; the editor saves only the one that applies.
    dueDate: isAdjustment(type) ? "" : addDays(today, 30),
    validUntil: addDays(today, 30),
    replyBy: "",
    showProductCode: false,
    showUnit: true,
    signerId: last?.signer_id ?? "",
    approverId: last?.approver_id ?? "",
    lang: (last?.lang as Lang | undefined) ?? "bilingual",
    pricesIncludeVat: false,
    whtBps: 0,
    discount: "0",
    notes: "",
    refDocumentId: "",
    reason: "",
    lines: [{ key: "l1", productCode: "", discount: "", vatBps: 700, descriptionTh: "", descriptionEn: "", qty: "1", unit: "", price: "" }],
  };

  const sourceId = str("ref") ?? str("copy");
  if (!sourceId) return blank;
  const [{ data: src }, { data: srcLines }] = await Promise.all([
    supabase.from("documents").select("*").eq("id", sourceId).maybeSingle(),
    supabase.from("document_lines").select("*").eq("document_id", sourceId),
  ]);
  if (!src) return blank;
  const fromSrc = valueFromDocument(src, srcLines ?? []);
  if (str("ref")) {
    return { ...fromSrc, type, issueDate: today, dueDate: "", refDocumentId: src.id, reason: "", notes: "", discount: "0" };
  }
  return {
    ...fromSrc,
    issueDate: today,
    dueDate: fromSrc.dueDate || src.doc_type === "quotation" || isReceipt(src.doc_type) ? addDays(today, 30) : "",
    validUntil: fromSrc.validUntil || src.doc_type !== "quotation" ? addDays(today, 30) : "",
    replyBy: "",
    refDocumentId: "",
    reason: "",
  };
}
