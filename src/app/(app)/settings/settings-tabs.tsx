"use client";

import { usePathname } from "next/navigation";
import { SectionTabs } from "@/components/section-tabs";
import { useMessages } from "@/lib/i18n/client";

export function SettingsTabs({ billing, connections }: { billing: boolean; connections: boolean }) {
  const path = usePathname();
  const m = useMessages();
  const tab = (href: string, label: string) => ({ href, label, active: href === "/settings" ? path === href : path.startsWith(href) });
  return (
    <SectionTabs
      label={m.settings.title}
      tabs={[
        tab("/settings", m.settings.tabProfile),
        tab("/items", m.items.title),
        ...(connections ? [tab("/settings/connections", m.mcp.tab)] : []),
        ...(billing ? [tab("/settings/billing", m.settings.tabBilling)] : []),
      ]}
    />
  );
}
