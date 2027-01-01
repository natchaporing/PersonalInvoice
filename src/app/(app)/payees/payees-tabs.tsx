"use client";

import { usePathname } from "next/navigation";
import { SectionTabs } from "@/components/section-tabs";
import { useMessages } from "@/lib/i18n/client";

/** The commissions owed and paid by quotation on one page, payee profiles on the other. */
export function PayeesTabs() {
  const path = usePathname();
  const t = useMessages().payees;
  return (
    <SectionTabs
      label={t.title}
      tabs={[
        { href: "/payees/commissions", label: t.tabCommissions, active: path === "/payees/commissions" },
        { href: "/payees", label: t.tabProfiles, active: path === "/payees" },
      ]}
    />
  );
}
