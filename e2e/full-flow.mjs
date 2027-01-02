// End-to-end run of the whole business flow against a running app + Supabase (use supabase/local).
// Usage: BASE_URL=http://localhost:3100 CHROMIUM_PATH=... node e2e/full-flow.mjs [screenshotDir]
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const MAIL = process.env.MAILPIT_URL ?? "http://localhost:8025"; // local Supabase stack catches auth email here
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const email = `owner-${randomBytes(4).toString("hex")}@example.com`;
const password = "correct-horse-battery";
const log = (...a) => console.log("•", ...a);
const psqlRaw = (sql) => spawnSync("docker", ["exec", "-e", `PGPASSWORD=${process.env.LOCAL_DB_PASSWORD ?? ""}`, "personalinvoice-local-db-1", "psql", "-h", "127.0.0.1", "-U", "supabase_admin", "-d", "postgres", "-Atc", sql], { encoding: "utf8" });
const fail = (msg) => { throw new Error(msg); };

/** Waits until `count` emails to `to` exist in Mailpit; returns their confirmation links, newest first. */
async function confirmationLinks(to, count = 1) {
  for (let i = 0; i < 40; i++) {
    const found = await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)).json();
    if ((found.messages?.length ?? 0) >= count) {
      const links = [];
      for (const m of found.messages) {
        const msg = await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json();
        const hit = /https?:\/\/[^\s"'<>]*\/verify\?[^\s"'<>]*/.exec(`${msg.HTML}\n${msg.Text}`);
        if (hit) links.push(hit[0].replace(/&amp;/g, "&"));
      }
      if (links.length >= count) return links;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`expected ${count} confirmation emails for ${to}`);
}
const confirmationLink = async (to, count = 1) => (await confirmationLinks(to, count))[0];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--no-proxy-server"] });
/** Opens the actions folded under More on a document page. */
const openMore = () => page.getByRole("button", { name: "More", exact: true }).click();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
// The flow below reads English labels; the Thai UI is checked explicitly where the language is switched.
await ctx.addCookies([{ name: "lang", value: "en", url: BASE }]);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => { if (r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

try {
  // 0. The bare address shows the landing page; its trial button leads to registration
  await page.goto(`${BASE}/`);
  await page.waitForURL(/\/welcome$/);
  await page.getByRole("heading", { level: 1, name: /tax invoices/ }).waitFor();
  // Switch to Thai: the page, its <html lang> and the choice survive a reload
  await page.getByRole("button", { name: /TH/ }).click();
  await page.getByRole("heading", { level: 1, name: /ใบกำกับภาษี/ }).waitFor();
  await page.reload();
  if ((await page.evaluate(() => document.documentElement.lang)) !== "th") fail("html lang should follow the chosen language");
  if (await page.getByText(/รับรองโดยกรมสรรพากร|approved by the Revenue|ใช้ได้ตามกฎหมายไหม|Is a PDF tax invoice legal|ใช้ได้ตามกฎหมาย$/).count()) fail("landing page must not claim RD approval or that a plain PDF tax invoice is valid");
  await shot("00-welcome-th");
  await page.getByRole("button", { name: /EN/ }).click();
  await page.getByRole("heading", { level: 1, name: /tax invoices/ }).waitFor();
  await shot("00-welcome");
  await page.getByRole("link", { name: /Start your 30-day free trial/ }).first().click();
  await page.waitForURL(/\/register$/);
  log("landing page shows the positioning and leads to the trial");

  // 1. Signed-out visitors are sent to /login
  await page.goto(`${BASE}/documents`);
  if (!page.url().includes("/login")) fail(`expected redirect to /login, got ${page.url()}`);
  await shot("01-login");

  // 2. Register (individuals only, 30-day trial): company IDs, bad checksums and missing consent are refused
  await page.getByRole("link", { name: "Start a 30-day free trial" }).click();
  await page.waitForURL(/\/register/);
  const submit = page.getByRole("button", { name: "Start your 30-day free trial" });
  const fillRegister = async (taxId, terms) => {
    await page.getByLabel("Your name").fill("ณัฐชา ใจดี");
    await page.getByLabel("Personal tax ID").fill(taxId);
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Confirm email").fill(email);
    await page.getByLabel("Password").fill(password);
    if (terms) await page.getByLabel(/I agree to the terms/).check();
    await submit.click();
  };
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Confirm email").fill(email.replace("owner-", "ownr-"));
  await page.getByText("The two email addresses don't match").waitFor();
  if (!(await submit.isDisabled())) fail("submit should be disabled while emails differ");
  await shot("01a-register");
  await fillRegister("0105561000001", true);
  await page.getByText("Tra is for individuals for now. Company accounts are coming later.").waitFor();
  await fillRegister("1101700123457", true);
  await page.getByText("That tax ID doesn't look right. Check the 13 digits.").waitFor();
  await fillRegister("1-1017-00123-45-6", false);
  await page.getByText("Please accept the terms and privacy notice").waitFor();
  await fillRegister("1-1017-00123-45-6", true);
  await page.getByText(`We sent a confirmation link to ${email}`).waitFor();
  if (!page.url().includes("/register")) fail("should stay on /register until confirmed");
  await shot("01b-check-your-email");

  // Sign in before confirming is refused with a resend option
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByText(/confirm your email first/i).waitFor();

  // Resend delivers a second email; either link confirms the account
  await new Promise((r) => setTimeout(r, 2500)); // local throttle is 2s (hosted: 60s)
  await page.getByRole("button", { name: /send the confirmation email again/i }).click();
  await page.getByText(/sent again to/i).waitFor();
  // The resent email finishes with tokens in the URL fragment: the login page signs the user in from it
  const [resentLink, firstLink] = await confirmationLinks(email, 2);
  await page.goto(resentLink);
  await page.waitForURL(/\/settings\?confirmed=1/);
  await page.getByText("Email confirmed. Welcome!").waitFor();
  log("registered, confirmed by the resent email link", email);
  // The trial starts at sign-up, and Settings is prefilled from the registration
  await page.getByText("Free trial: 30 days left").waitFor();
  if ((await page.getByLabel("Name (Thai)").first().inputValue()) !== "ณัฐชา ใจดี") fail("profile name should be prefilled from sign-up");
  if ((await page.getByLabel("Tax ID", { exact: true }).first().inputValue()) !== "1101700123456") fail("profile tax ID should be prefilled from sign-up");
  log("30-day trial started; profile prefilled from sign-up");

  // The original link (PKCE, already used or superseded) in a fresh browser: clear message, no crash
  const stale = await browser.newContext();
  const sp = await stale.newPage();
  await sp.goto(firstLink);
  await sp.waitForURL(/\/login|\/settings/);
  if (sp.url().includes("/login")) {
    await sp.getByText(/confirmation link is invalid or has expired|Sign in/).first().waitFor();
    log("used link lands on /login with a clear message");
  } else {
    log("original link also signs in (unused PKCE code)");
  }
  await stale.close();

  // 3. Business profile with bank account
  const fill = async (label, value) => page.getByLabel(label, { exact: true }).first().fill(value);
  await fill("Name (Thai)", "สตูดิโอ ณัฐชา");
  await fill("Name (English)", "Natcha Studio");
  await fill("Tax ID", "1-1017-00123-45-6");
  await fill("Address (Thai)", "88 ถนนพระราม 9 แขวงห้วยขวาง เขตห้วยขวาง กรุงเทพมหานคร 10310");
  await fill("Address (English)", "88 Rama 9 Rd., Huai Khwang, Bangkok 10310");
  await fill("Email", "billing@natcha.example");
  // Bank list: search filters by Thai / English / short name; picking fills both name fields
  const bankSearch = page.getByRole("combobox", { name: "Search bank" });
  await bankSearch.fill("zzzz");
  await page.getByText("No bank matches").waitFor();
  await bankSearch.fill("scb");
  await page.getByRole("option", { name: /Siam Commercial Bank/ }).waitFor();
  const scbFirst = (await page.getByRole("listbox").getByRole("option").first().textContent()) ?? "";
  if (!/Siam Commercial/.test(scbFirst)) fail("SCB should rank first for 'scb'");
  await bankSearch.fill("กสิกร");
  await page.getByRole("option", { name: /Siam Commercial Bank/ }).waitFor({ state: "detached" });
  if ((await page.getByRole("listbox").getByRole("option").count()) !== 1) fail("expected exactly one match for กสิกร: " + JSON.stringify(await page.getByRole("listbox").getByRole("option").allTextContents()));
  await bankSearch.press("ArrowDown").catch(() => {});
  await page.getByRole("option", { name: /Kasikornbank/ }).click();
  if ((await page.getByLabel("Bank (Thai)").inputValue()) !== "ธนาคารกสิกรไทย") fail("Thai bank name not filled");
  if ((await page.getByLabel("Bank (English)").inputValue()) !== "Kasikornbank") fail("English bank name not filled");
  log("bank list: search + select fill the bank fields");
  await fill("Account name (Thai)", "ณัฐชา สตูดิโอ");
  await fill("Account name (English)", "Natcha Studio");
  await fill("Account number", "123-4-56789-0");
  await page.getByLabel("Account type").selectOption("savings");
  await page.getByLabel("PromptPay", { exact: true }).fill("081-111-2222");
  await page.getByRole("button", { name: "Save profile" }).click();
  await page.getByText("Business profile saved.").waitFor();
  await shot("02-settings");
  log("profile saved");

  // 3b. Signatories: the signer draws a signature on the pad; the approver uploads an image
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAADwAAAAUCAYAAADRA14pAAAAdElEQVR4nO2Vuw3AIBBDmYM+K2T/zUiXBoVPYh8O8pNofX46ASkZY0yHfJzl6azuBqclu5X4qOgW0jMikdKU/LcCbOk7GzUEsSnGtqtMxABkUXrW1wEhW2FkKN87Wi/Vl5XaS/HvpP/pSrJhvZRE/9DLmEVcBB8FoPSoI7cAAAAASUVORK5CYII=", "base64");
  /** Draws a wavy stroke across a signature pad canvas with the mouse. */
  const scribble = async (canvas) => {
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.6);
    await page.mouse.down();
    for (let i = 1; i <= 24; i++) await page.mouse.move(box.x + box.width * (0.15 + i * 0.03), box.y + box.height * (0.6 - 0.25 * Math.sin(i / 2.5)));
    await page.mouse.up();
  };
  /** What the page does with text selection, copy, cut, the context menu and drag right now. */
  const pageGuards = () => page.evaluate(() => {
    const fire = (e) => (document.querySelector("h1, h2") ?? document.body).dispatchEvent(e) === false;
    return {
      userSelect: getComputedStyle(document.body).userSelect,
      overflow: document.body.style.overflow,
      copy: fire(new ClipboardEvent("copy", { bubbles: true, cancelable: true })),
      cut: fire(new ClipboardEvent("cut", { bubbles: true, cancelable: true })),
      selectstart: fire(new Event("selectstart", { bubbles: true, cancelable: true })),
      contextmenu: fire(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
      dragstart: fire(new DragEvent("dragstart", { bubbles: true, cancelable: true })),
    };
  });
  const normal = await pageGuards();
  const isNormal = (g) => g.userSelect === normal.userSelect && g.overflow === normal.overflow && !g.copy && !g.cut && !g.selectstart && !g.contextmenu && !g.dragstart;
  if (!isNormal(normal)) fail(`page should start with selection and copy working: ${JSON.stringify(normal)}`);
  /** Text selection with the mouse must work once the popup is closed. */
  const canSelectText = async () => {
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await page.getByText("People who issue or approve documents").click({ clickCount: 3 });
    return page.evaluate(() => window.getSelection().toString().length > 0);
  };
  if (!(await canSelectText())) fail("text should be selectable before signing");

  await page.getByLabel("Name (Thai)").last().fill("ณัฐชา ผู้ออกเอกสาร");
  await page.getByLabel("Name (English)").last().fill("Natcha Issuer");
  await page.getByLabel("Title (English)").fill("Owner");
  await page.getByRole("button", { name: "Draw signature" }).click();
  const sigDialog = page.getByRole("dialog", { name: "Draw your signature" });
  await sigDialog.waitFor();
  const blocked = await pageGuards();
  if (blocked.userSelect !== "none" || blocked.overflow !== "hidden" || !blocked.copy || !blocked.cut || !blocked.selectstart || !blocked.contextmenu || !blocked.dragstart)
    fail(`while signing, selection/copy/menu should be blocked: ${JSON.stringify(blocked)}`);
  await scribble(sigDialog.getByRole("img", { name: "Draw your signature" }));
  await sigDialog.getByRole("button", { name: "Use signature" }).click();
  await sigDialog.waitFor({ state: "detached" });
  if (!isNormal(await pageGuards())) fail(`after the popup closes everything should work again: ${JSON.stringify(await pageGuards())}`);
  if (!(await canSelectText())) fail("text should be selectable again after signing");
  // Cancel and Esc also restore the page
  await page.getByRole("button", { name: "Redraw", exact: true }).click();
  await sigDialog.getByRole("button", { name: "Cancel" }).click();
  await sigDialog.waitFor({ state: "detached" });
  if (!isNormal(await pageGuards())) fail("Cancel should restore the page");
  await page.getByRole("button", { name: "Redraw", exact: true }).click();
  await sigDialog.waitFor();
  await page.keyboard.press("Escape");
  await sigDialog.waitFor({ state: "detached" });
  if (!isNormal(await pageGuards())) fail("Esc should restore the page");
  await page.waitForFunction(() => document.querySelector('input[name="signature_drawn"]')?.value.startsWith("data:image/png;base64,"), null, { timeout: 5000 }).catch(() => fail("drawing should produce a PNG"));
  await page.getByRole("button", { name: "Add signatory" }).click();
  await page.getByRole("img", { name: /Signature of ณัฐชา/ }).waitFor();
  await page.getByLabel("Name (Thai)").last().fill("สมชาย ผู้อนุมัติ");
  await page.getByLabel("Name (English)").last().fill("Somchai Approver");
  await page.getByLabel("Title (English)").fill("Manager");
  await page.getByRole("button", { name: "Upload image" }).click();
  await page.getByLabel("Signature image").setInputFiles({ name: "sig.png", mimeType: "image/png", buffer: PNG });
  await page.getByRole("button", { name: "Add signatory" }).click();
  await page.getByRole("img", { name: /Signature of สมชาย/ }).waitFor();
  // Redraw an existing signature
  const before = await page.getByRole("img", { name: /Signature of สมชาย/ }).getAttribute("src");
  await page.getByRole("button", { name: "Redraw signature" }).nth(1).click();
  const redraw = page.getByRole("dialog", { name: "Signature of สมชาย ผู้อนุมัติ" });
  await scribble(redraw.getByRole("img", { name: "Signature of สมชาย ผู้อนุมัติ" }));
  await redraw.getByRole("button", { name: "Save signature" }).click();
  await page.getByText("Signature updated.").waitFor();
  await redraw.waitFor({ state: "detached" });
  if (!isNormal(await pageGuards()) || !(await canSelectText())) fail("selection and copy should work after saving a redrawn signature");
  await page.waitForFunction((b) => document.querySelector('img[alt^="Signature of สมชาย"]')?.getAttribute("src") !== b, before);
  log("signatories: drawn, uploaded and redrawn signatures saved");

  // 4. Validation: bad tax ID on a customer is rejected
  await page.goto(`${BASE}/customers/new`);
  await fill("Name (Thai)", "บริษัท สยามดิจิทัล จำกัด");
  await fill("Tax ID", "12345");
  await page.getByRole("button", { name: "Add customer" }).click();
  await page.getByText("Tax ID must be 13 digits").waitFor();
  log("customer validation works");

  // 5. Customer
  await fill("Name (English)", "Siam Digital Co., Ltd.");
  await fill("Tax ID", "0105561000001");
  await fill("Address (Thai)", "99/9 ถนนสุขุมวิท แขวงคลองเตย เขตคลองเตย กรุงเทพมหานคร 10110");
  await fill("Address (English)", "99/9 Sukhumvit Rd., Khlong Toei, Bangkok 10110");
  await fill("Remark", "LINE: @siamdigital · bills go to accounting by the 25th");
  await page.getByRole("button", { name: "Add customer" }).click();
  await page.waitForURL(/\/customers$/);
  await page.getByRole("link", { name: "บริษัท สยามดิจิทัล จำกัด" }).waitFor();
  await page.getByText("LINE: @siamdigital · bills go to accounting by the 25th").waitFor();
  log("customer added, remark shown in the list");

  // 6. Item
  await page.goto(`${BASE}/items/new`);
  await fill("Name (Thai)", "พัฒนาเว็บไซต์");
  await fill("Name (English)", "Website development");
  await fill("Unit price (THB)", "40,000");
  await fill("Unit", "งาน");
  await fill("Product code", "WEB-01");
  await page.getByLabel("Customer usually withholds").selectOption("300");
  await page.getByRole("button", { name: "Add item" }).click();
  await page.waitForURL(/\/items$/);
  log("item added");

  // 7. Tax invoice draft: saved item + a manual line, 3% WHT. The form starts short; the rest is under More options
  await page.goto(`${BASE}/documents/new`);
  if ((await page.getByLabel("Document type").inputValue()) !== "quotation") fail("a new document should start as a quotation");
  await page.getByLabel("Document type").selectOption("tax_invoice");
  for (const l of ["Issue date", "Due date", "Customer withholds", "Issued by (signer)", "Description (English)", "Unit", "Discount (THB)"])
    if (await page.getByLabel(l, { exact: true }).count()) fail(`${l} should be folded away at first`);
  await page.getByLabel("Customer", { exact: true }).selectOption({ label: "บริษัท สยามดิจิทัล จำกัด" });
  await page.getByLabel("Add a saved item").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Add line" }).click();
  await page.getByLabel("Description (Thai) · 2").fill("ออกแบบ UI/UX");
  const qtys = page.getByLabel("Qty");
  await qtys.nth(1).fill("20");
  await page.getByLabel("Unit price (THB)").nth(1).fill("500");
  await page.getByRole("button", { name: /^More options/ }).click();
  if (!(await page.getByLabel("Due date").inputValue())) fail("switching from quotation to tax invoice should keep a due date");
  await page.getByLabel("Customer withholds").selectOption("300");
  await shot("03-editor");
  // Full-screen preview: opens over the page, keeps updating live, closes with Esc
  await page.getByRole("button", { name: "View full screen" }).click();
  const dialog = page.getByRole("dialog", { name: "Live document preview" });
  await dialog.waitFor();
  const box = await dialog.locator("[data-slot=preview-page]").boundingBox();
  if (!box || box.width < 900) fail(`full-screen preview should be large, got ${box?.width}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/03c-fullscreen.png` });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  log("full-screen preview opens and closes");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);
  const docUrl = page.url();
  const docId = docUrl.split("/").pop();
  log("draft saved", docId);

  // 7b. Draft for the client to check: print view and an unsigned, unnumbered PDF with the DRAFT watermark
  if (await page.getByRole("link", { name: "Print draft" }).count()) fail("other actions should be folded under More");
  await openMore();
  if ((await page.getByRole("link", { name: "Print draft" }).getAttribute("href")) !== `/print/documents/${docId}`) fail("Print draft link missing");
  const draftRes = await page.request.get(`${BASE}/documents/${docId}/draft-pdf`);
  const draftPdf = await draftRes.body();
  if (draftRes.status() !== 200 || draftPdf.subarray(0, 5).toString() !== "%PDF-") fail(`draft PDF: ${draftRes.status()}`);
  if (draftPdf.toString("latin1").includes("/ByteRange")) fail("a draft PDF must not be signed");
  if (!/^attachment; filename="DRAFT-tax-invoice-\d{4}-\d{2}-\d{2}\.pdf"$/.test(draftRes.headers()["content-disposition"] ?? "")) fail("draft PDF should be named as a draft");
  const printView = await (await page.request.get(`${BASE}/print/documents/${docId}`)).text();
  if (!printView.includes("DRAFT") || !printView.includes("Draft for review") || printView.includes(">Original<")) fail("draft print view should say draft, not original");
  log("draft: print view and unsigned draft PDF for the client to check");
  // PromptPay QR for exactly what the customer transfers: 53,500 less 3% withholding
  if (!printView.includes('aria-label="PromptPay 081-111-2222 ฿52,000.00"')) fail("the invoice should print a PromptPay QR for the net amount");
  log("invoice prints a PromptPay QR for the amount due");

  // 8. Totals were computed server-side: 50,000 + 7% VAT = 53,500; WHT 3% = 1,500; net 52,000
  for (const t of ["53,500.00", "52,000.00", "1,500.00"]) await page.getByText(t, { exact: false }).first().waitFor();

  // 8b. One fixed theme: no palette switcher, brand colour is Cobalt
  if ((await page.getByRole("button", { name: /Palette/ }).count()) !== 0) fail("the palette button should be gone");
  const brand = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--cobalt").trim());
  if (brand !== "#0047ab") fail(`brand colour should be Cobalt, got ${brand}`);
  log("theme fixed to Cobalt, no palette switcher");
  // The signed-in app switches to Thai and back
  await page.getByRole("button", { name: /TH/ }).click();
  await page.getByRole("link", { name: "หน้าหลัก" }).waitFor();
  await page.getByRole("button", { name: "ออกจากระบบ" }).waitFor();
  await shot("03c-app-thai");
  await page.getByRole("button", { name: /EN/ }).click();
  await page.getByRole("link", { name: "Home", exact: true }).waitFor();
  log("app switches between Thai and English");

  // 9. Issue & sign
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.getByText(/Issued and signed\.|Issued\. The signed PDF/).waitFor({ timeout: 60_000 });
  const issuedMsg = await page.getByRole("status").first().textContent();
  if (!/Issued and signed/.test(issuedMsg ?? "")) fail(`signing failed: ${issuedMsg}`);
  await page.reload();
  const number = (await page.locator("h1").textContent())?.trim();
  if (!/^TX\d{4}-0001$/.test(number ?? "")) fail(`unexpected number ${number}`);
  await shot("04-issued");
  log("issued", number);

  // 10. Download the signed PDF and compare its hash with the recorded one
  const recorded = (await page.locator("dt:has-text('PDF SHA-256') + dd").textContent())?.trim();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Signed PDF" }).click()]);
  const pdfPath = await download.path();
  const { readFileSync } = await import("node:fs");
  const pdf = readFileSync(pdfPath);
  if (!pdf.subarray(0, 5).toString().startsWith("%PDF")) fail("download is not a PDF");
  if (!pdf.toString("latin1").includes("/ByteRange")) fail("PDF is not signed");
  const actual = createHash("sha256").update(pdf).digest("hex");
  if (actual !== recorded) fail(`hash mismatch ${actual} vs ${recorded}`);
  if (SHOTS) writeFileSync(`${SHOTS}/${number}.pdf`, pdf);
  log("signed PDF hash matches", actual.slice(0, 16));

  // 10b. Delivering the original: an emailed PDF is only a copy, so the paper hand-over is recorded
  await page.getByText(/only a copy/).first().waitFor();
  if (await page.getByText(/e-Tax/).count()) fail("e-Tax should be gone from the document page");
  await page.getByRole("button", { name: "Mark as delivered" }).click();
  await page.getByText(/Delivered on paper ·/).first().waitFor();
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Mark as delivered" }).waitFor();
  log("paper delivery recorded and undone");

  // 11. Issued documents cannot be edited
  await page.goto(`${docUrl}/edit`);
  if (page.url() !== docUrl) fail("edit page should redirect issued documents");

  // 12. Public verification page (signed-out browser) + local hash check
  const verifyHref = await page.getByRole("link", { name: /\/verify\// }).getAttribute("href");
  const anon = await browser.newContext();
  const vp = await anon.newPage();
  await vp.goto(`${BASE}${verifyHref}`);
  await vp.getByText(number).first().waitFor();
  await vp.getByLabel(/Check a PDF you received/).setInputFiles(pdfPath);
  await vp.getByText("Identical to the original issued document").waitFor();
  const tamperedPath = `${pdfPath}.tampered.pdf`;
  const t = Buffer.from(pdf); t[200] ^= 1; writeFileSync(tamperedPath, t);
  await vp.getByLabel(/Check a PDF you received/).setInputFiles(tamperedPath);
  await vp.getByText("differs from the original").waitFor();
  if (SHOTS) await vp.screenshot({ path: `${SHOTS}/05-verify.png`, fullPage: true });
  await vp.goto(`${BASE}/verify/doesnotexist0000`);
  await vp.getByText("Document not found").waitFor();
  await anon.close();
  log("verification page works (match, tamper, unknown)");

  // 13. Record partial then full payment → paid. Home lists it as money to collect; its main button leads to the form
  await page.goto(`${BASE}/`);
  await page.setViewportSize({ width: 1100, height: 900 });
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) fail("home should fit a small laptop screen");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("region", { name: "Awaiting payment: 1" }).getByRole("link", { name: new RegExp(number ?? "TX") }).click();
  await page.waitForURL(docUrl);
  if ((await page.getByRole("link", { name: "Record payment" }).getAttribute("href")) !== "#payment") fail("an unpaid invoice's main button should be Record payment");
  await page.getByLabel("Amount (THB)", { exact: true }).fill("20,000");
  await page.getByLabel("Reference").fill("KBANK-001");
  await page.getByRole("button", { name: "Record payment" }).click();
  await page.getByText("Payment recorded.").waitFor();
  await page.reload();
  await page.getByText("balance ฿32,000.00").waitFor();
  await page.getByRole("button", { name: "Record payment" }).click(); // default amount = balance
  await page.getByText("The document is now paid").waitFor();
  await page.reload();
  await page.locator("[data-slot=badge]", { hasText: /^paid$/ }).first().waitFor();
  log("payments recorded, document paid");
  await page.getByRole("button", { name: "Change date" }).first().click();
  const paidOn = page.locator('input[name="new_paid_on"]');
  const lastYear = `${Number((await paidOn.inputValue()).slice(0, 4)) - 1}-12-29`;
  await paidOn.fill(lastYear);
  await page.getByRole("button", { name: "Save date" }).click();
  await page.getByText("Payment date saved.").waitFor();
  await page.reload();
  await page.getByText(new RegExp(`Payment date changed · .* → ${lastYear}`)).waitFor();
  await page.getByText(new RegExp(`^${lastYear} · `)).waitFor();
  log("a payment's date can be corrected, and the change is logged");

  // 14. 50 Tawi certificate
  await page.getByLabel("Certificate no.").fill("WHT-2569-015");
  await page.getByRole("button", { name: "Save certificate" }).click();
  await page.getByText("Withholding certificate saved.").waitFor();
  await shot("06-paid");
  log("withholding certificate saved");

  // 15. Credit note against the tax invoice
  await openMore();
  await page.getByRole("link", { name: "Credit note" }).click();
  await page.waitForURL(/type=credit_note/);
  await page.getByLabel("Reason").fill("ส่วนลดหลังการขาย / Post-sale discount");
  await page.getByLabel("Description (Thai)").first().fill("ส่วนลดค่าพัฒนาเว็บไซต์");
  await page.getByLabel("Unit price (THB)").first().fill("5000");
  for (let i = (await page.getByRole("button", { name: /Remove line/ }).count()) - 1; i >= 1; i--) {
    await page.getByRole("button", { name: `Remove line ${i + 1}` }).click();
  }
  await page.getByRole("button", { name: /^More options/ }).click();
  await page.getByLabel("Customer withholds").selectOption("0");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.getByText(/Issued and signed/).waitFor({ timeout: 60_000 });
  await page.reload();
  const cn = (await page.locator("h1").textContent())?.trim();
  if (!/^CN\d{4}-0001$/.test(cn ?? "")) fail(`unexpected credit note number ${cn}`);
  await shot("07-credit-note");
  log("credit note issued", cn);

  // 16. Tax page: 50,000 − 5,000 = 45,000 sales; VAT 3,500 − 350 = 3,150
  await page.goto(`${BASE}/tax`);
  await page.getByText("฿45,000.00").first().waitFor();
  await page.getByText("฿3,150.00").first().waitFor();
  const csvResp = await page.request.get(`${BASE}/tax/export`);
  const csv = await csvResp.text();
  if (!csv.startsWith("﻿") || !csv.includes(number) || !csv.includes(cn) || !csv.includes("-5000.00")) fail("CSV content unexpected");
  await shot("08-tax");
  log("tax report + CSV correct");

  // 17. Dashboard reflects paid invoice (nothing outstanding) and month revenue
  await page.goto(`${BASE}/`);
  await page.getByText("Nothing outstanding.").waitFor();
  await page.getByText("Nothing waiting.").waitFor();
  await page.getByText("฿45,000.00").first().waitFor();
  await shot("09-dashboard");
  log("dashboard figures correct");

  // 18. Draft void rules: voiding is blocked for documents with payments (button hidden)
  await page.goto(docUrl);
  await openMore();
  if (await page.getByRole("button", { name: "Void" }).count()) fail("void should be hidden when payments exist");

  // 18b. Quotation with the new features: valid-until shown, reply-by hidden, product code, line discount, mixed VAT, signer + approver, QR
  await page.goto(`${BASE}/documents/new?type=quotation`);
  await page.getByLabel("Customer", { exact: true }).selectOption({ label: "บริษัท สยามดิจิทัล จำกัด" });
  await page.getByRole("button", { name: "More fields per line" }).click();
  await page.getByRole("button", { name: /^More options/ }).click();
  await page.getByLabel("Show product code").check();
  await page.getByLabel("Show unit").uncheck();
  if ((await page.getByLabel("Unit", { exact: true }).count()) !== 0) fail("unit inputs should be hidden when Show unit is off");
  await page.getByLabel("Add a saved item").selectOption({ index: 1 }); // WEB-01, 40,000, 7%
  await page.getByRole("button", { name: "Add line" }).click();
  await page.getByLabel("Description (Thai) · 2").fill("โดเมนเนม");
  await page.getByLabel("Unit price (THB)").nth(1).fill("1000");
  await page.getByLabel("Discount (THB)").nth(0).fill("4000"); // 40,000 − 4,000 = 36,000 at 7%
  await page.locator('select[id^="v-"]').nth(1).selectOption("0"); // 1,000 at 0%
  if ((await page.getByLabel("VAT", { exact: true }).last().inputValue()) !== "") fail("mixed VAT should show as set per line");
  await page.getByLabel("Issued by (signer)").selectOption({ label: "ณัฐชา ผู้ออกเอกสาร" });
  await page.getByLabel("Approved by (approver)").selectOption({ label: "สมชาย ผู้อนุมัติ" });
  // Valid until is pre-filled (+30 days); Reply by is left empty
  const validVal = await page.getByLabel("Valid until").inputValue();
  if (!validVal) fail("valid-until should default for quotations");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);
  // 36,000 × 7% = 2,520; taxable 37,000; total 39,520
  for (const t of ["37,000.00", "2,520.00", "39,520.00"]) await page.getByText(t, { exact: false }).first().waitFor();
  const preview = page.getByLabel("Live document preview").or(page.locator("main"));
  const bodyText = await page.locator("body").innerText();
  if (!/Valid until|ใช้ได้ถึง/.test(bodyText)) fail("valid until should print on the document");
  if (/Reply by|ตอบรับภายใน/.test(bodyText)) fail("reply by should be hidden when empty");
  if (!/WEB-01/.test(bodyText)) fail("product code should print");
  void preview;
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.getByText(/Issued and signed\.|Issued\. The signed PDF/).waitFor({ timeout: 60_000 });
  await page.reload();
  const qNumber = (await page.locator("h1").textContent())?.trim();
  if (!/^QT\d{4}-0001$/.test(qNumber ?? "")) fail(`unexpected quotation number ${qNumber}`);
  await page.getByRole("img", { name: "Open this document online" }).waitFor();
  // Quotations carry the bank-transfer details so the client can pay a deposit from them
  const qPrint = await (await ctx.request.get(`${BASE}/print/documents/${page.url().split("/").pop()}`)).text();
  if (!qPrint.includes("123-4-56789-0") || !qPrint.includes("ชำระโดยโอนเงิน")) fail("quotation should print the bank-transfer details");
  if (!qPrint.includes('aria-label="PromptPay 081-111-2222"')) fail("quotation should print a PromptPay QR without a fixed amount");
  await shot("10-quotation");
  const [qDl] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Signed PDF" }).click()]);
  const { readFileSync: readQ } = await import("node:fs");
  const qPdf = readQ(await qDl.path());
  const qRaw = qPdf.toString("latin1");
  if (!qRaw.includes("/ByteRange")) fail("quotation PDF is not signed");
  if (!/Natcha Issuer/.test(qRaw)) fail("signature should record the signer's name");
  if (!/approved by Somchai Approver/.test(qRaw)) fail("signature should record the approver");
  if (SHOTS) writeFileSync(`${SHOTS}/${qNumber}.pdf`, qPdf);
  // The QR encodes the verify link: it must open the public verification page
  log("quotation issued and signed with signer + approver, QR present", qNumber);

  // 18c. Installments 50/50 on the quotation: invoice for installment 1 → paid → receipt/tax invoice
  const qUrl = page.url();
  // A single 100% installment is a valid plan too
  await page.getByRole("button", { name: "100%", exact: true }).click();
  if ((await page.getByRole("button", { name: /Save plan|บันทึกแผน/ }).isDisabled())) fail("a 100% plan should be savable");
  if ((await page.getByRole("link", { name: "Bill this quotation" }).getAttribute("href")) !== "#billing") fail("an issued quotation should lead to billing");
  await page.getByRole("button", { name: "50 / 50" }).click();
  await page.getByRole("button", { name: "Save plan" }).click();
  await page.getByText("Installment plan saved.").waitFor();
  await page.getByText("Not billed").first().waitFor();
  await page.getByRole("button", { name: "Invoice installment 1" }).click();
  await page.waitForURL((u) => /\/documents\/[0-9a-f-]{36}$/.test(u.pathname) && u.href !== qUrl);
  // 50% of 37,000 before VAT = 18,000 at 7% + 500 at 0%; VAT 1,260; total 19,760; WHT 3% of 18,500 = 555
  for (const t of ["18,500.00", "1,260.00", "19,760.00", "555.00"]) await page.getByText(t, { exact: false }).first().waitFor();
  if (!/งวดที่ 1\/2/.test(await page.locator("body").innerText())) fail("installment invoice should say which installment it is");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.getByText(/Issued and signed\.|Issued\. The signed PDF/).waitFor({ timeout: 60_000 });
  await page.reload();
  const instInv = (await page.locator("h1").textContent())?.trim();
  if (!/^INV\d{4}-0001$/.test(instInv ?? "")) fail(`unexpected installment invoice number ${instInv}`);
  await page.getByLabel("Amount (THB)", { exact: true }).fill("19205");
  await page.getByRole("button", { name: "Record payment" }).click();
  await page.getByText(/document is now paid/).waitFor();
  await page.goto(`${BASE}/`);
  await page.getByRole("region", { name: "Paid, needs a receipt: 1" }).getByRole("link").first().click();
  await page.getByRole("button", { name: "Create receipt" }).click();
  await page.waitForURL((u) => !u.href.endsWith(instInv ?? "x"));
  await page.getByText(`Paid against invoice ${instInv}`).first().waitFor();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.getByText(/Issued and signed\.|Issued\. The signed PDF/).waitFor({ timeout: 60_000 });
  await page.reload();
  const rtx = (await page.locator("h1").textContent())?.trim();
  if (!/^RTX\d{4}-0001$/.test(rtx ?? "")) fail(`unexpected receipt/tax invoice number ${rtx}`);
  await page.goto(qUrl);
  await page.getByText("Receipted", { exact: true }).waitFor();
  await page.getByText("Not billed", { exact: true }).waitFor();
  if ((await page.getByRole("button", { name: "Change plan" }).count()) !== 0) fail("plan should lock once installments are billed");
  await page.getByRole("button", { name: "Invoice installment 2" }).waitFor();
  await page.goto(`${BASE}/`);
  await page.getByRole("region", { name: "Installments to bill: 1" }).getByText("installment 2").waitFor();
  if (await page.getByRole("region", { name: /needs a receipt/ }).count()) fail("a receipted invoice should leave the to-do list");
  await page.goto(qUrl);
  log("installments: 50/50 plan, invoice → paid → receipt/tax invoice", instInv, rtx);

  // 18d. Commission payee profile, then commission on the quotation: recorded and transferred, never printed
  const commissionToggle = page.getByRole("button", { name: /^Commission/ });
  if ((await commissionToggle.getAttribute("aria-expanded")) !== "false" || (await page.getByLabel("Saved payee").isVisible()))
    fail("commission section should start collapsed");
  await commissionToggle.click();
  await page.getByRole("link", { name: "+ New payee profile" }).click();
  await page.waitForURL(/\/payees\/new/);
  await page.getByLabel("Name", { exact: true }).fill("คุณแนะนำ ลูกค้า");
  await page.getByLabel("Tax ID / national ID").fill("3101700123456");
  await page.getByLabel("Account number").fill("987-6-54321-0");
  await page.getByLabel("Commission rate (%)").fill("10");
  await page.getByLabel("PromptPay").fill("12345");
  await page.getByRole("button", { name: "Add payee" }).click();
  await page.getByText(/PromptPay is a 10-digit phone number/).waitFor();
  await page.getByLabel("PromptPay").fill("081-234-5678");
  await page.getByRole("button", { name: "Add payee" }).click();
  await page.waitForURL((u) => u.href === `${qUrl}?commission=open`);
  if ((await commissionToggle.getAttribute("aria-expanded")) !== "true") fail("returning from a new payee should open the commission section");
  await page.getByLabel("Saved payee").selectOption({ label: "คุณแนะนำ ลูกค้า · 10%" });
  if ((await page.getByLabel("Rate (%)").inputValue()) !== "10") fail("picking a payee should fill the default rate");
  if (!(await page.getByLabel("Payee bank account").inputValue()).includes("9876543210")) fail("picking a payee should fill the account");
  await page.getByLabel(/Pay it by installment \(2 parts\)/).uncheck(); // one amount here; split below
  await page.getByText("฿3,589.00").waitFor(); // 10% of 37,000 = 3,700 − 3% = 3,589
  await page.getByRole("button", { name: "Record commission" }).click();
  await page.getByText("คุณแนะนำ ลูกค้า").first().waitFor();
  if (!(await page.getByText(/PromptPay 081-234-5678/).first().isVisible())) fail("the payee's PromptPay should be on the commission row");
  await page.getByRole("button", { name: "PromptPay QR" }).click();
  await page.getByRole("img", { name: "PromptPay QR for 081-234-5678, ฿3,589.00" }).waitFor(); // the net, after withholding
  await page.getByRole("button", { name: "Mark transferred" }).click();
  await page.getByText(/^Transferred \d{4}-\d{2}-\d{2}/).waitFor();
  await page.goto(qUrl);
  await page.getByRole("button", { name: /1 recorded · to transfer ฿0\.00/ }).waitFor(); // collapsed again, summary in the header
  const printed = await (await ctx.request.get(`${BASE}/print/documents/${qUrl.split("/").pop()}`)).text();
  if (printed.includes("คุณแนะนำ") || /commission/i.test(printed)) fail("commission must not appear on the printed quotation");
  await shot("11-quotation-installments-commission");
  // Payee profiles and commissions by quotation are separate pages
  await page.goto(`${BASE}/payees`);
  await page.getByText("PromptPay 081-234-5678").waitFor();
  if (await page.getByText("Unpaid commissions").isVisible()) fail("the profiles page should not list commissions");
  await page.getByRole("link", { name: "คุณแนะนำ ลูกค้า" }).click();
  await page.getByLabel("PromptPay").waitFor(); // the profile form
  await page.getByRole("link", { name: "Commissions", exact: true }).click();
  await page.waitForURL(/\/payees\/commissions\?payee=/);
  await page.getByText(qNumber ?? "QT").first().waitFor();
  await page.getByText(/^Transferred \d{4}-\d{2}-\d{2}$/).first().waitFor();
  // Undo the transfer: the quotation is back in the unpaid list
  await page.getByRole("button", { name: /^Mark .* as not paid$/ }).click();
  await page.getByRole("checkbox", { name: `Select ${qNumber} for คุณแนะนำ ลูกค้า` }).waitFor();
  // A second unpaid commission for the same payee, so several can be paid together
  const extra = psqlRaw(`insert into commissions (owner_id, quotation_id, payee_id, payee_name, basis, amount, wht, wht_bps) select owner_id, quotation_id, payee_id, payee_name, 'fixed', 100000, 3000, 300 from commissions where payee_name = 'คุณแนะนำ ลูกค้า' and owner_id = (select id from auth.users where email = '${email}') limit 1 returning id`);
  if (extra.status !== 0 || !extra.stdout.trim()) fail(`could not add a second commission: ${extra.stderr}`);
  await page.goto(`${BASE}/payees`);
  await page.getByRole("link", { name: "Commissions by quotation" }).click();
  await page.waitForURL(/\/payees\/commissions$/);
  await page.getByText(/^2 unpaid · ฿4,559\.00 to pay/).waitFor(); // 3,589 + (1,000 − 30)
  await page.getByRole("checkbox", { name: "Select all" }).check();
  await page.getByText("2 selected · ฿4,559.00").waitFor();
  await page.getByLabel("Method").selectOption("promptpay");
  await page.getByRole("img", { name: "PromptPay 081-234-5678 ฿4,559.00" }).waitFor(); // one QR for everything ticked
  await shot("11b-payees-unpaid");
  await page.getByLabel("Method").selectOption("cash");
  await page.getByRole("button", { name: "Mark 2 paid" }).click();
  await page.getByText("2 marked paid.").waitFor();
  await page.getByText("Nothing to pay. Every commission is paid.").waitFor();
  await page.getByText(/^Paid in cash \d{4}-\d{2}-\d{2}$/).first().waitFor();
  if ((await page.getByText(/^Paid in cash \d{4}-\d{2}-\d{2}$/).count()) !== 2) fail("both commissions should show as paid in cash");
  // A cancelled quotation cancels its unpaid commission: not listed, not owed, cannot be paid
  const qId = qUrl.split("/").pop();
  const pending = psqlRaw(`insert into commissions (owner_id, quotation_id, payee_id, payee_name, basis, amount, wht, wht_bps) select owner_id, quotation_id, payee_id, payee_name, 'fixed', 50000, 0, 0 from commissions where quotation_id = '${qId}' limit 1 returning id`);
  const pendingId = pending.stdout.trim().split("\n")[0];
  if (pending.status !== 0 || !pendingId) fail(`could not add a commission: ${pending.stderr}`);
  await page.reload();
  await page.getByText(/^1 unpaid · ฿500\.00 to pay/).waitFor();
  const setStatus = (st) => psqlRaw(`set session_replication_role = replica; update documents set status = '${st}' where id = '${qId}'`);
  if (setStatus("void").status !== 0) fail("could not void the quotation for the test");
  try {
    await page.reload();
    await page.getByText("Nothing to pay. Every commission is paid.").waitFor();
    await page.getByText("quotation cancelled").first().waitFor(); // paid ones stay in the paid list, marked
    await page.goto(`${BASE}/payees`);
    if (!(await page.getByRole("row", { name: /คุณแนะนำ ลูกค้า/ }).innerText()).includes("0.00")) fail("a cancelled quotation's commission should not be owed");
  } finally {
    setStatus("issued");
  }
  psqlRaw(`delete from commissions where id = '${pendingId}'`);
  log("profiles and commissions on separate pages; two paid at once in cash, PromptPay QR for the total; cancelled QT drops out");
  log("payee profile + commission recorded, marked transferred, not on the document");

  // 18d-2. Commission by installment: installment 1 is paid by the client, installment 2 is not billed
  await page.goto(`${qUrl}?commission=open`);
  await page.getByLabel("Payee", { exact: true }).fill("แบ่งงวด");
  await page.getByLabel("Rate (%)").fill("10");
  await page.getByLabel(/Pay it by installment/).uncheck();
  await page.getByRole("button", { name: "Record commission" }).click();
  await page.getByRole("button", { name: "Split by installment" }).click();
  await page.getByText("Commission split into 2 installments.").waitFor();
  const parts = page.locator("#commission-body").getByRole("listitem").filter({ hasText: "แบ่งงวด" }).filter({ hasText: /Installment \d\/2/ });
  await parts.nth(1).waitFor();
  if ((await parts.count()) !== 2) fail("the commission should have two parts");
  for (const [i, t] of [[0, "Installment 1/2"], [0, "client has paid"], [0, "10% of ฿18,500.00"], [0, "฿1,850.00"], [1, "Installment 2/2"], [1, "client has not paid yet"], [1, "฿1,850.00"]])
    if (!(await parts.nth(i).innerText()).includes(t)) fail(`commission part ${i + 1} should show ${t}`);
  await shot("11c-commission-by-installment");
  // Only the part the client has paid is due on the home page; the list shows both
  await page.goto(`${BASE}/`);
  await page.getByText("แบ่งงวด").first().waitFor();
  if ((await page.getByText("แบ่งงวด").count()) !== 1) fail("only the due part should be on the to-do list");
  await page.goto(`${BASE}/payees/commissions`);
  await page.getByText("Installment 2 · client has not paid yet").waitFor();
  await page.goto(`${qUrl}?commission=open`);
  await parts.nth(0).getByRole("button", { name: "Mark transferred" }).click();
  await parts.nth(0).getByText(/^Transferred \d{4}-\d{2}-\d{2}/).waitFor();
  await page.goto(qUrl);
  await page.getByRole("button", { name: /to transfer ฿1,850\.00/ }).waitFor();
  // Voiding warns about the part still owed; declining keeps the quotation
  let asked = "";
  page.once("dialog", (d) => { asked = d.message(); d.dismiss(); });
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Void", exact: true }).click();
  if (!asked.includes("฿1,850.00")) fail(`voiding should warn about unpaid commission, got: ${asked}`);
  // Recorded already split, with the last part taking the rounding
  await page.goto(`${qUrl}?commission=open`);
  await page.getByLabel("Payee", { exact: true }).fill("เศษสตางค์");
  await page.getByLabel("Commission is").selectOption("fixed");
  await page.getByLabel("Amount (THB)", { exact: true }).fill("100.01");
  await page.getByRole("button", { name: "Record commission" }).click();
  await page.locator("#commission-body").getByRole("listitem").filter({ hasText: "เศษสตางค์" }).nth(1).waitFor();
  const odd = psqlRaw(`select string_agg(amount::text, ',' order by amount desc) from commissions where payee_name = 'เศษสตางค์' and quotation_id = '${qId}'`).stdout.trim();
  if (odd !== "5001,5000") fail(`split amounts should add up to 10001, got ${odd}`);
  psqlRaw(`delete from commissions where payee_name in ('แบ่งงวด', 'เศษสตางค์') and quotation_id = '${qId}'`);
  log("commission split by installment: paid part by part, only the due part on the to-do list, void warns");

  // 18d. Contract from the issued quotation: edit, draft PDF, signing link, client signs online, sealed copy
  await page.goto(qUrl);
  await page.getByRole("button", { name: "Create contract" }).click();
  await page.waitForURL(/\/contracts\/[0-9a-f-]{36}$/);
  const contractUrl = page.url();
  const contractId = contractUrl.split("/").pop();
  const ctNumber = qNumber.replace(/^QT/, "CT");
  await page.getByRole("heading", { name: ctNumber }).waitFor();
  await page.getByLabel("Start date").fill("2026-11-01");
  await page.getByLabel("Delivery date").fill("2026-12-15");
  await page.getByLabel("Made at").fill("กรุงเทพมหานคร");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Contract saved.").waitFor();
  for (const t of ["สัญญาจ้างบริการ", "ฉบับร่างเพื่อตรวจทาน", "15 ธันวาคม พ.ศ. 2569", qNumber, "ติดอากรแสตมป์"]) await page.getByText(t, { exact: false }).first().waitFor();
  const ctDraft = await page.request.get(`${BASE}/contracts/${contractId}/pdf`);
  const ctDraftBytes = await ctDraft.body();
  if (ctDraft.status() !== 200 || ctDraftBytes.subarray(0, 5).toString() !== "%PDF-" || ctDraftBytes.toString("latin1").includes("/ByteRange")) fail("draft contract PDF should be an unsigned PDF");
  if (!(ctDraft.headers()["content-disposition"] ?? "").includes(`DRAFT-${ctNumber}.pdf`)) fail("draft contract PDF should be named as a draft");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Get signing link" }).click();
  await page.getByText("Private signing link").waitFor();
  const signLink = (await page.locator("code").first().textContent())?.trim() ?? "";
  const signPath = signLink.replace(/^https?:\/\/[^/]+/, "");
  if (!/^\/sign\/[\w-]{32,}$/.test(signPath)) fail(`unexpected signing link ${signLink}`);
  await shot("16-contract-sent");

  // The client, signed out, in another browser
  const client = await browser.newContext({ viewport: { width: 1100, height: 1000 } });
  await client.addCookies([{ name: "lang", value: "en", url: BASE }]);
  const cp = await client.newPage();
  await cp.goto(`${BASE}${signPath}`);
  await cp.getByRole("heading", { name: "Review and sign" }).waitFor();
  await cp.getByText("สัญญาจ้างบริการ").first().waitFor();
  if (!(await cp.getByRole("button", { name: "Sign the agreement" }).isDisabled())) fail("signing should wait for name, signature and agreement");
  await cp.getByLabel("Your full name").fill("สมชาย ผู้ว่าจ้าง");
  await cp.getByRole("button", { name: "Draw your signature" }).click();
  const cDialog = cp.getByRole("dialog", { name: "Draw your signature" });
  await cDialog.waitFor();
  const canvas = cDialog.getByRole("img", { name: "Draw your signature" });
  const cbox = await canvas.boundingBox();
  await cp.mouse.move(cbox.x + cbox.width * 0.2, cbox.y + cbox.height * 0.6);
  await cp.mouse.down();
  for (let i = 1; i <= 20; i++) await cp.mouse.move(cbox.x + cbox.width * (0.2 + i * 0.03), cbox.y + cbox.height * (0.6 - 0.2 * Math.sin(i / 2)));
  await cp.mouse.up();
  await cDialog.getByRole("button", { name: "Use signature" }).click();
  await cDialog.waitFor({ state: "detached" });
  await cp.getByLabel(/I have read this agreement/).check();
  await cp.getByRole("button", { name: "Sign the agreement" }).click();
  await cp.getByText(/This agreement was signed on/).waitFor({ timeout: 20_000 });
  await cp.screenshot({ path: SHOTS ? `${SHOTS}/17-contract-signed-client.png` : "/dev/null", fullPage: false });
  const signedPdf = await cp.request.get(`${BASE}${signPath}/pdf`);
  const signedBytes = await signedPdf.body();
  if (signedPdf.status() !== 200 || !signedBytes.toString("latin1").includes("/ByteRange")) fail("the signed contract PDF should be sealed");
  const again = await cp.request.get(`${BASE}/sign/not-a-real-token-but-long-enough-0000000000`);
  if (!(await again.text()).includes("no longer active")) fail("an unknown signing link should say it is not active");
  await client.close();

  // Back with the owner: signed, e-Stamp reminder, text frozen
  await page.goto(contractUrl);
  await page.getByText(/Signed by สมชาย ผู้ว่าจ้าง/).waitFor();
  await page.getByText(/e-Stamp/).waitFor();
  if (await page.getByRole("button", { name: "Save", exact: true }).count()) fail("a signed contract must not be editable");
  const frozen = psqlRaw(`update contracts set place = 'changed' where id = '${contractId}'`);
  if (!/frozen/.test(frozen.stderr)) fail(`the signed text should be frozen in the database: ${frozen.stderr || frozen.stdout}`);
  log("contract: drafted from the quotation, signing link, client signed online, sealed PDF, text frozen", ctNumber);

  // 18b. A customer with no tax ID: issuing a receipt/tax invoice warns, cancelling keeps the draft, confirming issues it
  await page.goto(`${BASE}/customers/new`);
  await page.getByLabel("Name (Thai)", { exact: true }).fill("ลูกค้าบุคคล ไม่มีเลขภาษี");
  await page.getByRole("button", { name: "Add customer" }).click();
  await page.waitForURL(/\/customers$/);
  await page.goto(`${BASE}/documents/new?type=receipt_tax_invoice`);
  await page.getByLabel("Customer", { exact: true }).selectOption({ label: "ลูกค้าบุคคล ไม่มีเลขภาษี" });
  await page.getByLabel("Add a saved item").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Save as draft" }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);
  // Answer each browser dialog in turn: [confirm issue, warning]
  const seen = [];
  const answers = [];
  const onDialog = (d) => { seen.push(d.message()); if (answers.shift()) d.accept(); else d.dismiss(); };
  page.on("dialog", onDialog);
  answers.push(true, false); // issue? yes · warning: cancel
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.waitForTimeout(2000);
  if (!/no tax ID or address[\s\S]*Issue it anyway\?/.test(seen[1] ?? "")) fail(`expected the missing-buyer warning, got ${JSON.stringify(seen)}`);
  await page.reload();
  if (!(await page.getByRole("button", { name: /Issue & sign/ }).count())) fail("cancelling the warning should leave the draft unissued");
  answers.push(true, true); // issue? yes · warning: issue anyway
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.getByText(/Issued and signed\.|Issued\. The signed PDF/).waitFor({ timeout: 60_000 });
  await page.reload();
  const loose = (await page.locator("h1").textContent())?.trim();
  if (!/^RTX\d{4}-0002$/.test(loose ?? "")) fail(`unexpected number ${loose}`);
  page.off("dialog", onDialog);
  log("missing buyer tax ID: warning, cancel keeps the draft, confirm issues", loose);

  // 18c. Plain receipt: no VAT anywhere, its own number series, outside the VAT report; the signer carries over
  await page.goto(`${BASE}/documents/new?type=receipt`);
  await page.getByLabel("Customer", { exact: true }).selectOption({ label: "ลูกค้าบุคคล ไม่มีเลขภาษี" });
  await page.getByLabel("Add a saved item").selectOption({ index: 1 });
  await page.getByText("A plain receipt has no VAT.").waitFor();
  if (await page.getByLabel("VAT", { exact: true }).count()) fail("a plain receipt should not offer VAT");
  await shot("18-receipt-editor");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.getByText("Issued and signed.").waitFor({ timeout: 60_000 });
  await page.reload();
  const rc = (await page.locator("h1").textContent())?.trim();
  if (!/^RC\d{4}-0001$/.test(rc ?? "")) fail(`unexpected receipt number ${rc}`);
  const rcRow = psqlRaw(`select vat, total from documents where number = '${rc}' and owner_id = (select id from auth.users where email = '${email}')`);
  if (rcRow.stdout.trim() !== "0|4000000") fail(`plain receipt totals: ${rcRow.stdout}${rcRow.stderr}`);
  const rcPrint = await (await ctx.request.get(`${BASE}/print/documents/${page.url().split("/").pop()}`)).text();
  if (!rcPrint.includes("ใบเสร็จรับเงิน") || /ใบกำกับภาษี|ภาษีมูลค่าเพิ่ม|ก่อนภาษี/.test(rcPrint)) fail("a plain receipt must not look like a tax invoice");
  await shot("18-receipt");
  await page.goto(`${BASE}/tax`);
  if (await page.getByText(rc ?? "RC").count()) fail("a plain receipt does not belong in the sales tax report");
  log("plain receipt issued without VAT", rc);

  // 18e. Not VAT-registered: no tax documents, no VAT, no VAT report; an old tax draft cannot be issued until saved again
  await page.goto(`${BASE}/documents/new?type=receipt_tax_invoice`);
  await page.getByLabel("Customer", { exact: true }).selectOption({ label: "ลูกค้าบุคคล ไม่มีเลขภาษี" });
  await page.getByLabel("Add a saved item").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Save as draft" }).click();
  await page.waitForURL(/\/documents\/[0-9a-f-]{36}$/);
  const taxDraft = page.url();
  const setVat = async (label) => {
    await page.goto(`${BASE}/settings`);
    await page.getByLabel("VAT registration").selectOption({ label });
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByText("Business profile saved.").waitFor();
  };
  await setVat("Not VAT-registered");
  await page.goto(taxDraft);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.getByText(/You are not VAT-registered/).waitFor();
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.waitForURL(/\/edit$/);
  const types = await page.getByLabel("Document type").locator("option").allTextContents();
  if (types.join() !== "Quotation,Invoice,Receipt" || (await page.getByLabel("Document type").inputValue()) !== "receipt") fail(`document types without VAT: ${types}`);
  if (await page.getByLabel("VAT", { exact: true }).count()) fail("VAT should not be offered without registration");
  await shot("18e-no-vat-editor");
  await page.getByRole("button", { name: /^Save/ }).click();
  await page.waitForURL(taxDraft);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Issue & sign/ }).click();
  await page.getByText("Issued and signed.").waitFor({ timeout: 60_000 });
  await page.reload();
  if (!/^RC\d{4}-0002$/.test((await page.locator("h1").textContent())?.trim() ?? "")) fail("the tax draft should become a plain receipt");
  await page.goto(`${BASE}/`);
  await page.getByText(/you must register for VAT within 30 days/).waitFor();
  if (await page.getByText("Output VAT").count()) fail("no output VAT without registration");
  if (await page.getByRole("link", { name: "Reports" }).count()) fail("the VAT report should leave the menu");
  await shot("18e-no-vat-home");
  await setVat("VAT-registered");
  await page.getByRole("link", { name: "Reports" }).waitFor();
  log("not VAT-registered: no tax documents, VAT or VAT report; switching back restores them");

  // 19. Row-level security: a second user cannot see the first user's document or PDF
  const other = await browser.newContext();
  await other.addCookies([{ name: "lang", value: "en", url: BASE }]);
  const op = await other.newPage();
  await op.goto(`${BASE}/register`);
  const otherEmail = `other-${randomBytes(4).toString("hex")}@example.com`;
  await op.getByLabel("Your name").fill("สมศรี ทดสอบ");
  await op.getByLabel("Personal tax ID").fill("1234567890121");
  await op.getByLabel("Email", { exact: true }).fill(otherEmail);
  await op.getByLabel("Confirm email").fill(otherEmail);
  await op.getByLabel("Password").fill(password);
  await op.getByLabel(/I agree to the terms/).check();
  await op.getByRole("button", { name: "Start your 30-day free trial" }).click();
  await op.getByText(/We sent a confirmation link/).waitFor();
  await op.goto(await confirmationLink(otherEmail));
  await op.waitForURL(/\/settings/);
  const resp = await op.goto(docUrl);
  if (resp?.status() !== 404) fail(`other user got ${resp?.status()} for someone else's document`);
  await op.goto(`${BASE}/documents`);
  await op.getByText("No documents yet").waitFor();
  log("RLS isolates users");

  // 19b. When the trial is over the app says so (the database guard is tested in SQL)
  const psql = (sql) => spawnSync("docker", ["exec", "-e", `PGPASSWORD=${process.env.LOCAL_DB_PASSWORD ?? ""}`, "personalinvoice-local-db-1", "psql", "-h", "127.0.0.1", "-U", "supabase_admin", "-d", "postgres", "-Atc", sql], { encoding: "utf8" });
  const expired = psql(`update subscriptions set trial_ends_at = now() - interval '1 day' where owner_id = (select id from auth.users where email = '${otherEmail}') returning owner_id`);
  if (expired.status === 0 && expired.stdout.trim()) {
    await op.goto(`${BASE}/documents`);
    await op.getByText("Your free trial has ended.").waitFor();
    log("expired trial shows the subscribe banner");
  } else {
    log("SKIPPED expiry check: no docker access to the local database");
  }
  await other.close();

  // 20. Billing: choose yearly during the trial, pay in test mode, plan active from the trial's end
  await page.goto(`${BASE}/billing`); // old address redirects into Settings
  await page.waitForURL(/\/settings\/billing$/);
  await page.getByText("Free trial: 30 days left", { exact: false }).first().waitFor();
  await page.getByRole("link", { name: "Choose yearly" }).click();
  await page.waitForURL(/\/settings\/billing\/checkout\?plan=pro_year/);
  for (const t of ["฿1,990.00", "฿139.30", "฿2,129.30"]) await page.getByText(t, { exact: true }).first().waitFor();
  await page.getByText("It starts when your free trial ends").waitFor();
  await page.getByLabel(/Credit or debit card/).check();
  await shot("12-checkout");
  await page.getByRole("button", { name: "Pay ฿2,129.30 (test)" }).click();
  await page.waitForURL(/\/settings\/billing\?paid=/);
  await page.getByText("Payment received. Thank you!").waitFor();
  await page.getByText(/Pro · yearly, paid until/).first().waitFor();
  await page.getByText("Paid (test)").waitFor();
  if (await page.getByText(/Free trial: \d+ days? left/).count()) fail("the trial banner should go once a plan is paid");
  await shot("13-billing-paid");
  log("test-mode checkout: yearly plan paid, period starts after the trial");

  // 20a. PDPA: download my data; access records kept; terms show who runs Tra
  await page.goto(`${BASE}/settings`);
  await page.getByText("Your data", { exact: true }).waitFor();
  const exportRes = await page.request.get(`${BASE}/settings/data-export`);
  const exported = JSON.parse((await exportRes.body()).toString());
  if (exportRes.status() !== 200 || exported.account?.email !== email || !(exported.documents?.length > 0) || !(exported.customers?.length > 0) || !(exported.contracts?.length > 0) || !(exported.audit_log?.length > 0)) fail("data export incomplete");
  if (exported.documents.some((d) => d.owner_id !== exported.account.id)) fail("data export leaked someone else's rows");
  const logged = psql(`select count(*) from access_log where user_id = (select id from auth.users where email = '${email}')`);
  if (expired.status === 0 && !(Number(logged.stdout.trim()) > 10)) fail(`access log should record signed-in requests, got ${logged.stdout}`);
  await page.goto(`${BASE}/terms`);
  await page.getByRole("heading", { name: "Terms of service" }).waitFor();
  await page.getByRole("heading", { name: "Privacy notice" }).waitFor();
  await page.getByRole("heading", { name: "Connecting Claude and other apps" }).waitFor();
  await page.getByText(/in Singapore/).first().waitFor();
  log("PDPA: data export complete and scoped; access log kept; terms + privacy notice published");

  // 20b. Every main screen in Thai: Thai headings, none of the English ones
  await ctx.addCookies([{ name: "lang", value: "th", url: BASE }]);
  const thai = [
    ["/", "หน้าหลัก", "Home"], ["/documents", "เอกสาร", "Documents"], ["/customers", "ลูกค้า", "Customers"],
    ["/items", "สินค้า/บริการ", "Items"], ["/payments", "การรับชำระ", "Payments"], ["/payees", "ค่านายหน้า", "Commission"],
    ["/tax", "รายงาน", "Reports"], ["/settings", "ตั้งค่า", "Settings"], ["/settings/billing", "ตั้งค่า", "Settings"], ["/documents/new", "สร้างเอกสาร", "New document"],
  ];
  for (const [path, th, en] of thai) {
    await page.goto(`${BASE}${path}`);
    const h1 = (await page.locator("h1").first().textContent())?.trim();
    if (h1 !== th) fail(`${path} should have the Thai heading "${th}", got "${h1}"`);
    if (await page.getByRole("heading", { level: 1, name: en, exact: true }).count()) fail(`${path} still shows "${en}"`);
  }
  await page.goto(qUrl);
  await page.getByText("สรุป", { exact: true }).waitFor();
  await page.getByRole("button", { name: "เพิ่มเติม", exact: true }).click();
  await page.getByRole("link", { name: "ทำสำเนา" }).waitFor();
  await shot("14-document-thai");
  await ctx.addCookies([{ name: "lang", value: "en", url: BASE }]);
  await page.reload();
  log("main screens and a document page render in Thai");

  // 20c. Six menu entries; the other screens are tabs and keep their menu entry highlighted
  const menu = page.getByRole("navigation", { name: "Menu" });
  await page.goto(BASE);
  const entries = (await menu.getByRole("link").allInnerTexts()).map((x) => x.trim());
  if (entries.join() !== "Home,Documents,Commission,Customers,Reports,Settings") fail(`unexpected menu: ${entries}`);
  for (const [path, tabs, tab, entry] of [
    ["/payments", "Documents", "Payments", "Documents"], ["/contracts", "Documents", "Contracts", "Documents"],
    ["/items", "Settings", "Items", "Settings"], ["/payees", "Commission", "Payee profiles", "Commission"],
  ]) {
    await page.goto(`${BASE}${path}`);
    const current = async (n) => (await n.locator('[aria-current="page"]').allInnerTexts()).map((x) => x.trim()).join();
    const got = [await current(menu), await current(page.getByRole("navigation", { name: tabs, exact: true }))];
    if (got[0] !== entry || got[1] !== tab) fail(`${path}: menu/tab highlighted ${got}`);
  }
  log("six menu entries; payments, contracts, items and payees are tabs");

  // 21. Sign out
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
  log("signed out");

  if (errors.length) fail(`page errors:\n${errors.join("\n")}`);
  console.log("\nE2E PASSED");
} catch (e) {
  await shot("zz-failure");
  console.error("\nE2E FAILED:", e.message, "\nat", page.url());
  if (errors.length) console.error(errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
