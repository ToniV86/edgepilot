import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";

const appUrl = process.env.APP_URL ?? "http://localhost:3000";

test("the EdgePilot app opens in a browser from the Compose origin", async (context) => {
  const browser = await chromium.launch({ headless: true });
  context.after(() => browser.close());

  const page = await browser.newPage();
  const response = await page.goto(`${appUrl}/`, { waitUntil: "networkidle" });

  assert.equal(response?.status(), 200);
  assert.equal(await page.title(), "EdgePilot");
  assert.equal(await page.getByRole("heading", { level: 1, name: "EdgePilot" }).count(), 1);

  const healthStatus = await page.evaluate(async () => (await fetch("/health")).status);
  const deviceApiStatus = await page.evaluate(async () => (await fetch("/api/devices")).status);
  assert.equal(healthStatus, 200);
  assert.equal(deviceApiStatus, 200);
});

test("a direct app route refresh serves the frontend shell", async (context) => {
  const browser = await chromium.launch({ headless: true });
  context.after(() => browser.close());

  const page = await browser.newPage();
  const response = await page.goto(`${appUrl}/devices/00000000-0000-4000-8000-000000000001`);

  assert.equal(response?.status(), 200);
  assert.equal(await page.title(), "EdgePilot");
  assert.equal(await page.getByRole("heading", { level: 1, name: "EdgePilot" }).count(), 1);

  const unknownApiStatus = await page.evaluate(async () => (await fetch("/api/unknown")).status);
  assert.equal(unknownApiStatus, 404);
});
