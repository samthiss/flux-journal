import { chromium } from "/Users/samuelthissen/.npm/_npx/a8a7eec953f1f314/node_modules/playwright/index.mjs";
import crypto from "node:crypto";
import "dotenv/config";
const secret = process.env.SESSION_SECRET;
const exp = String(Date.now() + 86400000);
const sig = crypto.createHmac("sha256", secret).update(exp).digest("hex");
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1400, height: 1100 } });
await ctx.addCookies([{ name: "flux_session", value: `${exp}.${sig}`, domain: "localhost", path: "/" }]);
const p = await ctx.newPage();
p.on("pageerror", (e) => console.log("ERREUR PAGE:", e.message));
await p.goto("http://localhost:3000/notes", { waitUntil: "networkidle" });
await p.waitForTimeout(3000);

// Category and example blocks that now carry a grip next to their chevron.
console.log(JSON.stringify(await p.evaluate(() => {
  const rows = [];
  for (const chev of document.querySelectorAll('span[title="Replier le bloc"], span[title="Déplier le bloc"]')) {
    const wrapper = chev.parentElement;
    const grip = wrapper.querySelector('span[title="Glisser pour déplacer"]');
    if (!grip) continue;
    const root = wrapper.parentElement;
    const c = chev.getBoundingClientRect(), g = grip.getBoundingClientRect(), r = root.getBoundingClientRect();
    rows.push({ chevron: Math.round(c.left - r.left), poignee: Math.round(g.left - r.left) });
  }
  return { blocsAvecPoignee: rows.length, positions: rows.slice(0, 4) };
}), null, 1));
await b.close();
