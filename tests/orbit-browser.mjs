// Run against a local production build with node tests/orbit-browser.mjs.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const url = "http://127.0.0.1:43129";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? {
    executablePath: process.env.CHROMIUM_BIN,
    args: ["--enable-unsafe-swiftshader"],
  } : {});
  try {
    for (const [width, height] of [[393,659], [1440,900]]) {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.goto(url);
      await page.waitForSelector("#space[data-ready]");
      const first = width === 393 ? "clawdeck" : "openclaw";
      const active = () => page.evaluate(() => document.activeElement?.getAttribute("data-bw-label"));
      const hero = page.locator(".lbl--hero");
      await hero.focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForSelector(`.lbl--hero[data-bw-label="${first}"]:focus`, {timeout:4000});
      await page.keyboard.press("Enter");
      await page.waitForSelector(`.pnl[data-project="${first}"] .pnl__close:focus`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
      assert.equal(await active(), first);
      const next = page.locator(".orbit button").last();
      await next.focus();
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(560);
      assert.equal(await hero.getAttribute("data-bw-label"), "blooddrop");
      assert(await next.evaluate(el => el === document.activeElement));
      await next.press("Enter");
      await page.waitForTimeout(560);
      for (const [w,h] of [[852,393], [393,852], [667,375]]) {
        await page.setViewportSize({width:w,height:h});
        await page.waitForTimeout(450);
        assert.equal(await hero.getAttribute("data-bw-label"), first);
        const box = await next.boundingBox();
        assert(box && box.y + box.height <= h && box.height >= 44);
      }
      await page.setViewportSize({width,height});
      await page.evaluate(() => {
        Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
      });
      const motion = page.locator(".space-controls button");
      await motion.click();
      await page.waitForSelector('#space[data-mode="still"]');
      assert.equal(await page.locator("#projects li:visible").count(), 8);
      await motion.click();
      await page.waitForSelector("#space[data-ready]");
      console.log("PASS", engine.name(), width, height, "focus, activation, escape, rotation, controls, storage denial");
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
