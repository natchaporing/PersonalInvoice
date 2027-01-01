"use client";

import { usePathname } from "next/navigation";
import { SectionTabs } from "@/components/section-tabs";
import { useMessages } from "@/lib/i18n/client";

/** Documents, the money received on them, and their contracts. */
export function DocumentsTabs() {
  const path = usePathname();
  const m = useMessages();
  return (
    <SectionTabs
      label={m.nav.documents}
      tabs={[
        { href: "/documents", label: m.nav.allDocuments, active: path === "/documents" },
        { href: "/payments", label: m.payments.title, active: path === "/payments" },
        { href: "/contracts", label: m.contracts.title, active: path === "/contracts" },
      ]}
    />
  );
}
