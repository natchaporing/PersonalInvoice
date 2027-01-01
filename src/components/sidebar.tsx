"use client";

import { ChartColumn, FileText, HandCoins, House, Settings, Users } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMessages } from "@/lib/i18n/client";
import type { Messages } from "@/lib/i18n/messages";
import { cn } from "@/lib/utils";

/** `also`: screens without their own entry, reached from tabs inside this one. */
const NAV: { href: string; key: keyof Messages["nav"]; icon: typeof FileText; also?: string[] }[] = [
  { href: "/", key: "dashboard", icon: House },
  { href: "/documents", key: "documents", icon: FileText, also: ["/payments", "/contracts"] },
  { href: "/payees/commissions", key: "payees", icon: HandCoins, also: ["/payees"] },
  { href: "/customers", key: "customers", icon: Users },
  { href: "/tax", key: "reports", icon: ChartColumn },
  { href: "/settings", key: "settings", icon: Settings, also: ["/items"] },
];

/** `reports` is the VAT report, of no use to a business that is not VAT-registered. */
export function Sidebar({ reports }: { reports: boolean }) {
  const path = usePathname();
  const m = useMessages();
  return (
    <nav aria-label={m.nav.menu} className={cn("grid px-1 py-1.5 md:sticky md:top-4 md:flex md:flex-col md:gap-0.5 md:px-4 md:py-6", reports ? "grid-cols-6" : "grid-cols-5")}>
      <div className="eyebrow mb-2 hidden px-2 md:block">{m.nav.menu}</div>
      {NAV.filter((n) => reports || n.key !== "reports").map(({ href, key, icon: Icon, also = [] }) => {
        const active = href === "/" ? path === "/" : [href, ...also].some((p) => path.startsWith(p));
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "group relative flex min-w-0 flex-col items-center gap-1 whitespace-nowrap rounded-md py-2 text-[11px] md:flex-row md:gap-2.5 md:px-2.5 md:text-[14px]",
              active ? "bg-accent font-semibold text-cobalt" : "text-foreground hover:bg-secondary",
            )}
          >
            {active && <span aria-hidden className="absolute inset-x-3 bottom-0.5 h-[3px] rounded-full bg-amber md:inset-x-auto md:inset-y-1.5 md:left-0 md:h-auto md:w-[3px]" />}
            <Icon className={cn("size-5 md:size-4", active ? "text-cobalt" : "text-muted-foreground group-hover:text-foreground")} aria-hidden />
            <span>{m.nav[key]}</span>
          </Link>
        );
      })}
    </nav>
  );
}
