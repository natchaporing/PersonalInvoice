import "server-only";
import { z } from "zod";
import { taxDocsForMonth } from "@/app/(app)/tax/data";
import { unpaidCommissions } from "@/app/(app)/payees/unpaid";
import { getDocumentBundle, getProfile, paidAmount } from "@/lib/data/documents";
import { documentActivity } from "@/lib/data/activity";
import { writeDraft } from "@/lib/data/drafts";
import { writeReceiptDraft } from "@/lib/data/receipts";
import { DOC_TYPE_LABEL, DOC_TYPES, type DocType, DocumentInput, isAdjustment, isPayable, todayBangkok } from "@/lib/domain/documents";
import { pp30Deadlines, salesTaxReport, vatSummary } from "@/lib/domain/reports";
import { lineAmount, thbToSatang } from "@/lib/thai/money";
import type { McpContext } from "./session";
import type { Database } from "@/lib/supabase/database.types";

/** Satang → baht, as a number with two decimals. */
const baht = (satang: number) => Math.round(satang) / 100;

/** Strip characters that have meaning in a PostgREST `or` filter. */
const safeLike = (q: string) => q.replace(/[%*,().:"\\]/g, " ").trim();

const docTypeEnum = z.enum(DOC_TYPES as [DocType, ...DocType[]]);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export interface ToolResult {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

interface Tool<S extends z.ZodType> {
  name: string;
  title: string;
  description: string;
  input: S;
  readOnly: boolean;
  destructive?: boolean;
  run: (ctx: McpContext & { origin: string }, args: z.infer<S>) => Promise<Record<string, unknown>>;
}

const tool = <S extends z.ZodType>(t: Tool<S>) => t as unknown as Tool<z.ZodType>;

class ToolError extends Error {}

const docUrl = (origin: string, id: string) => `${origin}/documents/${id}`;

/* ------------------------------------------------------------------ tools */

const getBusinessProfile = tool({
  name: "get_business_profile",
  title: "Business profile",
  description:
    "The seller's own details as printed on documents (name, tax ID, branch, address, VAT registration, default VAT rate), " +
    "and the signers and approvers that can be put on a document.",
  input: z.object({}),
  readOnly: true,
  async run({ supabase, ownerId }) {
    const [p, { data: signers }] = await Promise.all([
      getProfile(supabase, ownerId),
      supabase.from("signatories").select("id, name_th, name_en, title_th, title_en").order("created_at"),
    ]);
    if (!p) return { profile: null, note: "The business profile has not been filled in yet (Settings in Tra)." };
    return {
      profile: {
        name_th: p.name_th, name_en: p.name_en, tax_id: p.tax_id, branch_code: p.branch_code,
        address_th: p.address_th, address_en: p.address_en, phone: p.phone, email: p.email,
        vat_registered: p.vat_registered, default_vat_percent: p.default_vat_bps / 100,
        bank: p.bank_name_th ? { bank: p.bank_name_th, account_name: p.bank_account_name, account_number: p.bank_account_number } : null,
        promptpay: p.promptpay_id,
      },
      signatories: signers ?? [],
    };
  },
});

const searchCustomers = tool({
  name: "search_customers",
  title: "Search customers",
  description: "Find customers by name (Thai or English) or tax ID. Leave query empty to list the most recent ones. Use the id when creating a document.",
  input: z.object({
    query: z.string().max(100).optional().describe("Part of the name or tax ID"),
    limit: z.number().int().min(1).max(100).default(20),
  }),
  readOnly: true,
  async run({ supabase }, { query, limit }) {
    let q = supabase.from("customers").select("*").order("created_at", { ascending: false }).limit(limit);
    const term = query ? safeLike(query) : "";
    if (term) q = q.or(`name_th.ilike.*${term}*,name_en.ilike.*${term}*,tax_id.ilike.*${term.replace(/\D/g, "") || term}*`);
    const { data, error } = await q;
    if (error) throw new ToolError(error.message);
    return {
      customers: (data ?? []).map((c) => ({
        id: c.id, name_th: c.name_th, name_en: c.name_en, tax_id: c.tax_id, branch_code: c.branch_code,
        is_juristic: c.is_juristic, address_th: c.address_th, address_en: c.address_en,
        email: c.email, phone: c.phone, remark: c.remark,
      })),
    };
  },
});

const createCustomer = tool({
  name: "create_customer",
  title: "Create customer",
  description:
    "Add a customer. Tax invoices need the buyer's 13-digit tax ID and address (Revenue Code s.86/4), so include them when known. " +
    "Search first to avoid duplicates.",
  input: z.object({
    name_th: z.string().trim().min(1).max(200).describe("Name as it should appear on documents (Thai, or the official name)"),
    name_en: z.string().trim().max(200).optional(),
    tax_id: z.string().transform((v) => v.replace(/[\s-]/g, "")).pipe(z.string().regex(/^\d{13}$/, "Tax ID must be 13 digits")).optional(),
    branch_code: z.string().regex(/^\d{1,5}$/).transform((v) => v.padStart(5, "0")).default("00000").describe("00000 = head office"),
    is_juristic: z.boolean().default(true).describe("true for a company (PND 53), false for an individual (PND 3)"),
    address_th: z.string().trim().max(500).optional(),
    address_en: z.string().trim().max(500).optional(),
    email: z.string().trim().max(200).optional(),
    phone: z.string().trim().max(50).optional(),
    remark: z.string().trim().max(2000).optional().describe("Private note (contact channel, exceptions); never printed"),
  }),
  readOnly: false,
  async run({ supabase }, args) {
    const { data, error } = await supabase.from("customers").insert(args).select("id, name_th").single();
    if (error) throw new ToolError(error.message);
    return { created: data };
  },
});

const updateCustomer = tool({
  name: "update_customer",
  title: "Update customer",
  description:
    "Change a customer's details: give its id (from search_customers) and only the fields to change; the rest stays as it is. " +
    "Pass null to clear an optional field. Drafts pick up the change; issued documents keep the details printed on them.",
  input: z.object({
    id: z.string().uuid(),
    name_th: z.string().trim().min(1).max(200).optional().describe("Name as it should appear on documents"),
    name_en: z.string().trim().max(200).nullable().optional(),
    tax_id: z.string().transform((v) => v.replace(/[\s-]/g, "")).pipe(z.string().regex(/^\d{13}$/, "Tax ID must be 13 digits")).nullable().optional(),
    branch_code: z.string().regex(/^\d{1,5}$/).transform((v) => v.padStart(5, "0")).optional().describe("00000 = head office"),
    is_juristic: z.boolean().optional().describe("true for a company (PND 53), false for an individual (PND 3)"),
    address_th: z.string().trim().max(500).nullable().optional(),
    address_en: z.string().trim().max(500).nullable().optional(),
    email: z.string().trim().max(200).nullable().optional(),
    phone: z.string().trim().max(50).nullable().optional(),
    remark: z.string().trim().max(2000).nullable().optional().describe("Private note; never printed"),
  }),
  readOnly: false,
  async run({ supabase }, { id, ...changes }) {
    const patch = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) as Database["public"]["Tables"]["customers"]["Update"];
    if (!Object.keys(patch).length) throw new ToolError("Nothing to change; give at least one field.");
    const { data, error } = await supabase.from("customers").update(patch).eq("id", id).select("*").maybeSingle();
    if (error) throw new ToolError(error.message);
    if (!data) throw new ToolError("Customer not found; use search_customers for the id.");
    return {
      updated: {
        id: data.id, name_th: data.name_th, name_en: data.name_en, tax_id: data.tax_id, branch_code: data.branch_code,
        is_juristic: data.is_juristic, address_th: data.address_th, address_en: data.address_en,
        email: data.email, phone: data.phone, remark: data.remark,
      },
      changed: Object.keys(patch),
    };
  },
});

const listItems = tool({
  name: "list_items",
  title: "Product and service catalogue",
  description: "Saved products and services with their unit, price and default VAT/withholding, to reuse on document lines.",
  input: z.object({ query: z.string().max(100).optional() }),
  readOnly: true,
  async run({ supabase }, { query }) {
    let q = supabase.from("items").select("*").order("name_th").limit(200);
    const term = query ? safeLike(query) : "";
    if (term) q = q.or(`name_th.ilike.*${term}*,name_en.ilike.*${term}*,code.ilike.*${term}*`);
    const { data, error } = await q;
    if (error) throw new ToolError(error.message);
    return {
      items: (data ?? []).map((i) => ({
        id: i.id, code: i.code, name_th: i.name_th, name_en: i.name_en, unit: i.unit, unit_price: baht(i.unit_price),
        vat_percent: i.default_vat_bps / 100, wht_percent: i.default_wht_bps / 100,
      })),
    };
  },
});

const listDocuments = tool({
  name: "list_documents",
  title: "List documents",
  description:
    "Quotations, invoices, tax invoices, receipts and credit/debit notes, newest first. Amounts are in baht. " +
    "unpaid_only lists issued invoices/tax invoices/debit notes that still have money owed.",
  input: z.object({
    type: docTypeEnum.optional(),
    status: z.enum(["draft", "issued", "paid", "void"]).optional(),
    customer_id: z.string().uuid().optional(),
    from: isoDate.optional().describe("Issue date from (inclusive)"),
    to: isoDate.optional().describe("Issue date to (inclusive)"),
    unpaid_only: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(30),
  }),
  readOnly: true,
  async run({ supabase, origin }, a) {
    let q = supabase
      .from("documents")
      .select("id, doc_type, status, number, issue_date, due_date, total, net_receivable, customer_id, customer_snapshot")
      .order("issue_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(a.unpaid_only ? 500 : a.limit);
    if (a.type) q = q.eq("doc_type", a.type);
    if (a.status) q = q.eq("status", a.status);
    if (a.unpaid_only) q = q.eq("status", "issued").in("doc_type", DOC_TYPES.filter(isPayable));
    if (a.customer_id) q = q.eq("customer_id", a.customer_id);
    if (a.from) q = q.gte("issue_date", a.from);
    if (a.to) q = q.lte("issue_date", a.to);
    const { data: docs, error } = await q;
    if (error) throw new ToolError(error.message);
    const ids = (docs ?? []).map((d) => d.id);
    const custIds = [...new Set((docs ?? []).filter((d) => !d.customer_snapshot && d.customer_id).map((d) => d.customer_id!))];
    const [{ data: pays }, { data: custs }] = await Promise.all([
      ids.length ? supabase.from("payments").select("document_id, amount").in("document_id", ids) : Promise.resolve({ data: [] as { document_id: string; amount: number }[] }),
      custIds.length ? supabase.from("customers").select("id, name_th").in("id", custIds) : Promise.resolve({ data: [] as { id: string; name_th: string }[] }),
    ]);
    const paid = new Map<string, number>();
    for (const p of pays ?? []) paid.set(p.document_id, (paid.get(p.document_id) ?? 0) + p.amount);
    const today = todayBangkok();
    let rows = (docs ?? []).map((d) => {
      const outstanding = isPayable(d.doc_type) && d.status === "issued" ? Math.max(0, d.net_receivable - (paid.get(d.id) ?? 0)) : 0;
      return {
        id: d.id, type: d.doc_type, type_label: DOC_TYPE_LABEL[d.doc_type].en, status: d.status, number: d.number,
        issue_date: d.issue_date, due_date: d.due_date,
        customer: (d.customer_snapshot as { name_th?: string } | null)?.name_th ?? custs?.find((c) => c.id === d.customer_id)?.name_th ?? null,
        total: baht(d.total), net_receivable: baht(d.net_receivable), paid: baht(paid.get(d.id) ?? 0), outstanding: baht(outstanding),
        overdue: outstanding > 0 && !!d.due_date && d.due_date < today,
        url: docUrl(origin, d.id),
      };
    });
    if (a.unpaid_only) rows = rows.filter((r) => r.outstanding > 0).slice(0, a.limit);
    return {
      documents: rows,
      ...(a.unpaid_only ? { total_outstanding: Math.round(rows.reduce((s, r) => s + r.outstanding * 100, 0)) / 100 } : {}),
    };
  },
});

const getDocument = tool({
  name: "get_document",
  title: "Get document",
  description: "One document in full: parties, lines, totals, payments received, what is still owed, and its activity log (newest first). Give the id, or the document number (e.g. INV2026-0001).",
  input: z.object({
    id: z.string().uuid().optional(),
    number: z.string().max(60).optional(),
    type: docTypeEnum.optional().describe("Narrows a number that exists for several document types"),
  }),
  readOnly: true,
  async run({ supabase, ownerId, origin }, a) {
    let id = a.id;
    if (!id) {
      if (!a.number) throw new ToolError("Give the document id or number.");
      let q = supabase.from("documents").select("id, doc_type").eq("number", a.number.trim());
      if (a.type) q = q.eq("doc_type", a.type);
      const { data } = await q;
      if (!data?.length) throw new ToolError(`No document numbered ${a.number}.`);
      if (data.length > 1) return { ambiguous: data.map((d) => ({ id: d.id, type: d.doc_type })), note: "Several documents share this number; ask again with the type or id." };
      id = data[0].id;
    }
    const b = await getDocumentBundle(supabase, id, ownerId);
    if (!b) throw new ToolError("Document not found.");
    const d = b.doc;
    const paid = paidAmount(b.payments);
    const activity = (await documentActivity(supabase, id, "en", 50)).map((e) => ({ at: e.at, what: e.text, via: e.via }));
    return {
      activity,
      id: d.id, type: d.doc_type, type_label: DOC_TYPE_LABEL[d.doc_type].en, status: d.status, number: d.number,
      issue_date: d.issue_date, due_date: d.due_date, valid_until: d.valid_until, lang: d.lang,
      seller: { name: b.view.seller.nameTh, tax_id: b.view.seller.taxId },
      buyer: { name: b.view.buyer.nameTh, name_en: b.view.buyer.nameEn, tax_id: b.view.buyer.taxId, address: b.view.buyer.addressTh, customer_id: d.customer_id },
      lines: b.view.lines.map((l) => ({
        description_th: l.descriptionTh, description_en: l.descriptionEn, code: l.code, quantity: l.qtyMilli / 1000, unit: l.unit,
        unit_price: baht(l.unitPrice), discount: baht(l.discount ?? 0), vat_percent: (l.vatBps ?? d.vat_bps) / 100,
        amount: baht(lineAmount(l) - (l.discount ?? 0)),
      })),
      prices_include_vat: d.prices_include_vat,
      totals: {
        subtotal: baht(d.subtotal), discount: baht(d.discount), taxable: baht(d.taxable), vat: baht(d.vat), total: baht(d.total),
        wht_percent: d.wht_bps / 100, wht: baht(d.wht), net_receivable: baht(d.net_receivable),
      },
      payments: b.payments.map((p) => ({ paid_on: p.paid_on, amount: baht(p.amount), method: p.method, reference: p.reference })),
      paid: baht(paid),
      outstanding: isPayable(d.doc_type) && d.status === "issued" ? baht(Math.max(0, d.net_receivable - paid)) : 0,
      reference_document: b.ref ? { id: b.ref.id, number: b.ref.number, type: b.ref.doc_type } : null,
      reason: d.reason, notes: d.notes,
      url: docUrl(origin, d.id),
    };
  },
});

const DraftLine = z.object({
  description_th: z.string().trim().min(1).max(500).describe("Line description (Thai, or the main language)"),
  description_en: z.string().trim().max(500).optional(),
  product_code: z.string().trim().max(60).optional(),
  quantity: z.number().positive().max(1_000_000),
  unit: z.string().trim().max(30).default(""),
  unit_price: z.number().min(0).describe("Price per unit in baht (before VAT unless prices_include_vat)"),
  discount: z.number().min(0).default(0).describe("Line discount in baht"),
  vat_percent: z.union([z.literal(7), z.literal(0)]).optional().describe("7 or 0; defaults to the business's VAT setting"),
});

const DraftFields = {
  customer_id: z.string().uuid(),
  issue_date: isoDate.describe("Defaults to today (Bangkok)"),
  due_date: isoDate.describe("For invoices"),
  valid_until: isoDate.describe("For quotations"),
  lang: z.enum(["th", "en", "bilingual"]),
  prices_include_vat: z.boolean(),
  wht_percent: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(5)]).describe("Withholding tax the customer deducts"),
  discount: z.number().min(0).describe("Discount on the whole document, in baht"),
  notes: z.string().trim().max(2000).describe("Printed on the document, e.g. payment terms"),
  ref_document_id: z.string().uuid(),
  reason: z.string().trim().max(500),
  signer_id: z.string().uuid(),
  approver_id: z.string().uuid(),
  lines: z.array(DraftLine).min(1).max(100),
};

interface DraftArgs {
  type: DocType;
  customer_id: string;
  issue_date?: string;
  due_date?: string;
  valid_until?: string;
  reply_by?: string;
  lang: "th" | "en" | "bilingual";
  prices_include_vat: boolean;
  wht_percent: number;
  discount: number;
  notes?: string;
  ref_document_id?: string;
  reason?: string;
  signer_id?: string;
  approver_id?: string;
  lines: z.infer<typeof DraftLine>[];
}

/** Validate with the editor's own rules, save (create when id is null), and report totals. */
async function saveDraftFromArgs({ supabase, ownerId, origin }: McpContext & { origin: string }, id: string | null, a: DraftArgs) {
  const profile = await getProfile(supabase, ownerId);
  const defaultVat = profile && !profile.vat_registered ? 0 : 700;
  const { data: customer } = await supabase.from("customers").select("id, name_th, tax_id, address_th").eq("id", a.customer_id).maybeSingle();
  if (!customer) throw new ToolError("Customer not found; use search_customers for the id.");
  const parsed = DocumentInput.safeParse({
    type: a.type,
    customerId: a.customer_id,
    issueDate: a.issue_date ?? todayBangkok(),
    dueDate: a.due_date,
    validUntil: a.valid_until,
    replyBy: a.reply_by,
    showProductCode: a.lines.some((l) => !!l.product_code),
    showUnit: a.lines.some((l) => !!l.unit),
    signerId: a.signer_id,
    approverId: a.approver_id,
    lang: a.lang,
    pricesIncludeVat: a.prices_include_vat,
    whtBps: a.wht_percent * 100,
    discount: thbToSatang(a.discount),
    notes: a.notes,
    refDocumentId: isAdjustment(a.type) ? a.ref_document_id : undefined,
    reason: isAdjustment(a.type) ? a.reason : undefined,
    lines: a.lines.map((l) => ({
      productCode: l.product_code,
      descriptionTh: l.description_th,
      descriptionEn: l.description_en,
      qtyMilli: Math.round(l.quantity * 1000),
      unit: l.unit,
      unitPrice: thbToSatang(l.unit_price),
      discount: thbToSatang(l.discount),
      vatBps: l.vat_percent === undefined ? defaultVat : l.vat_percent * 100,
    })),
  });
  if (!parsed.success) {
    // Name fields as the tool's arguments do (refDocumentId → ref_document_id, lines.0.qtyMilli → lines.0.quantity).
    const field = (p: PropertyKey[]) =>
      p.map(String).join(".").replace("qtyMilli", "quantity").replace("unitPrice", "unit_price").replace("whtBps", "wht_percent")
        .replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`) || "input";
    throw new ToolError(parsed.error.issues.map((i) => `${field(i.path)}: ${i.message}`).join("; "));
  }
  const saved = await writeDraft(supabase, ownerId, id, parsed.data);
  if ("error" in saved) throw new ToolError(saved.error);
  const { data: d } = await supabase.from("documents").select("subtotal, discount, taxable, vat, total, wht, net_receivable").eq("id", saved.id).single();
  const warnings: string[] = [];
  if ((a.type === "tax_invoice" || a.type === "receipt_tax_invoice") && (!customer.tax_id || !customer.address_th?.trim()))
    warnings.push("The customer has no tax ID or address; a tax invoice needs both (Revenue Code s.86/4).");
  return {
    document: { id: saved.id, type: a.type, status: "draft", customer: customer.name_th, notes: a.notes ?? null },
    totals: d ? {
      subtotal: baht(d.subtotal), discount: baht(d.discount), taxable: baht(d.taxable), vat: baht(d.vat), total: baht(d.total),
      wht: baht(d.wht), net_receivable: baht(d.net_receivable),
    } : null,
    warnings,
    url: docUrl(origin, saved.id),
    next_step: "Open the url to review, then issue it in Tra. Issuing assigns the number and cannot be undone.",
  };
}

/** Draft the receipt for an invoice (or find the one it has) and describe it. */
async function receiptFor(
  { supabase, ownerId, origin }: Pick<McpContext, "supabase" | "ownerId"> & { origin: string },
  inv: { id: string; number: string | null; status: string },
) {
  if (inv.status !== "issued" && inv.status !== "paid") throw new ToolError(`This invoice is ${inv.status}; only an issued or paid invoice can get a receipt.`);
  const r = await writeReceiptDraft(supabase, ownerId, inv.id);
  if ("error" in r) throw new ToolError(r.error);
  const { data: d } = await supabase.from("documents").select("doc_type, status, number, issue_date, total, vat, net_receivable, notes, customers(name_th)").eq("id", r.id).single();
  return {
    created: r.created,
    invoice: { id: inv.id, number: inv.number, status: inv.status },
    receipt: d ? {
      id: r.id, type: d.doc_type, status: d.status, number: d.number, issue_date: d.issue_date,
      customer: (d.customers as { name_th?: string } | null)?.name_th ?? null,
      total: baht(d.total), vat: baht(d.vat), net_receivable: baht(d.net_receivable), notes: d.notes,
    } : { id: r.id },
    warnings: inv.status === "paid" ? [] : ["The invoice is not recorded as fully paid. Issue the receipt only once the money is in."],
    url: docUrl(origin, r.id),
    next_step: d && d.status !== "draft" ? "The receipt is already issued." : "Open the url to review, then issue it in Tra. Issuing assigns the number and cannot be undone.",
  };
}

const createDraftDocument = tool({
  name: "create_draft_document",
  title: "Create draft document",
  description:
    "Create a DRAFT quotation, invoice, plain receipt (never has VAT), tax invoice, receipt/tax invoice, or credit/debit note. Drafts have no number and are not legal documents: " +
    "the owner reviews and issues them in Tra (the returned url). Amounts are in baht. Find the customer_id with search_customers " +
    "(or create_customer). Credit/debit notes need ref_document_id (an issued document) and reason. Totals are calculated by Tra. " +
    "For a receipt against an invoice, give the invoice as ref_document_id: the receipt is linked to it, so income counts once, and its " +
    "lines, totals and type are copied from the invoice (the lines given here are not used).",
  input: z.object({
    type: docTypeEnum,
    customer_id: DraftFields.customer_id,
    issue_date: DraftFields.issue_date.optional(),
    due_date: DraftFields.due_date.optional(),
    valid_until: DraftFields.valid_until.optional(),
    lang: DraftFields.lang.default("bilingual"),
    prices_include_vat: DraftFields.prices_include_vat.default(false),
    wht_percent: DraftFields.wht_percent.default(0),
    discount: DraftFields.discount.default(0),
    notes: DraftFields.notes.optional(),
    ref_document_id: DraftFields.ref_document_id.optional(),
    reason: DraftFields.reason.optional(),
    signer_id: DraftFields.signer_id.optional(),
    approver_id: DraftFields.approver_id.optional(),
    lines: DraftFields.lines,
  }),
  readOnly: false,
  async run(ctx, a) {
    if (a.ref_document_id && (a.type === "receipt" || a.type === "receipt_tax_invoice")) {
      const { data: inv } = await ctx.supabase
        .from("documents").select("id, number, status, customer_id").eq("doc_type", "invoice").eq("id", a.ref_document_id).maybeSingle();
      if (!inv) throw new ToolError("ref_document_id is not an invoice. For a receipt, give the invoice it settles, or leave it out.");
      if (inv.customer_id !== a.customer_id) throw new ToolError("That invoice belongs to another customer.");
      return { ...(await receiptFor(ctx, inv)), note: "Lines, totals and type are the invoice's; the lines given in this call were not used." };
    }
    return saveDraftFromArgs(ctx, null, a);
  },
});

const createReceiptFromInvoice = tool({
  name: "create_receipt_from_invoice",
  title: "Create receipt from invoice",
  description:
    "Create a DRAFT receipt for an issued or paid invoice: same customer, lines and totals, linked to the invoice so its income counts once. " +
    "Use this, not create_draft_document, for a receipt against an invoice. It is a plain receipt when the invoice has no VAT, else a " +
    "receipt/tax invoice. If the invoice already has a receipt, that one is returned and nothing is created. Give the invoice's id or number. " +
    "The owner reviews and issues it in Tra (the returned url).",
  input: z.object({ invoice_id: z.string().uuid().optional(), invoice_number: z.string().trim().min(1).max(60).optional() }),
  readOnly: false,
  async run({ supabase, ownerId, origin }, a) {
    if (!a.invoice_id === !a.invoice_number) throw new ToolError("Give either invoice_id or invoice_number.");
    const q = supabase.from("documents").select("id, number, status").eq("doc_type", "invoice");
    const { data: inv } = await (a.invoice_id ? q.eq("id", a.invoice_id) : q.eq("number", a.invoice_number!)).maybeSingle();
    if (!inv) throw new ToolError("Invoice not found.");
    return receiptFor({ supabase, ownerId, origin }, inv);
  },
});

const updateDraftDocument = tool({
  name: "update_draft_document",
  title: "Update draft document",
  description:
    "Change a DRAFT document: give its id and only the fields to change; everything else stays as it is. lines, when given, replaces " +
    "all the lines. Pass null to clear an optional field (notes, due_date, valid_until, signer_id, approver_id). The type cannot change. " +
    "Issued, paid or void documents cannot be changed. Totals are recalculated by Tra.",
  input: z.object({
    id: z.string().uuid(),
    customer_id: DraftFields.customer_id.optional(),
    issue_date: DraftFields.issue_date.optional(),
    due_date: DraftFields.due_date.nullable().optional(),
    valid_until: DraftFields.valid_until.nullable().optional(),
    lang: DraftFields.lang.optional(),
    prices_include_vat: DraftFields.prices_include_vat.optional(),
    wht_percent: DraftFields.wht_percent.optional(),
    discount: DraftFields.discount.optional(),
    notes: DraftFields.notes.nullable().optional(),
    ref_document_id: DraftFields.ref_document_id.optional(),
    reason: DraftFields.reason.optional(),
    signer_id: DraftFields.signer_id.nullable().optional(),
    approver_id: DraftFields.approver_id.nullable().optional(),
    lines: DraftFields.lines.optional(),
  }),
  readOnly: false,
  async run(ctx, a) {
    const { supabase } = ctx;
    const { data: doc } = await supabase.from("documents").select("*").eq("id", a.id).maybeSingle();
    if (!doc) throw new ToolError("Document not found.");
    if (doc.status !== "draft") throw new ToolError(`This document is ${doc.status}; only drafts can be changed.`);
    if (!doc.customer_id && !a.customer_id) throw new ToolError("The draft has no customer; give customer_id.");
    const { data: rows } = await supabase.from("document_lines").select("*").eq("document_id", a.id).order("position");
    const keep = <T,>(v: T | null | undefined, current: T | null | undefined) => (v === undefined ? current ?? undefined : v ?? undefined);
    const merged: DraftArgs = {
      type: doc.doc_type,
      customer_id: a.customer_id ?? doc.customer_id!,
      issue_date: a.issue_date ?? doc.issue_date,
      due_date: keep(a.due_date, doc.due_date),
      valid_until: keep(a.valid_until, doc.valid_until),
      reply_by: doc.reply_by ?? undefined,
      lang: a.lang ?? (doc.lang as DraftArgs["lang"]),
      prices_include_vat: a.prices_include_vat ?? doc.prices_include_vat,
      wht_percent: a.wht_percent ?? doc.wht_bps / 100,
      discount: a.discount ?? doc.discount / 100,
      notes: keep(a.notes, doc.notes),
      ref_document_id: a.ref_document_id ?? doc.ref_document_id ?? undefined,
      reason: a.reason ?? doc.reason ?? undefined,
      signer_id: keep(a.signer_id, doc.signer_id),
      approver_id: keep(a.approver_id, doc.approver_id),
      lines: a.lines ?? (rows ?? []).map((l) => ({
        description_th: l.description_th,
        description_en: l.description_en ?? undefined,
        product_code: l.product_code ?? undefined,
        quantity: l.qty_milli / 1000,
        unit: l.unit,
        unit_price: l.unit_price / 100,
        discount: l.discount / 100,
        vat_percent: (l.vat_bps === 0 ? 0 : 7) as 0 | 7,
      })),
    };
    return saveDraftFromArgs(ctx, a.id, merged);
  },
});

const deleteDraftDocument = tool({
  name: "delete_draft_document",
  title: "Delete draft document",
  description:
    "Delete a DRAFT document for good, e.g. a duplicate or a draft the customer turned down. Drafts have no number, so nothing is " +
    "lost from the tax record. Issued, paid and void documents cannot be deleted: the owner voids them or issues a credit note in Tra. " +
    "Confirm with the user which draft (customer, total) before deleting.",
  input: z.object({ id: z.string().uuid() }),
  readOnly: false,
  destructive: true,
  async run({ supabase }, a) {
    const { data: doc } = await supabase.from("documents").select("id, doc_type, status, total, customers(name_th)").eq("id", a.id).maybeSingle();
    if (!doc) throw new ToolError("Document not found.");
    if (doc.status !== "draft") throw new ToolError(`This document is ${doc.status}; only drafts can be deleted. Void it or issue a credit note in Tra.`);
    const { data: gone, error } = await supabase.from("documents").delete().eq("id", a.id).eq("status", "draft").select("id");
    if (error) throw new ToolError(error.message);
    if (!gone?.length) throw new ToolError("The draft could not be deleted.");
    const customer = (doc.customers as { name_th?: string } | null)?.name_th ?? null;
    return { deleted: { id: doc.id, type: doc.doc_type, customer, total: baht(doc.total) } };
  },
});

const listUnpaidCommissions = tool({
  name: "list_unpaid_commissions",
  title: "Unpaid commissions",
  description: "Commissions still to pay to payees, by quotation (cancelled quotations excluded). net = amount after withholding tax, in baht. " +
    "installment is set when the commission is split by installment; client_paid false means that installment is not paid yet, so its part is not due.",
  input: z.object({ payee_id: z.string().uuid().optional() }),
  readOnly: true,
  async run({ supabase }, { payee_id }) {
    const rows = await unpaidCommissions(supabase, payee_id);
    return {
      commissions: rows.map((r) => ({
        id: r.id, payee: r.payeeName, payee_id: r.payeeId, promptpay: r.promptpay, quotation: r.number, quotation_id: r.quotationId,
        customer: r.customer, quotation_date: r.issueDate, net: baht(r.net),
        installment: r.part?.position ?? null, client_paid: r.part?.clientPaid ?? null,
      })),
      total_net: baht(rows.reduce((s, r) => s + r.net, 0)),
    };
  },
});

const vatReport = tool({
  name: "vat_report",
  title: "Monthly VAT report",
  description: "Output VAT for a month (PP30): sales tax report lines, totals net of credit notes, and the filing deadlines. Amounts in baht.",
  input: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM").optional().describe("Defaults to this month") }),
  readOnly: true,
  async run({ supabase }, { month }) {
    const m = month ?? todayBangkok().slice(0, 7);
    const docs = await taxDocsForMonth(supabase, m);
    const sum = vatSummary(docs, () => true);
    return {
      month: m,
      summary: { taxable_sales: baht(sum.sales), output_vat: baht(sum.vat), documents: sum.documents },
      deadlines: pp30Deadlines(m),
      lines: salesTaxReport(docs, m).map((r) => ({
        date: r.date, number: r.number, type: r.type, buyer: r.buyerName, buyer_tax_id: r.buyerTaxId, buyer_branch: r.buyerBranch,
        taxable: baht(r.taxable), vat: baht(r.vat),
      })),
    };
  },
});

export const TOOLS = [getBusinessProfile, searchCustomers, createCustomer, updateCustomer, listItems, listDocuments, getDocument, createDraftDocument, createReceiptFromInvoice, updateDraftDocument, deleteDraftDocument, listUnpaidCommissions, vatReport];

/** tools/list entries. */
export function toolList() {
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: z.toJSONSchema(t.input, { io: "input", target: "draft-2020-12" }),
    annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: !!t.destructive, idempotentHint: t.readOnly || !!t.destructive, openWorldHint: false },
  }));
}

/** tools/call. Tool failures are results with isError (the model sees them); unknown tools are protocol errors. */
export async function callTool(ctx: McpContext & { origin: string }, name: string, args: unknown): Promise<ToolResult | null> {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return null;
  const parsed = t.input.safeParse(args ?? {});
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    return { content: [{ type: "text", text: `Invalid arguments: ${msg}` }], isError: true };
  }
  try {
    const out = await t.run(ctx, parsed.data);
    return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out };
  } catch (e) {
    const msg = e instanceof ToolError ? e.message : "Something went wrong in Tra.";
    if (!(e instanceof ToolError)) console.error("mcp tool", name, e);
    return { content: [{ type: "text", text: msg }], isError: true };
  }
}
