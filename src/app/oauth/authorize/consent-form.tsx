"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMessages } from "@/lib/i18n/client";
import { allow, type ConsentState, deny } from "./actions";

export function ConsentForm({ hidden, email }: { hidden: Record<string, string>; email?: string }) {
  const m = useMessages();
  const [state, action, pending] = useActionState<ConsentState, FormData>(allow, { email });
  const fields = Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
  return (
    <div className="mt-5 grid gap-3">
      <form action={action} className="grid gap-3">
        {fields}
        <div className="grid gap-1.5">
          <Label htmlFor="email">{m.mcp.email}</Label>
          <Input id="email" name="email" type="email" autoComplete="email" defaultValue={state.email} required />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="password">{m.mcp.password}</Label>
          <Input id="password" name="password" type="password" autoComplete="current-password" required />
        </div>
        {state.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
        <Button type="submit" disabled={pending}>{pending ? m.mcp.wait : m.mcp.allow}</Button>
      </form>
      <form action={deny}>
        {fields}
        <Button type="submit" variant="outline" className="w-full" disabled={pending}>{m.mcp.deny}</Button>
      </form>
    </div>
  );
}
