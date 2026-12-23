// node capture.js <outdir> <url> [url...]
const { chromium, devices } = require("playwright");
const fs = require("fs");
(async () => {
  const [out, ...urls] = process.argv.slice(2);
  if (!urls.length) { console.error("usage: capture.js <outdir> <url>..."); process.exit(1); }
  fs.mkdirSync(out, { recursive: true });
  const local = urls.every((u) => /\/\/(localhost|127\.)/.test(u));
  const browser = await chromium.launch(process.env.HTTPS_PROXY && !local ? { proxy: { server: process.env.HTTPS_PROXY } } : {});
  for (const [n, url] of urls.entries()) {
    for (const [name, options] of [["desktop", { viewport: { width: 1440, height: 900 } }], ["phone", devices["iPhone 13"]]]) {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(3000);
        for (let y = 0; y < 12000; y += 600) { await page.mouse.wheel(0, 600); await page.waitForTimeout(150); }
        await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
        await page.waitForTimeout(1200);
        await page.screenshot({ path: `${out}/${n + 1}-${name}-fold.png` });
        await page.screenshot({ path: `${out}/${n + 1}-${name}-full.png`, fullPage: true });
        console.log(n + 1, name, await page.title());
      } catch (e) { console.log(n + 1, name, "FAILED", e.message.split("\n")[0]); }
      await context.close();
    }
  }
  await browser.close();
})();
