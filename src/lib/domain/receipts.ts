import { formatDateEN, formatDateTH } from "@/lib/thai/thai-date";

/** What a receipt prints under its lines: the invoice it settles and the day(s) the money came in. */
export function receiptNotes(invoiceNumber: string, paidOn: string[]): string {
  const days = [...new Set(paidOn)].sort();
  const first = `ชำระตามใบแจ้งหนี้ ${invoiceNumber} · Paid against invoice ${invoiceNumber}`;
  return days.length ? `${first}\nรับเงินวันที่ ${days.map(formatDateTH).join(", ")} · Received ${days.map(formatDateEN).join(", ")}` : first;
}
