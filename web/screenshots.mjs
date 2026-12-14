import { chromium } from "playwright";
const base = "http://127.0.0.1:4173";
const browser = await chromium.launch({ executablePath: process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell' });

async function shot(name, hash, width, height, full = false) {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("console", m => { if (m.type() === "error") console.log(name, "console:", m.text().slice(0, 200)); });
  await page.goto(base + "/#" + hash, { waitUntil: "networkidle" }).catch(() => {});
  await page.waitForTimeout(1700);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (overflow > 0) console.log(name, "HORIZONTAL OVERFLOW px:", overflow);
  await page.screenshot({ path: `screenshots/${name}.png`, fullPage: full });
  console.log(name, "done");
  await page.close();
}

for (const [name, hash] of [["home", "/"], ["create", "/create"], ["group", "/group/demo"], ["proof", "/proof/demo"], ["docs", "/docs"]]) {
  await shot(`${name}-desktop`, hash, 1440, 900);
  await shot(`${name}-mobile`, hash, 375, 812);
}

for (const [name, width, height] of [["footer-desktop", 1440, 900], ["footer-mobile", 375, 812]]) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto(base + "/#/", { waitUntil: "networkidle" }).catch(() => {});
  await page.waitForTimeout(1400);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(700);
  await page.screenshot({ path: `screenshots/${name}.png` });
  console.log(name, "done");
  await page.close();
}

for (const [name, width, height] of [["wallet-connect", 1440, 900], ["wallet-mobile", 375, 812]]) {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("console", m => { if (m.type() === "error") console.log(name, "console:", m.text().slice(0, 200)); });
  await page.goto(base + "/#/", { waitUntil: "networkidle" }).catch(() => {});
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "Connect wallet" }).first().click().catch(e => console.log(name, "click failed", String(e).slice(0, 160)));
  await page.waitForTimeout(2200);
  await page.screenshot({ path: `screenshots/${name}.png` });
  console.log(name, "done");
  await page.close();
}

{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install();
  await page.goto(base + "/#/", { waitUntil: "networkidle" }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.clock.fastForward(90_000);
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "Run payday" }).first().click().catch(e => console.log("run click failed", String(e).slice(0, 160)));
  await page.waitForTimeout(900);
  await page.evaluate(() => document.querySelectorAll("article")[0]?.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(500);
  await page.screenshot({ path: "screenshots/payday-run-desktop.png" });
  const text = await page.evaluate(() => document.body.innerText);
  const line = text.split("\n").find(l => l.includes("Payday ran")) || "NO PAYDAY RAN LINE";
  console.log("payday-run done:", line);
  await page.close();
}

await browser.close();
