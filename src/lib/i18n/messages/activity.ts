// Document activity log (Document page → Activity, and the MCP get_document result).
// English defines the shape; Thai must match it.

type D = Record<string, unknown>;
type Label = (d: D, money: (satang: unknown) => string, type: (t: unknown) => string) => string;

const s = (v: unknown) => (v == null ? "" : String(v));

const en = {
  activity: {
    title: "Activity",
    note: "Every change to this document, newest first.",
    empty: "No activity recorded yet.",
    via: { claude: "via Claude", customer: "by the client" } as Record<string, string | undefined>,
    deliveredVia: { paper: "paper", etax_email: "e-Tax Invoice by Email" } as Record<string, string>,
    status: { draft: "draft", issued: "issued", paid: "paid", void: "void" } as Record<string, string>,
    actions: {
      created: (d, money) => `Draft created · ฿${money(d.total)}`,
      edited: (d, money) => (d.total != null ? `Draft edited · ฿${money(d.total_before)} → ฿${money(d.total)}` : "Draft edited") + (d.customer ? ` · customer ${s(d.customer)}` : ""),
      issued: (d) => `Issued as ${s(d.number)}` + (d.incomplete_buyer ? " (buyer details incomplete)" : ""),
      signed: () => "PDF created and signed",
      etax_generated: (d) => "e-Tax Invoice file created" + (d.testCert ? " (test certificate)" : ""),
      delivered: (d) => `Marked delivered (${s(d.via)})`,
      delivery_cleared: () => "Delivery mark removed",
      payment: (d, money) => `Payment recorded · ฿${money(d.amount)}`,
      payment_date: (d) => `Payment date changed · ${s(d.from)} → ${s(d.to)}`,
      paid: () => "Fully paid",
      voided: () => "Voided",
      status: (d) => `Status ${s(d.from)} → ${s(d.to)}`,
      wht_certificate: (d, money) => `Withholding certificate received` + (d.certificate_no ? ` ${s(d.certificate_no)}` : "") + ` · ฿${money(d.wht)}`,
      derived: (d, money, type) => `${type(d.type)} created from this document · ฿${money(d.total)}`,
      deleted: (d, money, type) => `${type(d.type)} draft deleted · ฿${money(d.total)}`,
      installment_plan: (d) => `Installment plan saved (${Array.isArray(d.parts) ? d.parts.length : 0} parts)`,
      installment_plan_removed: () => "Installment plan removed",
      commission_added: (d, money) => `Commission added · ${s(d.payee)} ฿${money(d.amount)}`,
      commission_edited: (d, money) => `Commission changed · ${s(d.payee)} ฿${money(d.amount)}`,
      commission_paid: (d, money) => `Commission paid · ${s(d.payee)} ฿${money(d.amount)}` + (d.reference ? ` (${s(d.reference)})` : ""),
      commission_unpaid: (d) => `Commission payment undone · ${s(d.payee)}`,
      commission_deleted: (d, money) => `Commission removed · ${s(d.payee)} ฿${money(d.amount)}`,
      contract_created: (d) => `Contract ${s(d.number)} created`,
      contract_sent: (d) => `Contract ${s(d.number)} sent for signing`,
      contract_reopened: (d) => `Contract ${s(d.number)} reopened for editing`,
      contract_signed: (d) => `Contract ${s(d.number)} signed` + (d.signed_via === "online" ? " online" : d.signed_via === "paper" ? " on paper" : "") + (d.signer ? ` by ${s(d.signer)}` : ""),
      contract_voided: (d) => `Contract ${s(d.number)} voided`,
      contract_deleted: (d) => `Contract ${s(d.number)} deleted`,
    } as Record<string, Label>,
  },
};

export type ActivityMessages = (typeof en)["activity"];

const th: { activity: ActivityMessages } = {
  activity: {
    title: "ประวัติการทำงาน",
    note: "ทุกการเปลี่ยนแปลงของเอกสารนี้ ล่าสุดอยู่บน",
    empty: "ยังไม่มีประวัติ",
    via: { claude: "ผ่าน Claude", customer: "โดยลูกค้า" },
    deliveredVia: { paper: "กระดาษ", etax_email: "e-Tax Invoice by Email" },
    status: { draft: "ร่าง", issued: "ออกแล้ว", paid: "ชำระแล้ว", void: "ยกเลิก" },
    actions: {
      created: (d, money) => `สร้างฉบับร่าง · ฿${money(d.total)}`,
      edited: (d, money) => (d.total != null ? `แก้ไขฉบับร่าง · ฿${money(d.total_before)} → ฿${money(d.total)}` : "แก้ไขฉบับร่าง") + (d.customer ? ` · ลูกค้า ${s(d.customer)}` : ""),
      issued: (d) => `ออกเอกสารเลขที่ ${s(d.number)}` + (d.incomplete_buyer ? " (ข้อมูลผู้ซื้อไม่ครบ)" : ""),
      signed: () => "สร้างและลงนาม PDF",
      etax_generated: (d) => "สร้างไฟล์ e-Tax Invoice" + (d.testCert ? " (ใบรับรองทดสอบ)" : ""),
      delivered: (d) => `บันทึกว่าส่งแล้ว (${s(d.via)})`,
      delivery_cleared: () => "ยกเลิกการบันทึกส่ง",
      payment: (d, money) => `บันทึกรับชำระ · ฿${money(d.amount)}`,
      payment_date: (d) => `แก้วันที่รับเงิน · ${s(d.from)} → ${s(d.to)}`,
      paid: () => "ชำระครบแล้ว",
      voided: () => "ยกเลิกเอกสาร",
      status: (d) => `เปลี่ยนสถานะ ${s(d.from)} → ${s(d.to)}`,
      wht_certificate: (d, money) => `รับหนังสือรับรองหัก ณ ที่จ่าย` + (d.certificate_no ? ` ${s(d.certificate_no)}` : "") + ` · ฿${money(d.wht)}`,
      derived: (d, money, type) => `สร้าง${type(d.type)}จากเอกสารนี้ · ฿${money(d.total)}`,
      deleted: (d, money, type) => `ลบฉบับร่าง${type(d.type)} · ฿${money(d.total)}`,
      installment_plan: (d) => `บันทึกแผนแบ่งงวด (${Array.isArray(d.parts) ? d.parts.length : 0} งวด)`,
      installment_plan_removed: () => "ลบแผนแบ่งงวด",
      commission_added: (d, money) => `เพิ่มค่านายหน้า · ${s(d.payee)} ฿${money(d.amount)}`,
      commission_edited: (d, money) => `แก้ไขค่านายหน้า · ${s(d.payee)} ฿${money(d.amount)}`,
      commission_paid: (d, money) => `จ่ายค่านายหน้า · ${s(d.payee)} ฿${money(d.amount)}` + (d.reference ? ` (${s(d.reference)})` : ""),
      commission_unpaid: (d) => `ยกเลิกการจ่ายค่านายหน้า · ${s(d.payee)}`,
      commission_deleted: (d, money) => `ลบค่านายหน้า · ${s(d.payee)} ฿${money(d.amount)}`,
      contract_created: (d) => `สร้างสัญญา ${s(d.number)}`,
      contract_sent: (d) => `ส่งสัญญา ${s(d.number)} ให้ลงนาม`,
      contract_reopened: (d) => `เปิดสัญญา ${s(d.number)} กลับมาแก้ไข`,
      contract_signed: (d) => `ลงนามสัญญา ${s(d.number)}` + (d.signed_via === "online" ? " ออนไลน์" : d.signed_via === "paper" ? " บนกระดาษ" : "") + (d.signer ? ` โดย ${s(d.signer)}` : ""),
      contract_voided: (d) => `ยกเลิกสัญญา ${s(d.number)}`,
      contract_deleted: (d) => `ลบสัญญา ${s(d.number)}`,
    },
  },
};

export const activity = { en, th };
