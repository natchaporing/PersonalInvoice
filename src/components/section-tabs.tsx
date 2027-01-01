"use client";

import Link from "next/link";
import { cn } from "@/lib/utils";

/** The tab row under a page heading, for screens that share one menu entry. */
export function SectionTabs({ label, tabs }: { label: string; tabs: { href: string; label: string; active: boolean }[] }) {
  return (
    <nav aria-label={label} className="mb-6 flex gap-1 overflow-x-auto overflow-y-hidden border-b">
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={t.active ? "page" : undefined}
          className={cn("border-b-2 px-3 py-2 text-sm whitespace-nowrap", t.active ? "border-cobalt font-semibold text-cobalt" : "border-transparent text-muted-foreground hover:text-foreground")}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
