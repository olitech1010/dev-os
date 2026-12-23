// node check.js <base-url> <outdir> <path> [path...]
const { chromium, devices } = require("playwright");
const fs = require("fs");
(async () => {
  const [base, out, ...paths] = process.argv.slice(2);
  if (!paths.length) { console.error("usage: check.js <base-url> <outdir> / /about ..."); process.exit(1); }
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  let problems = 0;
  for (const [size, options] of [["desktop", { viewport: { width: 1440, height: 900 } }], ["phone", devices["iPhone 13"]]]) {
    for (const path of paths) {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url().split("?")[0]}`));
      await page.goto(base + path, { waitUntil: "load" });
      const height = await page.evaluate(() => document.body.scrollHeight);
      for (let y = 0; y <= height; y += 350) { await page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y); await page.waitForTimeout(60); }
      await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
      await page.waitForTimeout(1500);
      const r = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        broken: [...document.images].filter((i) => i.complete && !i.naturalWidth).length,
        noAlt: document.querySelectorAll("img:not([alt])").length,
        h1: document.querySelectorAll("h1").length,
        title: document.title.length,
        description: (document.querySelector('meta[name="description"]')?.content || "").length,
      }));
      const bad = r.overflow > 0 || r.broken || r.noAlt || r.h1 !== 1 || !r.description || errors.length;
      if (bad) problems++;
      console.log(bad ? "CHECK" : "ok   ", size, path, JSON.stringify(r), [...new Set(errors)].slice(0, 5).join(" | "));
      await page.screenshot({ path: `${out}/${size}-${path.replace(/\W+/g, "") || "home"}.png`, fullPage: true });
      await context.close();
    }
  }
  await browser.close();
  console.log(`${problems} page views need a look. Now view the screenshots.`);
})();
