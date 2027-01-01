import { describe, expect, it } from "vitest";
import { docTypesFor, plainType, DOC_TYPES, DocumentInput, showsBankDetails, totalsFor } from "./documents";

describe("showsBankDetails", () => {
  it("prints bank details on quotations and payable documents only", () => {
    expect(DOC_TYPES.filter(showsBankDetails)).toEqual(["quotation", "invoice", "tax_invoice", "debit_note"]);
  });
});

describe("plain receipt", () => {
  const input = {
    type: "receipt", customerId: "5b0c8a52-7d0e-4a8e-9a53-0d3a4d1c9a10", issueDate: "2027-01-02", lang: "th", pricesIncludeVat: true, whtBps: 0, discount: 0,
    showProductCode: false, showUnit: true,
    lines: [{ descriptionTh: "ค่าบริการ", qtyMilli: 1000, unit: "", unitPrice: 100_000, discount: 0, vatBps: 700 }],
  };
  it("is saved without VAT whatever the lines said", () => {
    const d = DocumentInput.parse(input);
    expect(d.pricesIncludeVat).toBe(false);
    expect(d.lines[0].vatBps).toBe(0);
    expect(totalsFor(d, 700)).toMatchObject({ vat: 0, total: 100_000 });
  });
  it("leaves the VAT of other documents alone", () => {
    expect(DocumentInput.parse({ ...input, type: "invoice" }).lines[0].vatBps).toBe(700);
  });
});

describe("without VAT registration", () => {
  it("offers no tax documents and maps them to their plain equivalents", () => {
    expect(docTypesFor(false)).toEqual(["quotation", "invoice", "receipt"]);
    expect(docTypesFor(true)).toEqual(DOC_TYPES);
    expect((["tax_invoice", "receipt_tax_invoice", "quotation"] as const).map(plainType)).toEqual(["invoice", "receipt", "quotation"]);
  });
});
