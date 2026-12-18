import { chromium } from "/workspace/concrete-schedule-web/web/node_modules/playwright-core/index.mjs";
const base = "http://localhost:4873/concrete-repo/";
const shots = "/workspace/concrete-schedule-web/review-shots/";
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
page.on("dialog", (d) => d.accept());
const log = (...a) => console.log(...a);

await page.goto(base);
await page.waitForSelector("#btn-demo-mode");
log("setup screen visible:", await page.isVisible("#btn-demo-mode"));
await page.click("#btn-demo-mode");
await page.waitForSelector("#view-schedule.active");
log("demo badge:", await page.textContent("#mode-badge"));
log("plants:", await page.$$eval("#schedule-tbody .plant-name", (els) => els.map((e) => e.textContent)));

await page.click("#btn-load-sample");
await page.waitForTimeout(800);
log("date:", await page.inputValue("#schedule-date-input"));
const orders = await page.$$eval("#schedule-tbody tr", (rows) => rows.map((r) => r.querySelector(".plant-name").textContent + " => " + Array.from(r.querySelectorAll(".order-main-text")).map((o) => o.textContent.trim().replace(/\s+/g, " ")).join(" | ")));
orders.forEach((o) => log("  ", o));
log("banner:", (await page.textContent("#status-banner-slot")).trim());

// add roster via settings
await page.click('.nav-btn[data-view="settings"]');
await page.fill("#new-vehicle-label", "Truck 12");
await page.click("#btn-add-vehicle");
await page.fill("#new-tech-name", "Test Tech A");
await page.selectOption("#new-tech-vehicle", { label: "Truck 12" }).catch(async () => { log("vehicle option labels:", await page.$$eval("#new-tech-vehicle option", (o) => o.map((x) => x.textContent))); });
await page.fill("#new-tech-email", "techa@example.com");
await page.fill("#new-tech-phone", "302-555-0101");
await page.click("#btn-add-tech");
await page.fill("#bulk-techs-text", "Test Tech B, Truck 15, techb@example.com, 302-555-0102");
await page.click("#btn-bulk-techs");
log("techs:", await page.$$eval("#settings-techs-tbody tr", (rs) => rs.map((r) => Array.from(r.querySelectorAll("input,select")).map((i) => i.value || (i.selectedOptions && i.selectedOptions[0] ? i.selectedOptions[0].textContent : "")).join("/"))));

// email settings
log("email settings card present:", await page.isVisible("#email-settings-card"));
await page.fill("#source-mailbox-note", "Forwarded from DOT_ConcreteOrders via Outlook rule");
await page.fill("#allowed-forwarders-text", "orders@example.com\n@delaware.gov");
await page.fill("#distribution-emails-text", "supervisor@example.com");
await page.check("#dispatch-enabled");
await page.fill("#dispatch-time", "17:00");
await page.selectOption("#dispatch-recipient-mode", "assigned");
await page.check("#dispatch-sms-enabled");
await page.click("#btn-save-email-settings");
log("email settings status:", await page.textContent("#email-settings-status"));
await page.click("#btn-dispatch-now");
await page.waitForTimeout(300);
log("dispatch now result:", (await page.textContent("#dispatch-now-result")).split("\n")[0]);
await page.locator("#email-settings-card").scrollIntoViewIfNeeded();
await page.screenshot({ path: shots + "02-email-settings.png", fullPage: false });
await page.screenshot({ path: shots + "02b-settings-full.png", fullPage: true });
log("logs imports rows:", await page.$$eval("#settings-history-tbody tr", (r) => r.map((x) => x.textContent.replace(/\s+/g, " ").trim())));
log("logs dispatch rows:", await page.$$eval("#settings-dispatch-tbody tr", (r) => r.map((x) => x.textContent.replace(/\s+/g, " ").trim())));

// schedule assignment
await page.click('.nav-btn[data-view="schedule"]');
const firstSel = page.locator('#schedule-tbody select[data-action="add-tech"]').first();
await firstSel.selectOption({ label: "Test Tech A" });
await page.waitForTimeout(300);
const leave = page.locator('#schedule-tbody input[data-action="edit-leave"]').first();
await leave.fill("7:15 AM");
await leave.dispatchEvent("change");
await page.fill("#day-comments-input", "Demo comment for binder");
await page.waitForTimeout(800);
const row0 = await page.$eval("#schedule-tbody tr", (r) => ({ chips: Array.from(r.querySelectorAll(".tech-chip")).map((c) => c.textContent.replace("×", "").trim()), vehicle: r.querySelector('select[data-action="select-vehicle"]').selectedOptions[0].textContent }));
log("row0 after assign:", JSON.stringify(row0));
await page.screenshot({ path: shots + "01-schedule.png", fullPage: true });

// persistence across reload
await page.reload();
await page.waitForSelector("#view-schedule.active");
log("after reload date:", await page.inputValue("#schedule-date-input"));
const row0b = await page.$eval("#schedule-tbody tr", (r) => ({ chips: Array.from(r.querySelectorAll(".tech-chip")).map((c) => c.textContent.replace("×", "").trim()), leave: r.querySelector("input[data-action='edit-leave']").value, vehicle: r.querySelector('select[data-action="select-vehicle"]').selectedOptions[0].textContent }));
log("row0 after reload:", JSON.stringify(row0b));
log("comments after reload:", await page.inputValue("#day-comments-input"));
log("orders after reload:", await page.$$eval("#schedule-tbody .order-main-text", (o) => o.length));
await page.click('.nav-btn[data-view="settings"]');
log("email settings persisted:", JSON.stringify({ note: await page.inputValue("#source-mailbox-note"), fwd: await page.inputValue("#allowed-forwarders-text"), dist: await page.inputValue("#distribution-emails-text"), enabled: await page.isChecked("#dispatch-enabled"), mode: await page.inputValue("#dispatch-recipient-mode"), sms: await page.isChecked("#dispatch-sms-enabled") }));

// drag & drop upload path: use file input with sample
await page.click('.nav-btn[data-view="schedule"]');
await page.setInputFiles("#excel-file-input", "/workspace/concrete-app-inputs/sample-DMF-16-heritage.xlsx");
await page.waitForSelector("#import-modal.open, #btn-import-confirm", { state: "visible" });
await page.click("#btn-import-confirm");
await page.waitForTimeout(500);
log("reimport banner:", (await page.textContent("#status-banner-slot")).trim());
const row0c = await page.$eval("#schedule-tbody tr", (r) => ({ chips: Array.from(r.querySelectorAll(".tech-chip")).map((c) => c.textContent.replace("×", "").trim()), leave: r.querySelector("input[data-action='edit-leave']").value }));
log("row0 after reimport (manual kept?):", JSON.stringify(row0c), "orders:", await page.$$eval("#schedule-tbody .order-main-text", (o) => o.length));

// notify modal
await page.click("#btn-notify-staff");
await page.waitForSelector("#notify-modal.open");
log("notify recipients:", await page.$$eval("#notify-modal .recipient-chip", (c) => c.map((x) => x.textContent.replace(/\s+/g, " ").trim())));
log("notify sms cards:", await page.$$eval("#notify-modal .tech-sms-card", (c) => c.length));
await page.screenshot({ path: shots + "04-notify-modal.png" });
await page.click("#btn-notify-done");

// print layout
await page.emulateMedia({ media: "print" });
log("print header visible:", await page.isVisible(".print-header"), "toolbar hidden:", !(await page.isVisible(".toolbar-card")), "leave input hidden:", !(await page.locator("#schedule-tbody input[data-action='edit-leave']").first().isVisible()));
await page.screenshot({ path: shots + "05-print-layout.png", fullPage: true });
await page.pdf({ path: shots + "print-preview.pdf", format: "Letter", printBackground: true });
await page.emulateMedia({ media: "screen" });

// sign out -> setup screen, login screen check with fake config
await page.click("#btn-sign-out");
await page.waitForSelector("#btn-demo-mode");
await page.evaluate(() => localStorage.setItem("concrete_schedule_web_config_v1", JSON.stringify({ url: "https://exampleproject.supabase.co", anonKey: "sb_publishable_demodemodemodemodemodemo" })));
await page.reload();
await page.waitForSelector("#login-form", { timeout: 10000 });
log("login screen visible:", await page.isVisible("#login-form"));
await page.screenshot({ path: shots + "03-login.png" });

log("errors:", JSON.stringify(errors));
await browser.close();
