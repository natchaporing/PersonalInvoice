"use server";

import { redirect } from "next/navigation";
import { getMessages } from "@/lib/i18n/server";
import { randomToken, seal, sha256 } from "@/lib/mcp/crypto";
import { SCOPE } from "@/lib/mcp/oauth";
import { anonClient, clientFor, type StoredSession } from "@/lib/mcp/session";
import { checkAuthorizeRequest, withParams } from "./request";

export interface ConsentState {
  error?: string;
  email?: string;
}

/** The owner allows the app: sign in afresh (a session of the app's own, separate from the browser's) and send back a code. */
export async function allow(_: ConsentState, form: FormData): Promise<ConsentState> {
  const m = await getMessages();
  const checked = await checkAuthorizeRequest(form);
  if (!checked.ok) return checked.fatal ? { error: m.mcp.badClient } : redirect(checked.redirect);
  const { req } = checked;
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");

  const { data, error } = await anonClient().auth.signInWithPassword({ email, password });
  if (error || !data.session) return { error: m.mcp.wrongPassword, email };
  const s = data.session;
  const session: StoredSession = { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at ?? Math.floor(Date.now() / 1000) + 3600 };

  const code = randomToken();
  const { error: codeErr } = await clientFor(s.access_token).rpc("mcp_create_code", {
    p_code_hash: sha256(code), p_client_id: req.clientId, p_redirect_uri: req.redirectUri, p_challenge: req.codeChallenge,
    p_scope: SCOPE, p_session: seal(session),
  });
  if (codeErr) return { error: codeErr.message, email };
  redirect(withParams(req.redirectUri, { code, state: req.state }));
}

export async function deny(form: FormData) {
  const checked = await checkAuthorizeRequest(form);
  if (!checked.ok) return checked.fatal ? redirect("/") : redirect(checked.redirect);
  redirect(withParams(checked.req.redirectUri, { error: "access_denied", state: checked.req.state }));
}
