// The connector end to end: register, consent, token, then a receipt made from an invoice.
// Needs a server with MCP_SECRET and an owner with a business profile:
// BASE_URL=http://localhost:3300 OWNER_EMAIL=... OWNER_PASSWORD=... CHROMIUM_PATH=... node e2e/mcp-receipt.mjs
import { createHash, randomBytes } from "node:crypto";
import { chromium } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3300";
const EMAIL = process.env.OWNER_EMAIL, PASSWORD = process.env.OWNER_PASSWORD;
const log = (...a) => console.log("•", ...a);
const fail = (msg) => { throw new Error(msg); };
const REDIRECT = `${BASE}/callback-test`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--no-proxy-server"] });
try {
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: "lang", value: "en", url: BASE }]);
  const page = await ctx.newPage();

  // 1. Connect
  const reg = await (await fetch(`${BASE}/api/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "E2E", redirect_uris: [REDIRECT] }) })).json();
  const verifier = randomBytes(32).toString("base64url");
  const q = new URLSearchParams({ client_id: reg.client_id, redirect_uri: REDIRECT, response_type: "code", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
  await page.goto(`${BASE}/oauth/authorize?${q}`);
  await page.locator("#email").fill(EMAIL);
  await page.locator("#password").fill(PASSWORD);
  await page.getByRole("button", { name: "Allow" }).click();
  await page.waitForURL((u) => u.searchParams.has("code"));
  const code = new URL(page.url()).searchParams.get("code");
  const tok = await (await fetch(`${BASE}/api/oauth/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: reg.client_id, code, code_verifier: verifier, redirect_uri: REDIRECT }) })).json();
  if (!tok.access_token) fail(`no token: ${JSON.stringify(tok)}`);
  const call = async (name, args) => {
    const r = await (await fetch(`${BASE}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok.access_token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json();
    if (!r.result) fail(`${name}: ${JSON.stringify(r)}`);
    return r.result.isError ? { error: r.result.content[0].text } : JSON.parse(r.result.content[0].text);
  };
  log("connected through the consent page");

  // 2. An issued invoice without VAT, then part of its money
  const { customers } = await call("search_customers", {});
  const draft = await call("create_draft_document", { type: "invoice", customer_id: customers[0].id, lines: [{ description_th: "งานทดสอบ", quantity: 1, unit_price: 1000, vat_percent: 0 }] });
  const id = draft.document.id;
  if (!/only an issued or paid invoice/.test((await call("create_receipt_from_invoice", { invoice_id: id })).error ?? "")) fail("a draft invoice must not get a receipt");
  await page.goto(`${BASE}/login`);
  await page.locator("input[type=email]").fill(EMAIL);
  await page.locator("input[type=password]").fill(PASSWORD);
  await page.locator("form button[type=submit]").last().click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  await page.goto(`${BASE}/documents/${id}`);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.getByText(/Issued and signed\.|Issued\. The signed PDF/).waitFor({ timeout: 60_000 });
  await page.reload();
  const number = (await page.locator("h1").textContent())?.trim();
  await page.getByRole("button", { name: "Record payment" }).click(); // default amount = balance
  await page.getByText(/document is now paid/).waitFor();

  // 3. The same through create_draft_document with the invoice as ref_document_id: linked, lines from the invoice
  const viaDraft = (over) => call("create_draft_document", { type: "receipt", customer_id: customers[0].id, ref_document_id: id, lines: [{ description_th: "ไม่ใช้", quantity: 1, unit_price: 5 }], ...over });
  if (!/not an invoice/.test((await viaDraft({ ref_document_id: customers[0].id })).error ?? "")) fail("ref_document_id must be an invoice");
  if (!/another customer/.test((await viaDraft({ customer_id: id })).error ?? "")) fail("the customer must match the invoice");
  const d = await viaDraft({});
  if (!d.created || d.receipt?.type !== "receipt" || d.receipt.total !== 1000 || !d.receipt.notes.includes(number)) fail(`receipt via draft: ${JSON.stringify(d)}`);
  if ((await viaDraft({})).receipt.id !== d.receipt.id) fail("a second draft call should return the same receipt");
  await call("delete_draft_document", { id: d.receipt.id });

  // 4. The receipt: by number, linked, and only one
  const r = await call("create_receipt_from_invoice", { invoice_number: number });
  if (!r.created || r.receipt?.type !== "receipt" || r.receipt.status !== "draft" || r.receipt.total !== 1000 || r.warnings.length) fail(`receipt: ${JSON.stringify(r)}`);
  if (!/Received \d+ \w+ \d{4}/.test(r.receipt.notes) || !r.receipt.notes.includes(number)) fail(`receipt notes: ${r.receipt.notes}`);
  const again = await call("create_receipt_from_invoice", { invoice_id: id });
  if (again.created || again.receipt.id !== r.receipt.id) fail("a second call should return the same receipt");
  if (!(await call("create_receipt_from_invoice", {})).error) fail("one of id or number is required");
  const full = await call("get_document", { id: r.receipt.id });
  if (full.lines.length !== 1 || full.lines[0].amount !== 1000 || full.activity[0].via !== "claude") fail(`receipt document: ${JSON.stringify(full)}`);
  await page.goto(`${BASE}/documents/${id}`);
  await page.locator(`a[href="/documents/${r.receipt.id}"]`).first().waitFor();
  log("receipt made from the invoice, linked to it, once", number);
  console.log("\nMCP RECEIPT PASSED");
} finally {
  await browser.close();
}
