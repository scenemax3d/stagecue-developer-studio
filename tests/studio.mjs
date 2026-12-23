import { chromium } from "playwright";
import { preview } from "vite";
import assert from "node:assert/strict";

const server = await preview({ preview: { port: 4198, strictPort: true, host: "127.0.0.1" } });
let browser;
try {
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || "chrome" });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => { console.error(error.message); errors.push(error); });
  page.setDefaultTimeout(5000);
  await page.goto("http://127.0.0.1:4198/#online");
  await page.locator(".scene-library").waitFor();
  assert.equal(await page.locator(".library-grid > *").count(), 0);
  assert.equal(await page.locator("header a[href='#editor']").count(), 0);
  await page.getByRole("button", {name: "New adventure", exact: true}).click();
  await page.locator("header a[href='#editor']").waitFor();
  await page.reload();
  await page.locator("header a[href='#editor']").waitFor();
  assert.deepEqual(errors, []);
  console.log("Empty library, disabled catalog route and new adventure passed");
} finally {
  await browser?.close();
  server.httpServer.close();
}
