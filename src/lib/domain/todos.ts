// What needs doing next: the to-do list on the home page and the one main button on a document. Pure, no database.
import { type DocStatus, type DocType, isOverdue, isPayable } from "./documents";
import { type InstallmentStage, installmentStage, type LinkedDoc } from "./installments";

/** The installment to bill now: the first one not billed, once every invoice before it has been paid. */
export function nextInstallment<T extends { stage: InstallmentStage }>(rows: T[]): T | undefined {
  const i = rows.findIndex((r) => r.stage === "planned" || r.stage === "invoiced");
  return i >= 0 && rows[i].stage === "planned" ? rows[i] : undefined;
}

export type NextStep = "issue" | "makePdf" | "receipt" | "payment" | "installment" | "planBilling" | "pdf";

/** The one thing to do next on a document, shown as its main button. */
export function nextStep(d: {
  type: DocType;
  status: DocStatus;
  hasPdf: boolean;
  /** Invoices: a receipt (draft or issued) already exists for it. */
  hasReceipt: boolean;
  /** Quotations: the installment plan, in order. */
  installments: { stage: InstallmentStage }[];
}): NextStep {
  if (d.status === "draft") return "issue";
  if (!d.hasPdf) return "makePdf";
  if (d.status === "issued" && isPayable(d.type)) return "payment";
  if (d.status === "paid" && d.type === "invoice" && !d.hasReceipt) return "receipt";
  if (d.status === "issued" && d.type === "quotation") {
    if (!d.installments.length) return "planBilling";
    if (nextInstallment(d.installments)) return "installment";
  }
  return "pdf";
}

export interface TodoDoc {
  id: string;
  doc_type: DocType;
  status: DocStatus;
  number: string | null;
  due_date: string | null;
  total: number;
  net_receivable: number;
  customer: string;
}
export interface TodoInstallment {
  id: string;
  quotation_id: string;
  position: number;
  amount: number;
}
export interface TodoCommission {
  id: string;
  payeeName: string;
  number: string | null;
  net: number;
}

export type TodoKey = "unpaid" | "receipts" | "drafts" | "installments" | "commissions";
export interface TodoItem {
  id: string;
  href: string;
  name: string;
  number: string | null;
  docType?: DocType;
  /** Position of the installment to bill. */
  installment?: number;
  amount: number;
  overdue?: boolean;
}
export interface TodoGroup {
  key: TodoKey;
  amount: number;
  overdue: number;
  items: TodoItem[];
}

/** Everything waiting on the owner, most urgent group first; groups with nothing in them are left out. */
export function todoGroups(input: {
  docs: TodoDoc[];
  paidByDoc: Map<string, number>;
  /** Ids of invoices that already have a receipt, draft included. */
  receipted: Set<string>;
  installments: TodoInstallment[];
  installmentDocs: LinkedDoc[];
  commissions: TodoCommission[];
  today: string;
}): TodoGroup[] {
  const { docs, today } = input;
  const item = (d: TodoDoc, amount: number): TodoItem => ({
    id: d.id, href: `/documents/${d.id}`, name: d.customer, number: d.number, docType: d.doc_type, amount, overdue: isOverdue(d, today),
  });

  const unpaid = docs
    .filter((d) => d.status === "issued" && isPayable(d.doc_type))
    .map((d) => ({ d, due: d.net_receivable - (input.paidByDoc.get(d.id) ?? 0) }))
    .filter((x) => x.due > 0)
    .sort((a, b) => (a.d.due_date ?? "9999").localeCompare(b.d.due_date ?? "9999"))
    .map(({ d, due }) => item(d, due));
  const receipts = docs.filter((d) => d.status === "paid" && d.doc_type === "invoice" && !input.receipted.has(d.id)).map((d) => item(d, d.total));
  const drafts = docs.filter((d) => d.status === "draft").map((d) => item(d, d.total));

  const installments: TodoItem[] = [];
  for (const q of docs.filter((d) => d.status === "issued" && d.doc_type === "quotation")) {
    const plan = input.installments
      .filter((i) => i.quotation_id === q.id)
      .sort((a, b) => a.position - b.position)
      .map((i) => ({ ...i, stage: installmentStage(i.id, input.installmentDocs).stage }));
    const next = nextInstallment(plan);
    if (next) installments.push({ ...item(q, next.amount), installment: next.position });
  }

  const commissions = input.commissions.map((c): TodoItem => ({ id: c.id, href: "/payees/commissions", name: c.payeeName, number: c.number, amount: c.net }));

  return (
    [["unpaid", unpaid], ["receipts", receipts], ["drafts", drafts], ["installments", installments], ["commissions", commissions]] as [TodoKey, TodoItem[]][]
  )
    .filter(([, items]) => items.length)
    .map(([key, items]) => ({ key, items, amount: items.reduce((s, i) => s + i.amount, 0), overdue: items.filter((i) => i.overdue).length }));
}
