import { describe, expect, it } from "vitest";
import { receiptNotes } from "./receipts";

describe("receiptNotes", () => {
  it("names the invoice and each day money came in once, in order", () => {
    expect(receiptNotes("INV2026-0001", ["2026-12-29", "2026-10-17", "2026-10-17"])).toBe(
      "ชำระตามใบแจ้งหนี้ INV2026-0001 · Paid against invoice INV2026-0001\nรับเงินวันที่ 17 ตุลาคม พ.ศ. 2569, 29 ธันวาคม พ.ศ. 2569 · Received 17 October 2026, 29 December 2026",
    );
  });
  it("leaves the date out when no payment is recorded", () => {
    expect(receiptNotes("INV1", [])).toBe("ชำระตามใบแจ้งหนี้ INV1 · Paid against invoice INV1");
  });
});
