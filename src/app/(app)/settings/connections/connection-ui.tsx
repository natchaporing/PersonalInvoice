"use client";

import { Copy } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/lib/i18n/client";
import { disconnect } from "./actions";

export function CopyUrl({ url }: { url: string }) {
  const m = useMessages();
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-md border bg-background px-3 py-2 text-sm">{url}</code>
      <Button type="button" variant="outline" onClick={() => navigator.clipboard.writeText(url).then(() => setCopied(true))}>
        <Copy aria-hidden /> {copied ? m.mcp.copied : m.mcp.copy}
      </Button>
    </div>
  );
}

export function Disconnect({ id, client }: { id: string; client: string }) {
  const m = useMessages();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <div className="flex items-center gap-2">
      {error && <span role="alert" className="text-sm text-destructive">{error}</span>}
      <Button
        type="button" variant="outline" size="sm" disabled={pending} aria-label={`${m.mcp.disconnect} ${client}`}
        onClick={() => start(async () => setError((await disconnect(id)).error))}
      >
        {m.mcp.disconnect}
      </Button>
    </div>
  );
}
