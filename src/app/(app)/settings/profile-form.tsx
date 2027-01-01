"use client";

import { useActionState, useState } from "react";
import { BankPicker } from "@/components/bank-picker";
import { Field, FormMessage, SubmitButton } from "@/components/form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import type { FormState } from "@/lib/domain/forms";
import { useMessages } from "@/lib/i18n/client";
import type { Tables } from "@/lib/supabase/database.types";
import { type Bank, findBankByName } from "@/lib/thai/banks";
import { saveProfile } from "./actions";

export function ProfileForm({
  profile,
  defaults,
}: {
  profile: Tables<"business_profiles"> | null;
  /** Prefill for a new profile, from what was given at sign-up. */
  defaults?: Partial<Record<keyof Tables<"business_profiles">, string>>;
}) {
  const [state, action] = useActionState<FormState, FormData>(saveProfile, {});
  const e = state.fieldErrors ?? {};
  const t = useMessages().profile;
  const v = (k: keyof Tables<"business_profiles">) => state.values?.[k] ?? (profile?.[k] as string | null | undefined) ?? (profile ? "" : defaults?.[k]) ?? "";
  const [bankTh, setBankTh] = useState(v("bank_name_th"));
  const [bankEn, setBankEn] = useState(v("bank_name_en"));
  const picked = findBankByName(bankTh, bankEn);
  const choose = (b: Bank) => {
    setBankTh(b.th);
    setBankEn(b.en);
  };

  return (
    <form action={action} className="grid max-w-4xl gap-5">
      <Card>
        <CardHeader>
          <CardTitle>{t.business}</CardTitle>
          <CardDescription>{t.businessNote}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label={t.nameTh} htmlFor="name_th" error={e.name_th}>
            <Input id="name_th" name="name_th" defaultValue={v("name_th")} required />
          </Field>
          <Field label={t.nameEn} htmlFor="name_en" error={e.name_en}>
            <Input id="name_en" name="name_en" defaultValue={v("name_en")} />
          </Field>
          <Field label={t.taxId} htmlFor="tax_id" error={e.tax_id} hint={t.taxIdHint}>
            <Input id="tax_id" name="tax_id" inputMode="numeric" className="num" defaultValue={v("tax_id")} required />
          </Field>
          <Field label={t.branch} htmlFor="branch_code" error={e.branch_code} hint={t.branchHint}>
            <Input id="branch_code" name="branch_code" inputMode="numeric" className="num" defaultValue={v("branch_code") || "00000"} />
          </Field>
          <Field label={t.vatStatus} htmlFor="vat_registered" hint={t.vatStatusHint} className="sm:col-span-2">
            <NativeSelect id="vat_registered" name="vat_registered" key={String(profile?.vat_registered)} defaultValue={state.values?.vat_registered ?? (profile?.vat_registered === false ? "0" : "1")}>
              <option value="0">{t.vatNo}</option>
              <option value="1">{t.vatYes}</option>
            </NativeSelect>
          </Field>
          <Field label={t.addressTh} htmlFor="address_th" error={e.address_th} className="sm:col-span-2">
            <Textarea id="address_th" name="address_th" rows={2} defaultValue={v("address_th")} required />
          </Field>
          <Field label={t.addressEn} htmlFor="address_en" error={e.address_en} className="sm:col-span-2">
            <Textarea id="address_en" name="address_en" rows={2} defaultValue={v("address_en")} />
          </Field>
          <Field label={t.phone} htmlFor="phone" error={e.phone}>
            <Input id="phone" name="phone" type="tel" defaultValue={v("phone")} />
          </Field>
          <Field label={t.email} htmlFor="email" error={e.email}>
            <Input id="email" name="email" type="email" defaultValue={v("email")} />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t.bankAccount}</CardTitle>
          <CardDescription>{t.bankAccountNote}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5 sm:col-span-2">
            <span className="text-[13px] font-medium leading-none">{t.chooseBank}</span>
            <BankPicker selected={picked} onSelect={choose} />
            <p className="text-[12px] text-muted-foreground">{t.bankSearchHint}</p>
          </div>
          <Field label={t.bankTh} htmlFor="bank_name_th" error={e.bank_name_th}>
            <Input id="bank_name_th" name="bank_name_th" value={bankTh} onChange={(ev) => setBankTh(ev.target.value)} />
          </Field>
          <Field label={t.bankEn} htmlFor="bank_name_en" error={e.bank_name_en}>
            <Input id="bank_name_en" name="bank_name_en" value={bankEn} onChange={(ev) => setBankEn(ev.target.value)} />
          </Field>
          <Field label={t.bankBranchTh} htmlFor="bank_branch_th" error={e.bank_branch_th}>
            <Input id="bank_branch_th" name="bank_branch_th" defaultValue={v("bank_branch_th")} />
          </Field>
          <Field label={t.bankBranchEn} htmlFor="bank_branch_en" error={e.bank_branch_en}>
            <Input id="bank_branch_en" name="bank_branch_en" defaultValue={v("bank_branch_en")} />
          </Field>
          <Field label={t.accountNameTh} htmlFor="bank_account_name" error={e.bank_account_name}>
            <Input id="bank_account_name" name="bank_account_name" defaultValue={v("bank_account_name")} />
          </Field>
          <Field label={t.accountNameEn} htmlFor="bank_account_name_en" error={e.bank_account_name_en}>
            <Input id="bank_account_name_en" name="bank_account_name_en" defaultValue={v("bank_account_name_en")} />
          </Field>
          <Field label={t.accountNumber} htmlFor="bank_account_number" error={e.bank_account_number}>
            <Input id="bank_account_number" name="bank_account_number" inputMode="numeric" className="num" defaultValue={v("bank_account_number")} />
          </Field>
          <Field label={t.accountType} htmlFor="bank_account_type" error={e.bank_account_type}>
            <NativeSelect id="bank_account_type" name="bank_account_type" defaultValue={v("bank_account_type")}>
              <option value="">—</option>
              <option value="savings">{t.savings}</option>
              <option value="current">{t.current}</option>
            </NativeSelect>
          </Field>
          <Field label={t.promptPay} htmlFor="promptpay_id" error={e.promptpay_id} hint={t.promptPayHint}>
            <Input id="promptpay_id" name="promptpay_id" inputMode="numeric" className="num" defaultValue={v("promptpay_id")} />
          </Field>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton>{t.save}</SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
