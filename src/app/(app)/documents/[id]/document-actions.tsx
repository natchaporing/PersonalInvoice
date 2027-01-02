"use client";

import { Banknote, ChevronDown, Copy, Download, FileCheck2, FilePen, FileMinus, FilePlus, Printer, RefreshCw, Send, Trash2, XCircle } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { DocStatus, DocType } from "@/lib/domain/documents";
import type { FormState } from "@/lib/domain/forms";
import type { NextStep } from "@/lib/domain/todos";
import { useMessages } from "@/lib/i18n/client";
import { formatTHB } from "@/lib/thai/money";
import { cn } from "@/lib/utils";
import { deleteDraft, issueDocument, regeneratePdf, voidDocument } from "../actions";
import { createInstallmentInvoice, createReceiptFromInvoice } from "../installment-actions";

/** One main button for what comes next, the file or the editor beside it, and everything else under More. */
export function DocumentActions({
  id,
  step,
  toBill,
  status,
  type,
  pdfUrl,
  canAdjust,
  hasPayments,
  receipt,
  plainReceipt,
  unpaidCommission,
}: {
  id: string;
  step: NextStep;
  /** Quotations: the installment to invoice next. */
  toBill?: { id: string; position: number };
  status: DocStatus;
  type: DocType;
  pdfUrl: string | null;
  canAdjust: boolean;
  hasPayments: boolean;
  /** The invoice has no VAT, so its receipt is a plain one. */
  plainReceipt?: boolean;
  /** Quotations: commission not yet paid (satang), which voiding cancels. */
  unpaidCommission: number;
  /** Invoices: the receipt issued for it (null = none yet, undefined = not applicable). */
  receipt?: { id: string; number: string | null } | null;
}) {
  const [state, setState] = useState<FormState>({});
  const [more, setMore] = useState(false);
  const [pending, start] = useTransition();
  const t = useMessages().docs.actions;
  const run = (fn: () => Promise<FormState | void>, confirmText?: string) => {
    if (confirmText && !confirm(confirmText)) return;
    setState({});
    start(async () => {
      const r = await fn();
      if (r) setState(r);
    });
  };
  // Issuing may come back with a warning to confirm (e.g. the buyer has no tax ID); confirming issues anyway.
  const issue = () => {
    if (!confirm(t.confirmIssue)) return;
    setState({});
    start(async () => {
      const r = await issueDocument(id);
      if (r.confirm) {
        if (!confirm(r.confirm)) return;
        setState(await issueDocument(id, true));
      } else setState(r);
    });
  };
  const makeReceipt = () => run(() => createReceiptFromInvoice(id), status === "paid" ? undefined : t.confirmReceipt);

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2">
        {step === "issue" && <Button disabled={pending} onClick={issue}><Send /> {pending ? t.working : t.issue}</Button>}
        {step === "makePdf" && <Button disabled={pending} onClick={() => run(() => regeneratePdf(id))}><RefreshCw /> {pending ? t.signing : t.generatePdf}</Button>}
        {step === "payment" && <Button asChild><a href="#payment"><Banknote /> {t.recordPayment}</a></Button>}
        {step === "receipt" && <Button disabled={pending} onClick={makeReceipt}><FileCheck2 /> {pending ? t.working : t.createReceipt}</Button>}
        {step === "installment" && toBill && (
          <Button disabled={pending} onClick={() => run(() => createInstallmentInvoice(toBill.id))}><FilePlus /> {pending ? t.working : t.billInstallment(toBill.position)}</Button>
        )}
        {step === "planBilling" && <Button asChild><a href="#billing"><FilePlus /> {t.planBilling}</a></Button>}
        {status === "draft" ? (
          <Button asChild variant="outline"><Link href={`/documents/${id}/edit`}><FilePen /> {t.edit}</Link></Button>
        ) : (
          pdfUrl && <Button asChild variant={step === "pdf" ? "default" : "outline"}><a href={pdfUrl}><Download /> {t.signedPdf}</a></Button>
        )}
        <Button variant="ghost" aria-expanded={more} aria-controls="more-actions" onClick={() => setMore(!more)}>
          {more ? t.less : t.more} <ChevronDown className={cn("transition-transform", more && "rotate-180")} />
        </Button>
      </div>
      {more && (
        <div id="more-actions" className="flex flex-wrap gap-2 rounded-md border bg-card p-2">
          {status === "draft" ? (
            <>
              <Button asChild size="sm" variant="ghost"><a href={`/print/documents/${id}`} target="_blank" rel="noreferrer"><Printer /> {t.printDraft}</a></Button>
              <Button asChild size="sm" variant="ghost"><a href={`/documents/${id}/draft-pdf`} download><Download /> {t.draftPdf}</a></Button>
            </>
          ) : (
            <Button asChild size="sm" variant="ghost"><a href={`/print/documents/${id}`} target="_blank" rel="noreferrer"><Printer /> {t.print}</a></Button>
          )}
          {receipt === null && step !== "receipt" && (
            <Button size="sm" variant="ghost" disabled={pending} onClick={makeReceipt}><FileCheck2 /> {plainReceipt ? t.plainReceipt : t.receipt}</Button>
          )}
          {canAdjust && (status === "issued" || status === "paid") && (
            <>
              <Button asChild size="sm" variant="ghost"><Link href={`/documents/new?type=credit_note&ref=${id}`}><FileMinus /> {t.creditNote}</Link></Button>
              <Button asChild size="sm" variant="ghost"><Link href={`/documents/new?type=debit_note&ref=${id}`}><FilePlus /> {t.debitNote}</Link></Button>
            </>
          )}
          <Button asChild size="sm" variant="ghost"><Link href={`/documents/new?copy=${id}&type=${type}`}><Copy /> {t.duplicate}</Link></Button>
          {status === "draft" && (
            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={pending} onClick={() => run(() => deleteDraft(id), t.confirmDeleteDraft)}>
              <Trash2 /> {t.deleteDraft}
            </Button>
          )}
          {status === "issued" && !hasPayments && (
            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={pending} onClick={() => run(() => voidDocument(id), unpaidCommission > 0 ? t.confirmVoidCommission(formatTHB(unpaidCommission)) : t.confirmVoid)}>
              <XCircle /> {t.void}
            </Button>
          )}
        </div>
      )}
      {status === "draft" && <p className="text-[13px] text-muted-foreground">{t.draftNote}</p>}
      <FormMessage state={state} />
    </div>
  );
}
