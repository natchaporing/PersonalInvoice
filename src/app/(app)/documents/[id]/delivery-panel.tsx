"use client";

import { CheckCircle2, Printer } from "lucide-react";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { FormState } from "@/lib/domain/forms";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { markDelivered } from "../actions";

/** A tax document's original reaches the buyer on paper; an emailed PDF is only a copy. Records the hand-over. */
export function DeliveryPanel({ id, deliveredVia, deliveredAt }: { id: string; deliveredVia: string | null; deliveredAt: string | null }) {
  const m = useMessages();
  const t = m.docs.delivery;
  const locale = useLocale();
  const [state, setState] = useState<FormState>({});
  const [pending, start] = useTransition();
  const mark = (via: "paper" | null) => start(async () => setState(await markDelivered(id, via)));
  const when = deliveredAt ? new Date(deliveredAt).toLocaleString(locale === "th" ? "th-TH" : "en-GB", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" }) : "";

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-3 text-sm">
        {deliveredVia ? (
          <>
            <span className="inline-flex items-center gap-1.5 text-ok">
              <CheckCircle2 className="size-4" aria-hidden /> {deliveredVia === "paper" ? t.donePaper(when) : t.doneEmail(when)}
            </span>
            <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => mark(null)}>{m.actions.undo}</Button>
          </>
        ) : (
          <>
            <p className="flex min-w-0 flex-1 basis-64 items-start gap-2 text-muted-foreground"><Printer className="mt-0.5 size-4 shrink-0 text-cobalt" aria-hidden /> {t.note}</p>
            <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => mark("paper")}>{t.markPaper}</Button>
          </>
        )}
        <FormMessage state={state} />
      </CardContent>
    </Card>
  );
}
