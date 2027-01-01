import { describe, expect, it } from "vitest";
import { nextInstallment, nextStep, type TodoDoc, todoGroups } from "./todos";

const step = (p: Partial<Parameters<typeof nextStep>[0]>) =>
  nextStep({ type: "invoice", status: "issued", hasPdf: true, hasReceipt: false, installments: [], ...p });

describe("nextStep", () => {
  it("follows an invoice from draft to receipt", () => {
    expect(step({ status: "draft", hasPdf: false })).toBe("issue");
    expect(step({ hasPdf: false })).toBe("makePdf");
    expect(step({})).toBe("payment");
    expect(step({ status: "paid" })).toBe("receipt");
    expect(step({ status: "paid", hasReceipt: true })).toBe("pdf");
    expect(step({ status: "void" })).toBe("pdf");
  });
  it("bills a quotation one installment at a time", () => {
    const q = { type: "quotation" } as const;
    expect(step(q)).toBe("planBilling");
    expect(step({ ...q, installments: [{ stage: "planned" }, { stage: "planned" }] })).toBe("installment");
    expect(step({ ...q, installments: [{ stage: "invoiced" }, { stage: "planned" }] })).toBe("pdf");
    expect(step({ ...q, installments: [{ stage: "paid" }, { stage: "planned" }] })).toBe("installment");
    expect(step({ ...q, installments: [{ stage: "receipted" }] })).toBe("pdf");
  });
  it("has nothing more to do on a tax invoice once paid, or on a receipt", () => {
    expect(step({ type: "tax_invoice", status: "paid" })).toBe("pdf");
    expect(step({ type: "receipt" })).toBe("pdf");
  });
});

describe("todoGroups", () => {
  const doc = (p: Partial<TodoDoc> & { id: string }): TodoDoc => ({
    doc_type: "invoice", status: "issued", number: p.id, due_date: null, total: 100, net_receivable: 100, customer: "c", ...p,
  });
  const base = { docs: [], paidByDoc: new Map(), receipted: new Set<string>(), installments: [], installmentDocs: [], commissions: [], today: "2027-01-10" };

  it("is empty when nothing is waiting", () => {
    expect(todoGroups(base)).toEqual([]);
    expect(todoGroups({ ...base, docs: [doc({ id: "a", status: "void" }), doc({ id: "q", doc_type: "quotation" }), doc({ id: "r", doc_type: "receipt" })] })).toEqual([]);
  });
  it("sorts money owed by due date and subtracts what was received", () => {
    const [g] = todoGroups({
      ...base,
      docs: [doc({ id: "later", due_date: "2027-02-01" }), doc({ id: "late", due_date: "2027-01-01" }), doc({ id: "settled" })],
      paidByDoc: new Map([["later", 40], ["settled", 100]]),
    });
    expect(g).toMatchObject({ key: "unpaid", amount: 160, overdue: 1 });
    expect(g.items.map((i) => i.id)).toEqual(["late", "later"]);
  });
  it("asks for a receipt only on paid invoices without one", () => {
    const docs = [doc({ id: "a", status: "paid" }), doc({ id: "b", status: "paid" }), doc({ id: "t", status: "paid", doc_type: "tax_invoice" })];
    const groups = todoGroups({ ...base, docs, receipted: new Set(["b"]) });
    expect(groups.map((g) => [g.key, g.items.map((i) => i.id)])).toEqual([["receipts", ["a"]]]);
  });
  it("offers the next installment once the one before is paid", () => {
    const installments = [{ id: "i2", quotation_id: "q", position: 2, amount: 60 }, { id: "i1", quotation_id: "q", position: 1, amount: 40 }];
    const inv = (status: string) => [{ id: "x", doc_type: "invoice", status, number: null, total: 40, installment_id: "i1" }];
    const run = (status: string) => todoGroups({ ...base, docs: [doc({ id: "q", doc_type: "quotation" })], installments, installmentDocs: inv(status) });
    expect(run("issued")).toEqual([]);
    expect(run("paid")[0].items[0]).toMatchObject({ installment: 2, amount: 60, href: "/documents/q" });
    expect(run("void")[0].items[0].installment).toBe(1);
  });
  it("finds no installment in an empty plan", () => expect(nextInstallment([])).toBeUndefined());
});
