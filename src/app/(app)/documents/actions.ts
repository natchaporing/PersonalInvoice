"use server";

import { getLocale, getMessages } from "@/lib/i18n/server";
import { localizeState } from "@/lib/i18n/server-text";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDocumentBundle, getProfile, paidAmount } from "@/lib/data/documents";
import { writeDraft } from "@/lib/data/drafts";
import { customerSnapshot, DocumentInput, isPayable, isTaxDocument, NOT_VAT_REGISTERED, sellerSnapshot, signatorySnapshot, todayBangkok } from "@/lib/domain/documents";
import { fieldErrors, type FormState, invalid, money, optText } from "@/lib/domain/forms";
import { generateSignedPdf } from "@/lib/pdf/generate";
import { requireUser } from "@/lib/supabase/server";

const revalidateDocs = (id?: string) => {
  revalidatePath("/");
  revalidatePath("/documents");
  if (id) revalidatePath(`/documents/${id}`);
};

/** Create or update a draft. Totals are always recomputed here from the lines. */
async function saveDocumentImpl(id: string | null, raw: unknown): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const parsed = DocumentInput.safeParse(raw);
  if (!parsed.success) return { error: "Please fix the highlighted fields.", fieldErrors: fieldErrors(parsed.error.issues) };
  const input = parsed.data;

  const saved = await writeDraft(supabase, user.id, id, input);
  if ("error" in saved) return { error: saved.error };
  const docId = saved.id;
  revalidateDocs(docId!);
  redirect(`/documents/${docId}`);
}

async function deleteDraftImpl(id: string): Promise<FormState> {
  const { supabase } = await requireUser();
  const { error } = await supabase.from("documents").delete().eq("id", id).eq("status", "draft");
  if (error) return { error: error.message };
  revalidateDocs();
  redirect("/documents");
}

/** Assign the next number, freeze seller/buyer snapshots, then render and sign the PDF. */
async function issueDocumentImpl(id: string, allowIncompleteBuyer = false): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const bundle = await getDocumentBundle(supabase, id, user.id);
  if (!bundle) return { error: "Document not found." };
  const profile = await getProfile(supabase, user.id);
  if (!profile) return { error: "Complete your business profile in Settings before issuing." };
  if (!profile.vat_registered && (isTaxDocument(bundle.doc.doc_type) || bundle.doc.vat > 0)) return { error: NOT_VAT_REGISTERED };
  if (!bundle.customer) return { error: "The customer for this document no longer exists." };

  // Freeze the signer and approver as they are now (name, title and signature image).
  const ids = [bundle.doc.signer_id, bundle.doc.approver_id].filter((x): x is string => !!x);
  const { data: people } = ids.length ? await supabase.from("signatories").select("*").in("id", ids) : { data: [] };
  const person = (sid: string | null) => {
    const row = people?.find((x) => x.id === sid);
    return row ? signatorySnapshot(row) : null;
  };
  const signers = { signer: person(bundle.doc.signer_id), approver: person(bundle.doc.approver_id) };

  // A tax document without the buyer's tax ID or address: warn, and issue only once the person confirms.
  const missing = isTaxDocument(bundle.doc.doc_type)
    ? [!bundle.customer.tax_id && "taxId", !bundle.customer.address_th?.trim() && "address"].filter((x): x is "taxId" | "address" => !!x)
    : [];
  if (missing.length && !allowIncompleteBuyer) {
    const m = await getMessages();
    return { confirm: m.docs.actions.buyerIncomplete(bundle.customer.name_th, missing) };
  }

  const { error } = await supabase.rpc("issue_document", {
    p_allow_incomplete_buyer: missing.length > 0,
    p_document_id: id,
    p_seller: sellerSnapshot(profile) as never,
    p_customer: customerSnapshot(bundle.customer) as never,
    p_signers: signers as never,
  });
  if (error) return { error: error.message };

  const pdf = await generateSignedPdf(supabase, id, user.id).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
  revalidateDocs(id);
  if ("error" in pdf) return { message: `Issued. The signed PDF could not be generated yet (${pdf.error}); use "Generate signed PDF" to retry.` };
  return { message: "Issued and signed." };
}

async function regeneratePdfImpl(id: string): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const pdf = await generateSignedPdf(supabase, id, user.id).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
  revalidateDocs(id);
  return "error" in pdf ? { error: pdf.error } : { message: "Signed PDF generated." };
}

/** Records that the paper original reached the buyer, or clears it. */
async function markDeliveredImpl(id: string, via: "paper" | null): Promise<FormState> {
  const { supabase } = await requireUser();
  const { error } = await supabase
    .from("documents")
    .update({ delivered_via: via, delivered_at: via ? new Date().toISOString() : null })
    .eq("id", id)
    .in("status", ["issued", "paid"]);
  if (error) return { error: error.message };
  revalidateDocs(id);
  return {};
}

async function voidDocumentImpl(id: string): Promise<FormState> {
  const { supabase } = await requireUser();
  const { data: payments } = await supabase.from("payments").select("amount").eq("document_id", id);
  if (payments?.length) return { error: "This document has payments recorded. Issue a credit note instead of voiding it." };
  const { error } = await supabase
    .from("documents")
    .update({ status: "void", voided_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "issued");
  if (error) return { error: error.message };
  revalidateDocs(id);
  return { message: "Document voided. Its number stays used and it remains on record." };
}

const Payment = z.object({
  paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the payment date"),
  amount: money("Amount").refine((v) => v > 0, "Amount must be more than 0"),
  method: z.enum(["transfer", "cheque", "cash", "other"]),
  reference: optText(200),
});

const MAX_UPLOAD = 10 * 1024 * 1024;
const UPLOAD_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"];

async function uploadFile(
  supabase: Awaited<ReturnType<typeof requireUser>>["supabase"],
  ownerId: string,
  folder: string,
  file: FormDataEntryValue | null,
): Promise<{ path: string | null; error?: string }> {
  if (!(file instanceof File) || file.size === 0) return { path: null };
  if (file.size > MAX_UPLOAD) return { path: null, error: "File is larger than 10 MB." };
  if (!UPLOAD_TYPES.includes(file.type)) return { path: null, error: "Upload a PDF, PNG, JPEG or WebP file." };
  const ext = file.name.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const path = `${ownerId}/${folder}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from("documents").upload(path, file, { contentType: file.type });
  return error ? { path: null, error: error.message } : { path };
}

async function recordPaymentImpl(documentId: string, _: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const parsed = Payment.safeParse(Object.fromEntries(form.entries()));
  if (!parsed.success) return invalid(form, parsed.error.issues);

  const { data: doc } = await supabase.from("documents").select("doc_type, status, net_receivable").eq("id", documentId).maybeSingle();
  if (!doc || !isPayable(doc.doc_type)) return { error: "Payments can only be recorded on invoices, tax invoices and debit notes." };

  const slip = await uploadFile(supabase, user.id, "slips", form.get("slip"));
  if (slip.error) return { error: slip.error };

  const { error } = await supabase.from("payments").insert({ document_id: documentId, ...parsed.data, slip_path: slip.path });
  if (error) return { error: error.message };

  const { data: all } = await supabase.from("payments").select("amount").eq("document_id", documentId);
  const paid = paidAmount(all ?? []);
  // Log the payment before the status change, so "fully paid" follows it in the activity log.
  await supabase.from("audit_log").insert({ owner_id: user.id, document_id: documentId, action: "payment", detail: { amount: parsed.data.amount } });
  if (paid >= doc.net_receivable && doc.status === "issued") {
    await supabase.from("documents").update({ status: "paid" }).eq("id", documentId);
  }
  revalidateDocs(documentId);
  revalidatePath("/payments");
  return { message: paid >= doc.net_receivable ? "Payment recorded. The document is now paid." : "Payment recorded." };
}

/** Corrects the day a payment came in; income is counted on that day. */
async function changePaymentDateImpl(paymentId: string, _: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const parsed = Payment.shape.paid_on.safeParse(form.get("new_paid_on"));
  if (!parsed.success) return { error: "Choose the payment date" };
  if (parsed.data > todayBangkok()) return { error: "The payment date cannot be in the future." };
  const { data: before } = await supabase.from("payments").select("document_id, paid_on").eq("id", paymentId).maybeSingle();
  if (!before) return { error: "Payment not found." };
  if (before.paid_on !== parsed.data) {
    const { error } = await supabase.from("payments").update({ paid_on: parsed.data }).eq("id", paymentId);
    if (error) return { error: error.message };
    await supabase.from("audit_log").insert({ owner_id: user.id, document_id: before.document_id, action: "payment_date", detail: { from: before.paid_on, to: parsed.data } });
  }
  revalidateDocs(before.document_id);
  revalidatePath("/payments");
  return { message: "Payment date saved." };
}

const Certificate = z.object({
  certificate_no: optText(100),
  issued_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the certificate date"),
  income_amount: money("Income amount"),
  wht_amount: money("Tax withheld").refine((v) => v > 0, "Tax withheld must be more than 0"),
});

/** Record a 50 Tawi withholding-tax certificate received from the customer. */
async function addWhtCertificateImpl(documentId: string | null, _: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const parsed = Certificate.safeParse(Object.fromEntries(form.entries()));
  if (!parsed.success) return invalid(form, parsed.error.issues);
  const file = await uploadFile(supabase, user.id, "wht", form.get("file"));
  if (file.error) return { error: file.error };
  const { error } = await supabase.from("wht_certificates").insert({ document_id: documentId, ...parsed.data, file_path: file.path });
  if (error) return { error: error.message };
  if (documentId) revalidateDocs(documentId);
  revalidatePath("/payments");
  revalidatePath("/tax");
  return { message: "Withholding certificate saved." };
}

/** Short-lived link to a stored file the user owns. */
export async function fileLink(path: string): Promise<string | null> {
  const { supabase, user } = await requireUser();
  if (!path.startsWith(`${user.id}/`)) return null;
  const { data } = await supabase.storage.from("documents").createSignedUrl(path, 120);
  return data?.signedUrl ?? null;
}

// Exported actions return their messages in the visitor's language (see i18n/server-text).
export async function saveDocument(...args: Parameters<typeof saveDocumentImpl>): Promise<FormState> {
  return localizeState(await saveDocumentImpl(...args), await getLocale());
}
export async function deleteDraft(...args: Parameters<typeof deleteDraftImpl>): Promise<FormState> {
  return localizeState(await deleteDraftImpl(...args), await getLocale());
}
export async function issueDocument(...args: Parameters<typeof issueDocumentImpl>): Promise<FormState> {
  return localizeState(await issueDocumentImpl(...args), await getLocale());
}
export async function regeneratePdf(...args: Parameters<typeof regeneratePdfImpl>): Promise<FormState> {
  return localizeState(await regeneratePdfImpl(...args), await getLocale());
}
export async function markDelivered(...args: Parameters<typeof markDeliveredImpl>): Promise<FormState> {
  return localizeState(await markDeliveredImpl(...args), await getLocale());
}
export async function voidDocument(...args: Parameters<typeof voidDocumentImpl>): Promise<FormState> {
  return localizeState(await voidDocumentImpl(...args), await getLocale());
}
export async function recordPayment(...args: Parameters<typeof recordPaymentImpl>): Promise<FormState> {
  return localizeState(await recordPaymentImpl(...args), await getLocale());
}
export async function changePaymentDate(...args: Parameters<typeof changePaymentDateImpl>): Promise<FormState> {
  return localizeState(await changePaymentDateImpl(...args), await getLocale());
}
export async function addWhtCertificate(...args: Parameters<typeof addWhtCertificateImpl>): Promise<FormState> {
  return localizeState(await addWhtCertificateImpl(...args), await getLocale());
}
