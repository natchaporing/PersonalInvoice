import { ArrowRight, CircleCheck } from "lucide-react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { TodoGroup, TodoItem } from "@/lib/domain/todos";
import { docTypeLabel } from "@/lib/i18n/format";
import { getLocale, getMessages } from "@/lib/i18n/server";
import { formatTHB } from "@/lib/thai/money";

const SHOWN = 3;

/** What is waiting on the owner, each line leading straight to where it gets done. */
export async function TodoCard({ groups, vatRegistered }: { groups: TodoGroup[]; vatRegistered: boolean }) {
  const [m, locale] = await Promise.all([getMessages(), getLocale()]);
  const t = m.dashboard.todo;
  const row = (i: TodoItem) => (
    <li key={i.id}>
      <Link href={i.href} className="group flex items-center justify-between gap-3 rounded-md px-3 py-2 hover:bg-secondary">
        <span className="min-w-0">
          <span className="block truncate">{i.name}</span>
          <span className="block truncate text-[12px] text-muted-foreground">
            {[i.docType && docTypeLabel(i.docType, locale), i.number, i.installment && t.installment(i.installment, vatRegistered)].filter(Boolean).join(" · ")}
            {i.overdue && <span className="font-medium text-destructive"> · {m.dashboard.overdue}</span>}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="num">฿{formatTHB(i.amount)}</span>
          <ArrowRight className="size-4 text-muted-foreground group-hover:text-cobalt" aria-hidden />
        </span>
      </Link>
    </li>
  );
  return (
    <Card className="mb-6">
      <CardHeader><CardTitle>{t.title}</CardTitle></CardHeader>
      <CardContent>
        {groups.length === 0 ? (
          <p className="flex items-center gap-2 text-muted-foreground"><CircleCheck className="size-5 text-ok" aria-hidden /> {t.empty}</p>
        ) : (
          <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
            {groups.map((g) => (
              <section key={g.key} aria-label={t[g.key](g.items.length)} className="min-w-0">
                <h3 className="flex items-baseline justify-between gap-3 border-b pb-2 font-medium">
                  <span>
                    {t[g.key](g.items.length)}
                    {g.overdue > 0 && <span className="ml-2 text-[13px] text-destructive">{t.overdue(g.overdue)}</span>}
                  </span>
                  <span className="num shrink-0 text-[13px] text-muted-foreground">฿{formatTHB(g.amount)}</span>
                </h3>
                <ul className="-mx-3 mt-1 text-sm">{g.items.slice(0, SHOWN).map(row)}</ul>
                {g.items.length > SHOWN && (
                  <details className="text-sm">
                    <summary className="cursor-pointer py-1.5 text-cobalt">{t.more(g.items.length - SHOWN)}</summary>
                    <ul className="-mx-3">{g.items.slice(SHOWN).map(row)}</ul>
                  </details>
                )}
              </section>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
