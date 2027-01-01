"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formHelpers, formObject, type FormState, invalid, submitted } from "@/lib/domain/forms";
import type { Messages } from "@/lib/i18n/messages";
import { getMessages } from "@/lib/i18n/server";
import { requireUser } from "@/lib/supabase/server";
import { isJuristicTaxId } from "@/lib/thai/tax-id";

function profileSchema(m: Messages) {
  const f = formHelpers(m.validation);
  const t = m.profile;
  return z
  .object({
    name_th: f.reqText(t.businessNameTh, 200),
    name_en: f.optText(200),
    tax_id: f.taxId.refine((v) => !isJuristicTaxId(v), t.errIndividual),
    branch_code: f.branchCode,
    vat_registered: z.preprocess((v) => v !== "0", z.boolean()),
    address_th: f.reqText(t.addressTh, 500),
    address_en: f.optText(500),
    phone: f.optText(50),
    email: f.optText(200),
    bank_name_th: f.optText(100),
    bank_name_en: f.optText(100),
    bank_branch_th: f.optText(100),
    bank_branch_en: f.optText(100),
    bank_account_name: f.optText(200),
    bank_account_name_en: f.optText(200),
    bank_account_number: z.preprocess(
      (v) => (typeof v === "string" ? v.replace(/\D/g, "") || null : v),
      z.string().regex(/^\d{6,20}$/, t.errAccount).nullable(),
    ),
    promptpay_id: z.preprocess(
      (v) => (typeof v === "string" ? v.replace(/\D/g, "") || null : v),
      z.string().regex(/^(\d{10}|\d{13}|\d{15})$/, t.errPromptPay).nullable(),
    ),
    bank_account_type: z.preprocess((v) => (v === "" ? null : v), z.enum(["savings", "current"]).nullable()),
  })
  .superRefine((p, ctx) => {
    const bank = [p.bank_name_th, p.bank_account_name, p.bank_account_number];
    if (bank.some(Boolean) && !bank.every(Boolean)) {
      ctx.addIssue({ code: "custom", path: ["bank_account_number"], message: t.errBankTogether });
    }
  });
}

export async function saveProfile(_: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const m = await getMessages();
  const parsed = profileSchema(m).safeParse(formObject(form));
  if (!parsed.success) return invalid(form, parsed.error.issues, m.validation.fixFields);
  const { error } = await supabase.from("business_profiles").upsert({ owner_id: user.id, ...parsed.data });
  if (error) return { error: error.message, values: submitted(form) };
  revalidatePath("/", "layout");
  return { message: m.profile.saved };
}
