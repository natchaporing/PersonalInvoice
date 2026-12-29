import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { type ActivityEntry, formatActivityTime } from "@/lib/data/activity";
import type { Locale } from "@/lib/i18n/config";
import type { Messages } from "@/lib/i18n/messages";

/** Every change to the document, newest first (server component). */
export function ActivityPanel({ entries, locale, m }: { entries: ActivityEntry[]; locale: Locale; m: Messages }) {
  const t = m.activity;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t.title}</CardTitle>
        <CardDescription>{t.note}</CardDescription>
      </CardHeader>
      <CardContent>
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t.empty}</p>
        ) : (
          <ol className="relative grid gap-3 border-l pl-4">
            {entries.map((e) => (
              <li key={e.id} className="relative text-sm">
                <span aria-hidden className="absolute top-1.5 -left-[21px] size-2 rounded-full bg-muted-foreground/60" />
                <div>{e.text}</div>
                <div className="text-[12px] text-muted-foreground">
                  <time dateTime={e.at}>{formatActivityTime(e.at, locale)}</time>
                  {t.via[e.via] && <span className="ml-2 rounded bg-muted px-1.5 py-0.5">{t.via[e.via]}</span>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
