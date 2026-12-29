// Deterministic mobile regression checks. Every bug fix must add an assertion here.
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "/parent-holdings/";
const EVIDENCE = path.join(ROOT, "verify-evidence");
const FIXED_NOW = new Date("2026-12-23T17:00:00Z");
const results = [];
const errors = [];
const unexpected = [];
const requests = [];
let server;
let browser;
let page;
let context;

async function loadPlaywright() {
  const home = os.homedir();
  const cache = path.join(home, ".local", "share", "app-verify");
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    path.join(ROOT, "package.json"),
    path.join(cache, "package.json"),
    "/workspace/verify-tools/package.json",
    path.join(home, ".local/lib/python3.13/site-packages/playwright/driver/package/package.json"),
  ].filter(Boolean);
  for (const base of ["/usr/local/lib/pnpm/5/.pnpm", "/var/tmp/sand-playwright-runtime"]) {
    try {
      for (const entry of fs.readdirSync(base).sort()) {
        candidates.push(path.join(base, entry, "node_modules", "package.json"));
      }
    } catch {}
  }
  for (const candidate of candidates) {
    for (const name of ["playwright-core", "playwright"]) {
      try {
        const req = createRequire(candidate);
        if (candidate.endsWith("/package.json") && fs.existsSync(candidate)) {
          const pkg = JSON.parse(fs.readFileSync(candidate, "utf8"));
          if (pkg.name === name) return req(path.dirname(candidate));
        }
        return req(req.resolve(name));
      } catch {}
    }
  }
  console.log("Installing reusable Playwright (using system Chrome)...");
  fs.mkdirSync(cache, { recursive: true });
  const install = spawnSync("npm", ["install", "--prefix", cache, "--no-audit", "--no-fund", "--save-exact", "playwright-core@1.59.1"], {
    encoding: "utf8",
    env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1" },
  });
  if (install.status !== 0) throw new Error("Could not install Playwright: " + (install.stderr || install.error || ""));
  return createRequire(path.join(cache, "package.json"))("playwright-core");
}

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: "PASS", detail: detail == null ? "" : String(detail) });
    return true;
  } catch (e) {
    results.push({ name, status: "FAIL", detail: String(e?.message || e).replace(/\s+/g, " ").slice(0, 600) });
    return false;
  }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

async function startServer() {
  const dist = path.join(ROOT, "dist");
  server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (!url.pathname.startsWith(BASE)) {
        res.writeHead(404).end("Not found");
        return;
      }
      let file = path.resolve(dist, "." + path.sep + decodeURIComponent(url.pathname.slice(BASE.length)));
      if (file !== dist && !file.startsWith(dist + path.sep)) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      let stat = await fsp.stat(file).catch(() => null);
      if (stat?.isDirectory()) {
        file = path.join(file, "index.html");
        stat = await fsp.stat(file).catch(() => null);
      }
      if (!stat?.isFile() && !path.extname(file) && fs.existsSync(file + ".html")) {
        file += ".html";
        stat = await fsp.stat(file);
      }
      if (!stat?.isFile()) {
        res.writeHead(404).end("Not found");
        return;
      }
      const body = await fsp.readFile(file);
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(body);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return "http://127.0.0.1:" + server.address().port;
}

async function settle(ms = 120) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  if (ms) await page.waitForTimeout(ms);
}

async function shot(name) {
  await settle();
  const file = path.join(EVIDENCE, name);
  await page.screenshot({ path: file, animations: "disabled" });
  assert(fs.statSync(file).size > 0, name + " is empty");
}

async function layout() {
  const m = await page.evaluate(() => ({
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    clientWidth: document.documentElement.clientWidth,
    width: innerWidth,
    height: innerHeight,
    dpr: devicePixelRatio,
  }));
  assert.equal(m.width, 390);
  assert.equal(m.height, 844);
  assert.equal(m.dpr, 2);
  assert(m.scrollWidth <= m.clientWidth, "Horizontal overflow: " + JSON.stringify(m));
  return m;
}


const fontCache = new Map();
async function cachedFont(url, userAgent) {
  if (!fontCache.has(url)) {
    fontCache.set(url, (async () => {
      const { createHash } = await import("node:crypto");
      const dir = path.join(os.homedir(), ".cache", "app-verify-fonts");
      const key = createHash("sha256").update(url + "|" + (userAgent || "")).digest("hex");
      const file = path.join(dir, key);
      const type = new URL(url).hostname === "fonts.googleapis.com" ? "text/css" : "font/woff2";
      try {
        return { type, body: await fsp.readFile(file) };
      } catch {}
      try {
        const response = await fetch(url, { headers: userAgent ? { "User-Agent": userAgent } : {}, signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error("Font HTTP " + response.status);
        const body = Buffer.from(await response.arrayBuffer());
        await fsp.mkdir(dir, { recursive: true });
        await fsp.writeFile(file, body);
        return { type, body };
      } catch {
        // Offline fallback: use installed system fonts without failing deterministic checks.
        return { type, body: "" };
      }
    })());
  }
  return fontCache.get(url);
}

let origin;
let chromium;
async function openPage({ theme = "light", lang = "zh", storage = {}, route = "", hold = null, controlTime = false, reducedMotion = "reduce" } = {}) {
  if (context) await context.close();
  context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: lang === "zh" ? "zh-CN" : "en-US",
    timezoneId: "America/New_York",
    colorScheme: theme === "dark" ? "dark" : "light",
    reducedMotion,
    serviceWorkers: "block",
  });
  await context.addInitScript((values) => {
    for (const [k, v] of Object.entries(values)) localStorage.setItem(k, v);
  }, storage);
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  if (controlTime) await page.clock.install({ time: FIXED_NOW });
  else await page.clock.setFixedTime(FIXED_NOW);
  page.on("console", msg => {
    if (msg.type() === "error") errors.push("console: " + msg.text());
  });
  page.on("pageerror", err => errors.push("pageerror: " + err.message));
  page.on("request", req => requests.push(req.url()));
  await context.route("**/*", async (r) => {
    const url = r.request().url();
    try {
      if (url.startsWith(origin + "/")) {
        if (url.endsWith("/fallback-quotes.json") && fallbackSnapshot) {
          return await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(fallbackSnapshot) });
        }
        if (url.endsWith("/fallback-history.json")) {
          return await r.fulfill({ status:200, contentType:"application/json", body:JSON.stringify({ ranges:{} }) });
        }
        return await r.continue();
      }
      if (hold) await hold(url);
      const parsed = new URL(url);
      if (parsed.hostname === "fonts.googleapis.com" || parsed.hostname === "fonts.gstatic.com") {
        const font = await cachedFont(url, r.request().headers()["user-agent"]);
        return await r.fulfill({
          status: 200,
          contentType: font.type,
          headers: { "Access-Control-Allow-Origin": "*" },
          body: font.body,
        });
      }
      if (
        fallbackSnapshot && quotesDown && parsed.hostname === "quote.cnbc.com" &&
        parsed.searchParams.get("symbols") === "MSFT"
      ) {
        // Malformed response exercises the lookup's cached-snapshot fallback.
        return await r.fulfill({
          status: 200, contentType: "application/json",
          headers: { "Access-Control-Allow-Origin": "*" }, body: "invalid",
        });
      }
      const mocked = mock(url);
      if (mocked !== undefined) {
        return await r.fulfill({
          status: 200,
          contentType: typeof mocked === "string" ? "text/csv; charset=utf-8" : "application/json",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: typeof mocked === "string" ? mocked : JSON.stringify(mocked),
        });
      }
      unexpected.push(url);
      await r.abort("blockedbyclient");
    } catch (e) {
      if (!/closed|canceled|cancelled|already handled/i.test(String(e))) errors.push("routing: " + String(e));
    }
  });
  await page.goto(origin + BASE + route, { waitUntil: hold ? "domcontentloaded" : "networkidle", timeout: 15000 });
}

async function run(testFn, screenshots) {
  const started = Date.now();
  let cleaning = false;
  const cleanup = async () => {
    if (cleaning) return;
    cleaning = true;
    try { if (browser) await browser.close(); } catch {}
    if (server) {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, async () => {
      await cleanup();
      process.exit(1);
    });
  }
  try {
    fs.mkdirSync(EVIDENCE, { recursive: true });
    for (const name of screenshots) fs.rmSync(path.join(EVIDENCE, name), { force: true });
    const built = await check("Production build", async () => {
      // Preserve tracked TypeScript build metadata so verification leaves the checkout clean.
      const cacheFile = path.join(ROOT, "tsconfig.tsbuildinfo");
      const previousCache = fs.existsSync(cacheFile) ? fs.readFileSync(cacheFile) : null;
      let b;
      try {
        b = spawnSync("npm", ["run", "build"], { cwd: ROOT, encoding: "utf8" });
      } finally {
        if (previousCache) fs.writeFileSync(cacheFile, previousCache);
        else fs.rmSync(cacheFile, { force: true });
      }
      if (b.status !== 0) {
        console.error(b.stdout || "", b.stderr || "");
        throw new Error("npm run build failed");
      }
    });
    if (built) {
      const ready = await check("Local server and Chrome", async () => {
        origin = await startServer();
        ({ chromium } = await loadPlaywright());
        const executablePath = fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined;
        browser = await chromium.launch({ executablePath, headless: true });
      });
      if (ready) {
        try {
          await testFn();
        } catch (e) {
          results.push({ name: "Test execution", status: "FAIL", detail: String(e?.stack || e).slice(0, 1200) });
        }
      }
      await check("No console or uncaught page errors", async () => {
        assert.equal(errors.length, 0, errors.join(" | "));
      });
      await check("No unexpected network requests", async () => {
        assert.equal(unexpected.length, 0, [...new Set(unexpected)].join(" | "));
      });
      await check("Evidence screenshots", async () => {
        for (const name of screenshots) {
          const file = path.join(EVIDENCE, name);
          assert(fs.existsSync(file) && fs.statSync(file).size > 0, "Missing screenshot: " + name);
          const png = fs.readFileSync(file);
          assert.equal(png.readUInt32BE(16), 780, name + " width");
          assert.equal(png.readUInt32BE(20), 1688, name + " height");
        }
        return screenshots.length + " screenshots in verify-evidence/";
      });
    }
  } catch (e) {
    results.push({ name: "Runner", status: "FAIL", detail: String(e?.stack || e) });
  } finally {
    await cleanup();
  }
  console.log("#  | Status | Check | Details");
  console.log("---+--------+-------+--------");
  results.forEach((r, i) => console.log(String(i + 1).padEnd(2) + " | " + r.status.padEnd(6) + " | " + r.name + (r.detail ? " | " + r.detail : "")));
  const passed = results.filter(r => r.status === "PASS").length;
  const failed = results.filter(r => r.status === "FAIL").length;
  console.log(BASE + ": " + passed + " PASS, " + failed + " FAIL (" + ((Date.now() - started) / 1000).toFixed(1) + "s)");
  fs.writeFileSync(path.join(EVIDENCE, "results.json"), JSON.stringify({ results, passed, failed }, null, 2) + "\n");
  process.exitCode = failed ? 1 : 0;
}

// Loading checks: baseline behavior is always tested. #10 and #11 become strict automatically
// when their implementation is present, or when --strict-loading is passed.
const unknownArgs = process.argv.slice(2).filter(a => a !== "--strict-loading");
if (unknownArgs.length) {
  console.error("Unknown argument(s): " + unknownArgs.join(", "));
  process.exit(2);
}
const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", "0bd9db3", "HEAD"], { cwd: ROOT, encoding: "utf8" });
const implemented = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8").includes("chart1DMissing")
  || fs.readFileSync(path.join(ROOT, "src/pages/HomePage.tsx"), "utf8").includes("chart1DMissing");
const STRICT_LOADING = process.argv.includes("--strict-loading") || ancestor.status === 0 || implemented;
console.log("Loading checks: " + (STRICT_LOADING ? "STRICT (#10 and #11 enforced)" : "baseline (#10 and #11 not present on this checkout; reported as pending)"));

const holdings = [...fs.readFileSync(path.join(ROOT, "src/data/holdings.ts"), "utf8")
  .matchAll(/\{\s*symbol:\s*"([^"]+)".*?quantity:\s*([\d.]+).*?averagePrice:\s*([\d.]+)/g)]
  .map((m, i) => ({ symbol:m[1], quantity:Number(m[2]), price:Number(m[3]), index:i }));
const EXPECTED = ["APP","ASTS","AVGO","BMNR","CRCL","CRDO","CRWV","DRAM","FIG","GEMI","GOOG","HD","HOOD","HROW","MAGS","NCLD","NVDA","ORCL","QQQ","RCL","SCHG","SMH","SOXX","SPY","TSLA","VOO","VST","WMT"];

const KNOWN_QUOTES = new Set([...EXPECTED, "AAPL", "MSFT"]);
const QUOTE_NAMES = { AAPL: ["Apple Inc.", "NASDAQ"], MSFT: ["Microsoft Corporation", "NASDAQ"] };
let flat = false;
let missing = new Set();
// Limit-buy fixtures: per-symbol regular-session low for chart bars, optional quote failure.
let limitLows = {};
let quotesDown = false;
let quoteOverrides = {};
let customBars = {};
let fallbackSnapshot = null;
const NOW = FIXED_NOW.getTime();

function prices(symbol) {
  const h = holdings.find(h => h.symbol === symbol);
  const previous = Number((h?.price || 100).toFixed(2));
  const delta = flat ? 0 : Number((previous * ((h?.index || 0) % 3 === 0 ? -0.01 : 0.012)).toFixed(2));
  return { previous, last:Number((previous + delta).toFixed(2)), delta };
}

function bar(t, close) {
  const et = new Date(t - 5 * 3600 * 1000).toISOString();
  const c = String(Number(close).toFixed(4));
  return {
    close:c, high:c, low:c, open:c,
    tradeTime:et.slice(0,19).replace(/[-T:]/g, ""),
    tradeTimeinMills:t,
    volume:1000,
  };
}

function mock(raw) {
  const url = new URL(raw);
  if (url.hostname === "quote.cnbc.com" && url.pathname.includes("restQuote") && quotesDown) {
    return null;
  }
  if (url.hostname === "quote.cnbc.com" && url.pathname.includes("restQuote")) {
    const symbols = (url.searchParams.get("symbols") || "").split(/[|,]/).filter(Boolean);
    return {
      FormattedQuoteResult: {
        FormattedQuote: symbols.map(symbol => {
          // Unknown tickers answer like the real feed does: code 1 and no price.
          if (!KNOWN_QUOTES.has(symbol)) return { symbol, code: 1 };
          const p = prices(symbol);
          const low = limitLows[symbol] ?? Math.min(p.last, p.previous);
          return {
            symbol,
            last:String(p.last),
            previous_day_closing:String(p.previous),
            change:String(p.delta),
            change_pct:(p.delta / p.previous * 100).toFixed(2) + "%",
            last_time:"2026-12-23T12:00:00.000-05:00",
            last_timedate:"12/23/26 EST",
            curmktstatus:"REG_MKT",
            low:String(low),
            code:0,
            ...(QUOTE_NAMES[symbol] ? { name:QUOTE_NAMES[symbol][0], exchange:QUOTE_NAMES[symbol][1] } : {}),
            ...(quoteOverrides[symbol] || {}),
          };
        }),
      },
    };
  }
  if (url.hostname === "ts-api.cnbc.com") {
    const match = url.pathname.match(/charts\/(\w+)\.json/);
    const symbol = url.searchParams.get("symbol");
    if (!match || !symbol) return undefined;
    const kind = match[1];
    if (kind === "1D" && missing.has(symbol)) return { barData:{ priceBars:[] } };
    if (customBars[symbol]?.[kind]) return { barData:{ symbol, priceBars:customBars[symbol][kind] } };
    const p = prices(symbol);
    const bars = [];
    if (kind === "1D") {
      const start = Date.parse("2026-12-23T14:30:00Z");
      for (let t = start, i = 0; t <= NOW; t += 5 * 60000, i++) {
        const f = (t - start) / (NOW - start);
        const wave = flat ? 0 : Math.sin(i / 3) * p.previous * 0.001 * (1 - f);
        const b = bar(t, p.previous + (p.last - p.previous) * f + wave);
        if (limitLows[symbol] != null) b.low = String(limitLows[symbol]);
        bars.push(b);
      }
    } else {
      const count = kind === "5D" ? 5 : 30;
      for (let t = Date.parse("2026-12-22T14:30:00Z"); bars.length < count; t -= 86400000) {
        const day = new Date(t).getUTCDay();
        if (day !== 0 && day !== 6) {
          const b = bar(t, p.previous);
          if (limitLows[symbol] != null) b.low = String(limitLows[symbol]);
          bars.unshift(b);
        }
      }
    }
    return { barData:{ symbol, priceBars:bars } };
  }
  return undefined;
}

async function open({ lang = "zh", theme = "light", route = "", hold = null } = {}) {
  await openPage({
    lang, theme, route, hold,
    storage:{
      "parent-holdings.locale.v1":lang,
      "parent-holdings.theme.v1":theme,
    },
  });
}

async function cleanText() {
  const text = await page.locator("body").innerText();
  assert(!/NaN|undefined|Infinity/.test(text), "Invalid visible value: " + text.match(/.{0,40}(NaN|undefined|Infinity).{0,40}/s)?.[0]);
  return text;
}

async function renderedRows() {
  return page.locator("[data-holding-row]").evaluateAll(els => els.map(el => el.getAttribute("data-holding-row")));
}

async function readyHome() {
  await page.locator('[data-testid="headline-equity"]').waitFor();
  await page.locator(".chart-block svg.chart-svg").waitFor();
  await page.locator("[data-holding-row]").first().waitFor();
  await settle();
}

function expectedTotal() {
  return holdings.reduce((sum, h) => sum + h.quantity * prices(h.symbol).last, 0);
}

async function assertHome(lang, theme) {
  await readyHome();
  await cleanText();
  await layout();
  const state = await page.evaluate(() => ({
    lang:document.documentElement.lang,
    theme:document.documentElement.getAttribute("data-theme"),
    background:getComputedStyle(document.body).backgroundColor,
  }));
  assert.equal(state.theme, theme);
  const activeLocale = await page.locator('[data-testid="locale-capsule"] .loc-on').innerText();
  assert.equal(activeLocale.trim(), lang === "zh" ? "中" : "EN", "Wrong active locale");
  const nav = await page.locator("[data-testid=headline-period]").innerText();
  assert.equal(/[\u4e00-\u9fff]/.test(nav), lang === "zh", "Wrong navigation language: " + nav);
  const total = await page.locator('[data-testid="headline-equity"]').innerText();
  const numeric = Number(total.replace(/[^0-9.-]/g, ""));
  assert(Math.abs(numeric - expectedTotal()) <= 1, "Total " + total + " differs from expected " + expectedTotal().toFixed(2));
  const change = await page.locator('[data-testid="headline-change"]').innerText();
  assert(/\d/.test(change), "Missing portfolio change");
  const chart = await page.locator(".chart-block svg.chart-svg").evaluate(svg => {
    const r = svg.getBoundingClientRect();
    const paths = [...svg.querySelectorAll("path")].map(p => p.getAttribute("d") || "");
    return { width:r.width, height:r.height, left:r.left, right:r.right, paths };
  });
  assert(chart.width > 200 && chart.height > 60, "Chart is too small");
  assert(chart.left >= -1 && chart.right <= 391, "Chart extends outside viewport");
  assert(chart.paths.some(p => p.length > 20), "Chart has no plotted line");
  assert(!chart.paths.some(p => /NaN|Infinity|undefined/.test(p)), "Chart contains invalid coordinates");
  assert.equal(await page.locator(".chart-skeleton").count(), 0);
  return total;
}

function gate(match) {
  let release;
  const promise = new Promise(r => { release = r; });
  let count = 0;
  const hold = async url => {
    if (match(url)) {
      count++;
      await promise;
    }
  };
  return { hold, release, count:() => count };
}

async function waitFor(fn, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error("Timed out waiting for condition");
}

async function loadingCheck(name, fn) {
  if (STRICT_LOADING) return check(name, fn);
  try {
    const detail = await fn();
    results.push({ name, status:"PASS", detail:detail == null ? "" : String(detail) });
  } catch (e) {
    results.push({
      name,
      status:"PENDING",
      detail:"Known pre-fix behavior; becomes a failure after #10/#11 or with --strict-loading. "
        + String(e?.message || e).split("\n")[0].slice(0,240),
    });
  }
}

async function tests() {
  const backgrounds = {};
  for (const lang of ["zh","en"]) {
    for (const theme of ["light","dark"]) {
      await check(lang + " " + theme + ": totals, chart, and mobile layout", async () => {
        await open({ lang, theme });
        const total = await assertHome(lang, theme);
        backgrounds[lang + theme] = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        await page.evaluate(() => window.scrollTo(0, 0));
        await shot(lang + "-" + theme + ".png");
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await settle(50);
        await layout();
        await cleanText();
        return "Total " + total;
      });
      await check(lang + " " + theme + ": all 28 holdings including SOXX", async () => {
        const actual = await renderedRows();
        assert.equal(actual.length, 28);
        assert.deepEqual([...actual].sort(), [...EXPECTED].sort());
        assert(actual.includes("SOXX"));
        const texts = await page.locator("[data-holding-row]").allInnerTexts();
        assert(texts.every(t => /\d/.test(t) && !/NaN|undefined|Infinity/.test(t)), "Invalid holding row");
        return "28 holdings";
      });
    }
    await check(lang + ": light and dark themes differ", async () => {
      assert(backgrounds[lang + "light"] && backgrounds[lang + "dark"]);
      assert.notEqual(backgrounds[lang + "light"], backgrounds[lang + "dark"]);
    });
  }

  await check("Delayed home quotes: valid loading state and recovery", async () => {
    const g = gate(url => url.includes("restQuote"));
    try {
      await open({ hold:g.hold });
      await waitFor(() => g.count() > 0);
      await page.locator(".hero-block-v2").waitFor();
      await settle(300);
      await cleanText();
      await layout();
      const during = await page.locator('[data-testid="headline-equity"]').innerText();
      g.release();
      const after = await assertHome("zh", "light");
      return "Delayed total: " + during + "; loaded total: " + after;
    } finally {
      g.release();
    }
  });

  for (const lang of ["zh","en"]) {
    const g = gate(url => url.includes("restQuote"));
    try {
      await check(lang + ": delayed stock quotes load correct price", async () => {
        await open({ lang, route:"stock/NVDA/", hold:g.hold });
        await waitFor(() => g.count() > 0);
        await page.locator('[data-testid="stock-change"]').waitFor({ state:"attached" });
        await settle(300);
        await cleanText();
        await layout();
      });
      await loadingCheck(lang + ": #11 no false zero or arrow before stock quote", async () => {
        const state = await page.locator('[data-testid="stock-change"]').evaluate(el => {
          const parent = el.closest(".change-main");
          const visible = e => {
            if (!e) return false;
            const cs = getComputedStyle(e);
            return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
          };
          return {
            text:visible(el) ? el.textContent.trim() : "",
            arrows:[...(parent?.querySelectorAll("svg") || [])].filter(visible).length,
          };
        });
        assert(!/\$0\.00\s*\(0\.00%\)/.test(state.text), "Displayed false zero change: " + state.text);
        assert.equal(state.arrows, 0, "Displayed an arrow before quote arrived");
      });
      await check(lang + ": stock quote updates after delayed response", async () => {
        g.release();
        const p = prices("NVDA");
        await page.waitForFunction(expected => {
          const el = document.querySelector('[data-testid="stock-price"]');
          return el && Math.abs(Number(el.textContent.replace(/[^0-9.-]/g, "")) - expected) < 0.011;
        }, p.last);
        const change = await page.locator('[data-testid="stock-change"]').innerText();
        assert(change.includes(Math.abs(p.delta).toFixed(2)), "Wrong stock change: " + change);
        await cleanText();
        await layout();
        return change;
      });
    } finally {
      g.release();
    }
  }

  await check("#11 genuinely unchanged stock still shows zero change", async () => {
    flat = true;
    try {
      await open({ lang:"en", route:"stock/NVDA/" });
      await page.waitForFunction(() => document.querySelector('[data-testid="stock-change"]')?.textContent.includes("$0.00 (0.00%)"));
      assert(await page.locator('[data-testid="stock-change"]').isVisible());
    } finally {
      flat = false;
    }
  });

  await loadingCheck("#10 one missing chart symbol shows estimated chart within 5s", async () => {
    missing = new Set(["NVDA"]);
    try {
      const start = Date.now();
      await open({ lang:"zh" });
      await page.locator(".chart-block svg.chart-svg").waitFor({ timeout:Math.max(100, 5000 - (Date.now() - start)) });
      const note = await page.locator(".chart-block").innerText();
      assert(note.includes("NVDA") && note.includes("估算"), "Missing estimate explanation: " + note);
      await cleanText();
      await layout();
      return (Date.now() - start) + "ms";
    } finally {
      missing = new Set();
    }
  });

  await loadingCheck("#10 unavailable chart explains missing data", async () => {
    missing = new Set(EXPECTED);
    try {
      await open({ lang:"zh" });
      await page.getByText("走势图暂时取不到", { exact:true }).waitFor({ timeout:6000 });
      assert.equal(await page.locator(".chart-block svg.chart-svg").count(), 0);
      await cleanText();
      await layout();
    } finally {
      missing = new Set();
    }
  });
  // Loading shimmer: active only while chart data is loading.
  const shimmerColors = {};
  for (const [lang, theme] of [["zh","light"],["en","dark"],["zh","dark"],["en","light"]]) {
    await check(lang + " " + theme + ": shimmer while loading, reduced motion, stable loaded layout", async () => {
      const g = gate(url => new URL(url).hostname === "ts-api.cnbc.com");
      try {
        await openPage({
          lang, theme, hold:g.hold, reducedMotion:"no-preference",
          storage:{"parent-holdings.locale.v1":lang, "parent-holdings.theme.v1":theme},
        });
        await waitFor(() => g.count() > 0);
        await page.locator('[data-testid="chart-skeleton"]').waitFor();
        await page.waitForFunction(() => document.querySelectorAll('[data-testid="spark-skeleton"]').length === 28);
        await page.waitForFunction(() => [...document.querySelectorAll("[data-holding-row] .holding-meta-v2")].every(el => /\d/.test(el.textContent || "")));
        await settle(500);

        const inspect = () => page.evaluate(() => {
          const rect = selector => {
            const el = document.querySelector(selector);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return [r.left + scrollX, r.top + scrollY, r.width, r.height].map(n => Math.round(n * 10) / 10);
          };
          const skeletons = [...document.querySelectorAll(".chart-skeleton, .spark-skeleton")].map(el => {
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            const p = el.parentElement.getBoundingClientRect();
            return {
              kind:el.classList.contains("chart-skeleton") ? "chart" : "spark",
              name:cs.animationName,
              iterations:cs.animationIterationCount,
              image:cs.backgroundImage,
              background:cs.backgroundColor,
              running:el.getAnimations().some(a => a.playState === "running"),
              contained:r.width > 0 && r.height > 0 && r.left >= p.left - 1 && r.right <= p.right + 1 && r.top >= p.top - 1 && r.bottom <= p.bottom + 1,
            };
          });
          const boxes = {};
          for (const selector of [".chart-block", ".chart-wrap"]) boxes[selector] = rect(selector);
          for (const row of document.querySelectorAll("[data-holding-row]")) {
            const sym = row.getAttribute("data-holding-row");
            for (const [key, el] of Object.entries({ row, spark:row.querySelector(".holding-spark-v2") })) {
              const r = el.getBoundingClientRect();
              boxes[sym + " " + key] = [r.left + scrollX, r.top + scrollY, r.width, r.height].map(n => Math.round(n * 10) / 10);
            }
          }
          const running = document.getAnimations().filter(a => a.animationName === "ph-shimmer" && a.playState !== "finished").length;
          return { theme:document.documentElement.getAttribute("data-theme"), skeletons, boxes, running };
        });

        const during = await inspect();
        assert.equal(during.theme, theme);
        assert.equal(during.skeletons.filter(x => x.kind === "chart").length, 1);
        assert.equal(during.skeletons.filter(x => x.kind === "spark").length, 28);
        for (const x of during.skeletons) {
          assert.equal(x.name, "ph-shimmer", x.kind + " does not shimmer");
          assert(x.running, x.kind + " shimmer is not running");
          assert(x.image.includes("linear-gradient"), x.kind + " has no shimmer gradient");
          assert(x.contained, x.kind + " skeleton overflows its container");
        }
        assert.equal(new Set(during.skeletons.map(x => x.image)).size, 1, "Chart and sparklines use different shimmer colors");
        const light = during.skeletons[0].image;
        shimmerColors[theme] = light;
        if (shimmerColors.light && shimmerColors.dark) assert.notEqual(shimmerColors.light, shimmerColors.dark, "Shimmer is not theme-aware");
        await layout();

        const screenshot = lang === "zh" && theme === "light" ? "shimmer-loading-zh-light.png"
          : lang === "en" && theme === "dark" ? "shimmer-loading-en-dark.png" : null;
        if (screenshot) {
          // Freeze the real animation midway through its sweep so the highlight is visible.
          await page.evaluate(() => {
            window.scrollTo(0, 0);
            for (const a of document.getAnimations()) {
              if (a.animationName === "ph-shimmer") { a.pause(); a.currentTime = 675; }
            }
          });
          await page.screenshot({ path:path.join(EVIDENCE, screenshot), animations:"allow" });
          await page.evaluate(() => {
            for (const a of document.getAnimations()) if (a.animationName === "ph-shimmer") a.play();
          });
        }

        await page.emulateMedia({ reducedMotion:"reduce" });
        const reduced = await inspect();
        assert.equal(reduced.skeletons.length, 29);
        for (const x of reduced.skeletons) {
          assert.equal(x.name, "none", x.kind + " animates under reduced motion");
          assert(!x.running, x.kind + " still running under reduced motion");
          assert.equal(x.image, "none", x.kind + " reduced-motion skeleton is not static");
        }
        assert.equal(reduced.running, 0);
        await layout();

        // Restore motion before releasing data to prove loading itself removes the animation.
        await page.emulateMedia({ reducedMotion:"no-preference" });
        g.release();
        await assertHome(lang, theme);
        await page.waitForFunction(() => document.querySelectorAll("[data-holding-row] svg.spark-svg path").length === 28);
        await settle(200);
        const after = await inspect();
        assert.equal(after.skeletons.length, 0, "Skeletons remain after data loads");
        assert.equal(await page.locator('[data-testid="chart-skeleton"], [data-testid="spark-skeleton"]').count(), 0);
        assert.equal(after.running, 0, "Shimmer animation remains after data loads");
        for (const [key, before] of Object.entries(during.boxes)) {
          const next = after.boxes[key];
          assert(before && next && before.every((n, i) => Math.abs(n - next[i]) <= 1),
            "Layout shift in " + key + ": " + JSON.stringify({ before, next }));
        }
        await layout();
        if (lang === "zh" && theme === "light") {
          await page.evaluate(() => window.scrollTo(0, 0));
          await shot("shimmer-loaded-zh-light.png");
        }
        return "29 skeletons shimmering; none remaining; stable layout";
      } finally {
        g.release();
      }
    });
  }

  await check("Shimmer: initial reduced-motion preference and stock detail chart", async () => {
    const g = gate(url => new URL(url).hostname === "ts-api.cnbc.com");
    try {
      await open({ lang:"en", theme:"dark", route:"stock/NVDA", hold:g.hold });
      const skeleton = page.locator('[data-testid="chart-skeleton"]');
      await skeleton.waitFor();
      assert.equal(await skeleton.evaluate(el => getComputedStyle(el).animationName), "none");
      await page.emulateMedia({ reducedMotion:"no-preference" });
      assert.equal(await skeleton.evaluate(el => getComputedStyle(el).animationName), "ph-shimmer");
      const before = await page.locator(".chart-wrap").boundingBox();
      await layout();
      g.release();
      await page.locator(".chart-block svg.chart-svg").waitFor();
      await settle();
      assert.equal(await page.locator(".chart-skeleton, .spark-skeleton").count(), 0);
      assert.equal(await page.evaluate(() => document.getAnimations().filter(a => a.animationName === "ph-shimmer").length), 0);
      const after = await page.locator(".chart-wrap").boundingBox();
      assert(before && after && Math.abs(before.width - after.width) <= 1 && Math.abs(before.height - after.height) <= 1,
        "Detail chart size changed: " + JSON.stringify({ before, after }));
      await layout();
    } finally {
      g.release();
    }
  });

  // Add-stock feature (top-bar + button and bottom sheet).
  const countLabel = async () => (await page.locator(".section-title-v2").innerText()).trim();
  const totalValue = async () => Number((await page.locator('[data-testid="headline-equity"]').innerText()).replace(/[^0-9.-]/g, ""));
  async function lookupTicker(sym) {
    await page.locator('[data-testid="add-stock-search"]').fill(sym);
  }
  async function addTicker(sym, shares, cost) {
    await page.locator('[data-testid="add-stock-btn"]').click();
    await page.locator('[data-testid="add-stock-sheet"]').waitFor();
    await lookupTicker(sym);
    await page.locator('[data-testid="add-stock-match"]').waitFor();
    await page.locator('[data-testid="add-stock-match"]').click();
    await page.locator('[data-testid="add-stock-shares"]').fill(String(shares));
    if (cost != null) await page.locator('[data-testid="add-stock-cost"]').fill(String(cost));
    await page.locator('[data-testid="add-stock-preview"]').click();
    await page.locator('[data-testid="add-stock-confirm"]').waitFor();
    await page.locator('[data-testid="add-stock-confirm"]').click();
    await page.locator('[data-testid="add-stock-sheet"]').waitFor({ state: "detached" });
  }

  await check("Add stock: + icon in top bar, left of search, opens the sheet", async () => {
    await open({ lang: "zh" });
    await readyHome();
    const plus = page.locator('[data-testid="add-stock-btn"]');
    assert(await plus.isVisible(), "+ icon missing");
    const order = await page.evaluate(() => {
      const ids = [...document.querySelectorAll(".top-actions-v2 [data-testid]")].map(e => e.getAttribute("data-testid"));
      const a = document.querySelector('[data-testid="add-stock-btn"]').getBoundingClientRect();
      const b = document.querySelector('[data-testid="search-toggle-btn"]').getBoundingClientRect();
      return { ids, sameSize: Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1, left: a.right <= b.left + 1 };
    });
    assert.equal(order.ids[0], "add-stock-btn", "+ is not first: " + order.ids.join(","));
    assert.equal(order.ids[1], "search-toggle-btn", "+ is not left of search: " + order.ids.join(","));
    assert(order.sameSize && order.left, "+ icon size/position differs from search: " + JSON.stringify(order));
    await plus.click();
    const sheet = page.locator('[data-testid="add-stock-sheet"]');
    await sheet.waitFor();
    const title = await sheet.locator(".edit-sheet-title").innerText();
    assert.equal(title.trim(), "新增股票");
    const box = await sheet.boundingBox();
    assert(box && box.y > 300 && Math.abs(box.y + box.height - 844) < 2, "Sheet is not a bottom sheet: " + JSON.stringify(box));
    await lookupTicker("AAPL");
    await page.locator('[data-testid="add-stock-match"]').waitFor();
    const match = await page.locator('[data-testid="add-stock-match"]').innerText();
    assert(match.includes("AAPL") && match.includes("Apple Inc.") && match.includes("当前价"), "Match row incomplete: " + match);
    await layout();
    await shot("add-stock-sheet-zh-light.png");
    await page.locator('[data-testid="add-stock-cancel"]').click();
    await sheet.waitFor({ state: "detached" });
  });

  await check("Add stock: unknown ticker and duplicate ticker are blocked", async () => {
    await page.locator('[data-testid="add-stock-btn"]').click();
    await lookupTicker("ZZZZQ");
    await page.locator('[data-testid="add-stock-notfound"]').waitFor();
    assert.equal((await page.locator('[data-testid="add-stock-notfound"]').innerText()).trim(), "找不到该股票");
    assert.equal(await page.locator('[data-testid="add-stock-match"]').count(), 0);
    await lookupTicker("NVDA");
    await page.locator('[data-testid="add-stock-held"]').waitFor();
    assert.equal((await page.locator('[data-testid="add-stock-held"]').innerText()).trim(), "已在持仓中");
    assert.equal(await page.locator('[data-testid="add-stock-match"]').count(), 0);
    await layout();
    await page.locator('[data-testid="add-stock-cancel"]').click();
    await page.locator('[data-testid="add-stock-sheet"]').waitFor({ state: "detached" });
    assert.equal((await renderedRows()).length, 28);
  });

  let beforeTotal = 0;
  await check("Add stock: new ticker appears, count +1, total updates", async () => {
    beforeTotal = await totalValue();
    assert.equal(await countLabel(), "持仓 · 28");
    await page.locator('[data-testid="add-stock-btn"]').click();
    await lookupTicker("AAPL");
    await page.locator('[data-testid="add-stock-match"]').waitFor();
    await page.locator('[data-testid="add-stock-match"]').click();
    const prefill = await page.locator('[data-testid="add-stock-cost"]').inputValue();
    assert(Math.abs(Number(prefill) - prices("AAPL").last) < 0.011, "Cost not prefilled with current price: " + prefill);
    assert(await page.locator('[data-testid="add-stock-preview"]').isDisabled(), "Preview enabled with empty shares");
    await page.locator('[data-testid="add-stock-shares"]').fill("10");
    await page.locator('[data-testid="add-stock-cost"]').fill("120");
    assert.equal((await page.locator('[data-testid="add-stock-total"]').innerText()).trim(), "$1,200.00");
    assert((await page.locator('[data-testid="add-stock-sheet"]').innerText()).includes("仅保存在当前设备的浏览器中"), "Missing local-only footnote");
    await page.locator('[data-testid="add-stock-preview"]').click();
    await page.locator('[data-testid="add-stock-confirm"]').waitFor();
    const review = await page.locator('[data-testid="add-stock-sheet"]').innerText();
    for (const want of ["确认新增股票", "10 股", "$120.00", "$1,200.00", "当前市值", "返回", "确认添加"]) {
      assert(review.includes(want), "Review missing " + want + ": " + review);
    }
    await layout();
    await shot("add-stock-review-zh-light.png");
    await page.locator('[data-testid="add-stock-confirm"]').click();
    await page.locator('[data-testid="add-stock-sheet"]').waitFor({ state: "detached" });
    await page.locator('[data-holding-row="AAPL"]').waitFor();
    assert.equal(await countLabel(), "持仓 · 29");
    assert.equal((await renderedRows()).length, 29);
    const expected = beforeTotal + 10 * prices("AAPL").last;
    await waitFor(async () => Math.abs((await totalValue()) - expected) <= 1);
    await page.locator('[data-holding-row="AAPL"] svg').first().waitFor();
    // The total chart redraws once the new symbol's bars arrive; capture it drawn, not blank.
    await page.locator(".chart-block svg.chart-svg").waitFor();
    await cleanText();
    await layout();
    // Scroll so the new AAPL row is in view together with the updated count and total.
    await page.locator('[data-holding-row="AAPL"]').scrollIntoViewIfNeeded();
    await settle(100);
    assert(await page.locator('[data-holding-row="AAPL"]').isVisible(), "AAPL row not visible");
    await shot("add-stock-added-zh-light.png");
    return "Total " + beforeTotal.toFixed(2) + " -> " + (await totalValue()).toFixed(2);
  });

  await check("Add stock: added ticker persists after reload", async () => {
    await page.reload({ waitUntil: "networkidle" });
    await readyHome();
    assert.equal(await page.locator('[data-holding-row="AAPL"]').count(), 1, "AAPL lost after reload");
    assert.equal(await countLabel(), "持仓 · 29");
  });

  await check("Add stock: detail page and add/reduce sheet work for the added stock", async () => {
    await page.locator('[data-holding-row="AAPL"]').click();
    await page.waitForURL(/stock\/AAPL/);
    await page.locator('[data-testid="stock-change"]').waitFor();
    const text = await cleanText();
    assert(!text.includes("未找到该持仓"), "Added stock detail not found");
    assert(text.includes("Apple Inc."), "Added stock name missing on detail: " + text.slice(0, 200));
    await layout();
  });

  await check("Add stock: reducing the added stock to 0 removes it", async () => {
    const reduce = page.getByRole("button", { name: "减仓", exact: true });
    await reduce.click();
    await page.locator('[data-testid="edit-shares-input"]').fill("10");
    await page.locator('[data-testid="edit-review-btn"]').click();
    await page.locator('[data-testid="edit-confirm-btn"]').click();
    await page.goto(origin + BASE, { waitUntil: "networkidle" });
    await readyHome();
    assert.equal(await page.locator('[data-holding-row="AAPL"]').count(), 0, "AAPL still listed after reducing to 0");
    assert.equal(await countLabel(), "持仓 · 28");
    await page.reload({ waitUntil: "networkidle" });
    await readyHome();
    assert.equal(await page.locator('[data-holding-row="AAPL"]').count(), 0, "Removed AAPL came back after reload");
  });

  for (const lang of ["zh", "en"]) {
    for (const theme of ["light", "dark"]) {
      await check("Add stock " + lang + " " + theme + ": sheet steps fit 390x844 without overflow", async () => {
        await open({ lang, theme });
        await readyHome();
        await page.locator('[data-testid="add-stock-btn"]').click();
        await lookupTicker("MSFT");
        await page.locator('[data-testid="add-stock-match"]').waitFor();
        const sheetText = await page.locator('[data-testid="add-stock-sheet"]').innerText();
        assert.equal(/[\u4e00-\u9fff]/.test(sheetText), lang === "zh", "Sheet language mismatch: " + sheetText);
        await layout();
        if (lang === "en" && theme === "dark") await shot("add-stock-sheet-en-dark.png");
        await page.locator('[data-testid="add-stock-match"]').click();
        await page.locator('[data-testid="add-stock-shares"]').fill("3");
        await layout();
        await page.locator('[data-testid="add-stock-preview"]').click();
        await page.locator('[data-testid="add-stock-confirm"]').waitFor();
        await layout();
        await page.locator('[data-testid="add-stock-confirm"]').click();
        await page.locator('[data-holding-row="MSFT"]').waitFor();
        assert.equal((await renderedRows()).length, 29);
        await layout();
        await cleanText();
      });
    }
  }

  // #12: confirmation must not pass a second tap through to the page underneath.
  const tid = (id) => page.locator('[data-testid="' + id + '"]');
  const center = async (loc) => {
    const b = await loc.boundingBox();
    assert(b, "Element has no bounding box");
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const underlying = async ({ x, y }) => page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y)?.closest("button, a, [data-holding-row]");
    return el ? (el.getAttribute("data-holding-row") || el.getAttribute("data-testid") || el.className) : "";
  }, [x, y]);
  const overlayData = async () => JSON.parse(await page.evaluate(() => localStorage.getItem("parent-holdings.overlay.v1")) || "{}");

  await check("#12 double-tap confirm adds exactly one stock and stays on home", async () => {
    for (const delay of [120, 250]) {
      await open({ lang: "zh" });
      await readyHome();
      await page.locator('[data-holding-row="QQQ"]').scrollIntoViewIfNeeded();
      await tid("add-stock-btn").click();
      await lookupTicker("AAPL");
      await tid("add-stock-match").click();
      await tid("add-stock-shares").fill("0.5");
      await tid("add-stock-cost").fill("300");
      await tid("add-stock-preview").click();
      await tid("add-stock-confirm").waitFor();
      await settle();
      const p = await center(tid("add-stock-confirm"));
      await page.locator('[data-holding-row="QQQ"]').evaluate((el, y) => {
        const b = el.getBoundingClientRect();
        window.scrollBy({ top: b.top + b.height / 2 - y, behavior: "instant" });
      }, p.y);
      await settle();
      const at = await center(tid("add-stock-confirm"));
      await page.touchscreen.tap(at.x, at.y);
      await page.waitForTimeout(delay);
      const under = await underlying(at);
      assert((await renderedRows()).includes(under), "Test setup: expected a holding row underneath the confirm button, got " + under);
      await page.touchscreen.tap(at.x, at.y);
      await page.waitForTimeout(600);
      assert(!new URL(page.url()).pathname.includes("/stock/"), "Second tap opened a detail page: " + page.url());
      assert.equal(await tid("add-stock-sheet").count(), 0);
      assert.equal(await page.locator('[data-holding-row="AAPL"]').count(), 1);
      assert.equal((await renderedRows()).length, 29);
      assert.equal((await overlayData()).AAPL.quantity, 0.5);
    }
    // Normal navigation must work again after the brief blocking period.
    await page.touchscreen.tap(...Object.values(await center(page.locator('[data-holding-row="QQQ"]'))));
    await page.waitForURL(/stock\/QQQ/);
  });

  await check("#12 double-tap confirm on add/reduce sheet does not reach the page underneath", async () => {
    for (const mode of ["add", "reduce", "remove"]) {
      await open({ lang: "zh", route: "stock/NVDA" });
      const trigger = tid(mode === "add" ? "add-pos-btn" : "reduce-pos-btn");
      await trigger.click();
      await tid("edit-shares-input").fill(mode === "remove" ? "30" : "1");
      await tid("edit-review-btn").click();
      await tid("edit-confirm-btn").waitFor();
      await settle();
      const p = await center(tid("edit-confirm-btn"));
      await page.touchscreen.tap(p.x, p.y);
      await page.waitForTimeout(150);
      await page.locator('[role="dialog"]').waitFor({ state: "detached" });
      if (mode === "remove") {
        await page.locator('[data-holding-row="QQQ"]').waitFor();
        await page.locator('[data-holding-row="QQQ"]').evaluate((el, y) => {
          const b = el.getBoundingClientRect();
          window.scrollBy({ top: b.top + b.height / 2 - y, behavior: "instant" });
        }, p.y);
      }
      const under = await underlying(p);
      assert(under, "Test setup: no control underneath for " + mode);
      await page.touchscreen.tap(p.x, p.y);
      await page.waitForTimeout(600);
      assert.equal(await page.locator('[role="dialog"]').count(), 0, mode + ": second tap reopened a sheet");
      const urlPath = new URL(page.url()).pathname;
      if (mode === "remove") {
        assert.equal(urlPath.replace(/\/?$/, "/"), BASE, "Removing position: second tap navigated to " + page.url());
        assert.equal((await renderedRows()).length, 27);
      } else {
        assert.equal(urlPath, BASE + "stock/NVDA");
        assert.equal((await overlayData()).NVDA.quantity, mode === "add" ? 31 : 29);
      }
    }
  });

  await check("#12 invalid shares and cost show hints only after interaction", async () => {
    for (const [lang, theme] of [["zh", "light"], ["en", "dark"]]) {
      await open({ lang, theme });
      await readyHome();
      const sharesHint = lang === "zh" ? "请输入大于 0 的股数" : "Enter shares greater than 0";
      const costHint = lang === "zh" ? "请输入大于 0 的成本" : "Enter a cost greater than 0";
      const start = async () => {
        await tid("add-stock-btn").click();
        await lookupTicker("AAPL");
        await tid("add-stock-match").click();
        await tid("add-stock-shares").waitFor();
        await settle(150);
      };
      const hints = async (shares, cost) => {
        const sheet = tid("add-stock-sheet");
        const errorsShown = await sheet.locator(".field-error").allInnerTexts();
        assert.deepEqual(errorsShown.map(s => s.trim()), [shares && sharesHint, cost && costHint].filter(Boolean));
      };
      await start();
      await hints(false, false);
      assert(await tid("add-stock-preview").isDisabled());

      // Tapping the disabled preview button explains the untouched empty field.
      const p = await center(tid("add-stock-preview"));
      await page.touchscreen.tap(p.x, p.y);
      await settle(50);
      await hints(true, false);
      assert.equal(await tid("add-stock-confirm").count(), 0);

      await tid("add-stock-shares").fill("2");
      await hints(false, false);
      for (const field of ["shares", "cost"]) {
        const input = tid("add-stock-" + field);
        const hint = tid("add-stock-" + field + "-error");
        for (const value of ["0", "-1", ""]) {
          await input.fill("2");
          await input.fill(value);
          await hint.waitFor({ state: "visible" });
          await hints(field === "shares", field === "cost");
          assert(await tid("add-stock-preview").isDisabled(), field + " invalid value enabled preview: " + value);
          const a = await input.boundingBox(), b = await hint.boundingBox();
          assert(b.y >= a.y + a.height - 1, field + " hint is not below its input");
        }
        await input.fill("0.5");
        await hints(false, false);
      }
      assert(!(await tid("add-stock-preview").isDisabled()), "Valid fractional values did not enable preview");

      // Reopening resets the validation state.
      await page.getByRole("dialog").locator(".sheet-actions .btn-secondary").click();
      await tid("add-stock-sheet").waitFor({ state: "detached" });
      await start();
      await hints(false, false);
      await tid("add-stock-shares").fill("0");
      await hints(true, false);
      await tid("add-stock-cost").fill("-5");
      await hints(true, true);
      await page.evaluate(() => document.activeElement?.blur());
      await layout();
      await cleanText();
      await page.locator('[data-testid="add-stock-sheet"]').evaluate(el => {
        const panel = el.getBoundingClientRect();
        const items = [...el.querySelectorAll(".field-label, .add-total, .sheet-actions, .add-note")].map(e => e.getBoundingClientRect());
        if (panel.top < 0 || panel.bottom > innerHeight + 1) throw new Error("Sheet exceeds viewport");
        for (const h of el.querySelectorAll(".field-error")) {
          if (h.scrollWidth > h.clientWidth + 1) throw new Error("Hint is truncated");
        }
        for (let i = 1; i < items.length; i++) {
          if (items[i].top < items[i - 1].bottom - 1) throw new Error("Sheet elements overlap");
        }
      });
      await shot("add-stock-invalid-hint-" + lang + "-" + theme + ".png");
    }
  });
  // Simulated limit buy (variant B + home orders pill).
  {
    const ORDERS = "parent-holdings.limitOrders.v1";
    const OVERLAY = "parent-holdings.overlay.v1";
    const placedEarlier = Date.parse("2026-12-23T15:00:00Z"); // 10:00 ET, before FIXED_NOW 12:00 ET
    const order = (id, symbol, targetPrice, shares, placedAt = placedEarlier) => ({ id, symbol, targetPrice, shares, placedAt });
    const openWith = async ({ lang = "zh", theme = "light", orders = [], route = "", controlTime = false } = {}) => {
      const storage = { "parent-holdings.locale.v1": lang, "parent-holdings.theme.v1": theme };
      if (orders.length) storage[ORDERS] = JSON.stringify(orders);
      await openPage({ lang, theme, route, storage, controlTime });
    };
    const stored = async (key) => JSON.parse((await page.evaluate((k) => localStorage.getItem(k), key)) || "null");
    const pillText = async () => ((await tid("limit-orders-pill").count()) ? (await tid("limit-orders-pill").innerText()).trim() : "");
    const noOverflow = async () => { await layout(); await cleanText(); };

    await check("Limit buy: add sheet has Market/Limit toggle, default Market keeps existing fields", async () => {
      limitLows = { NVDA: 999 };
      await openWith();
      await readyHome();
      assert.equal(await tid("limit-orders-pill").count(), 0, "Pill shown with no orders");
      await page.locator('[data-holding-row="NVDA"]').click();
      await tid("add-pos-btn").click();
      await tid("price-mode-toggle").waitFor();
      assert.equal(await tid("price-mode-market").getAttribute("aria-selected"), "true", "Market is not the default");
      assert.equal((await tid("price-mode-market").innerText()).trim(), "现价");
      assert.equal((await tid("price-mode-limit").innerText()).trim(), "限价");
      assert(await tid("edit-price-input").isVisible(), "Market mode lost the price field");
      assert(await tid("edit-review-btn").isVisible(), "Market mode lost the review button");
      assert.equal(await tid("limit-target").count(), 0, "Limit fields shown in market mode");
      await tid("price-mode-limit").click();
      assert(await tid("limit-target").isVisible(), "Target price missing in limit mode");
      assert(await tid("limit-shares").isVisible(), "Shares missing in limit mode");
      assert.equal((await tid("limit-place-btn").innerText()).trim(), "确认挂单");
      const note = await page.locator(".limit-note").innerText();
      assert(note.includes("价格 ≤ 目标价时自动记入持仓") && note.includes("仅保存在当前设备"), "Footnote mismatch: " + note);
      await tid("limit-target").fill("0");
      await tid("limit-shares").fill("");
      await tid("limit-place-btn").click();
      assert(await tid("limit-target-error").isVisible(), "No hint for target 0");
      assert(await tid("limit-shares-error").isVisible(), "No hint for empty shares");
      assert.equal(await stored(ORDERS), null, "Invalid order was stored");
      await noOverflow();
    });

    await check("Limit buy: placing an order shows the home pill and the detail line; survives reload", async () => {
      limitLows = { NVDA: 999 };
      await openWith();
      await readyHome();
      await page.locator('[data-holding-row="NVDA"]').click();
      await tid("add-pos-btn").click();
      await tid("price-mode-limit").click();
      await tid("limit-target").fill("100");
      await tid("limit-shares").fill("10");
      assert.equal((await tid("limit-est").innerText()).trim(), "$1,000.00");
      await settle();
      await shot("limit-toggle-zh-light.png");
      await tid("limit-place-btn").click();
      await tid("limit-pending-line").waitFor();
      const line = (await tid("limit-pending-line").innerText()).replace(/\s+/g, " ");
      assert(line.includes("挂单 · ≤ $100.00 · 10 股") && line.includes("取消挂单"), "Detail line mismatch: " + line);
      await noOverflow();
      await shot("limit-detail-line-zh-light.png");
      await page.waitForTimeout(700);
      await page.locator('[data-testid="back-btn"]').click();
      await readyHome();
      assert.equal(await pillText(), "挂单 · 1");
      await page.reload({ waitUntil: "networkidle" });
      await readyHome();
      assert.equal(await pillText(), "挂单 · 1", "Order lost after reload");
      assert.equal((await stored(ORDERS)).length, 1);
      await tid("limit-orders-pill").click();
      await tid("limit-orders-sheet").waitFor();
      const row = (await tid("limit-order-row").innerText()).replace(/\s+/g, " ");
      assert(row.includes("NVDA") && row.includes("≤ $100.00 · 10 股") && row.includes("当前价"), "Order row mismatch: " + row);
      await noOverflow();
      await shot("limit-orders-sheet-zh-light.png");
    });

    await check("Limit buy: cancel from the orders sheet and from the detail line removes the order", async () => {
      limitLows = { NVDA: 999, QQQ: 999 };
      await openWith({ orders: [order("a", "NVDA", 100, 10), order("b", "QQQ", 100, 2)] });
      await readyHome();
      await waitFor(async () => (await pillText()) === "挂单 · 2");
      await tid("limit-orders-pill").click();
      await tid("limit-orders-sheet").waitFor();
      await page.locator('[data-testid="limit-order-row"][data-symbol="QQQ"] [data-testid="limit-order-cancel"]').click();
      await waitFor(async () => (await tid("limit-order-row").count()) === 1);
      assert.equal(await pillText(), "挂单 · 1");
      await tid("limit-orders-close").click();
      await page.locator('[data-holding-row="NVDA"]').click();
      await tid("limit-pending-cancel").click();
      await tid("limit-pending-line").waitFor({ state: "detached" });
      await page.locator('[data-testid="back-btn"]').click();
      await readyHome();
      assert.equal(await tid("limit-orders-pill").count(), 0, "Pill still shown after cancelling all orders");
      assert.equal((await stored(ORDERS)).length, 0);
    });

    await check("Limit buy: low above target does not fill", async () => {
      limitLows = { NVDA: 150 };
      await openWith({ orders: [order("a", "NVDA", 100, 10)] });
      await readyHome();
      await page.waitForTimeout(1500);
      assert.equal(await pillText(), "挂单 · 1", "Order filled although the low stayed above target");
      assert.equal(await tid("limit-fill-banner").count(), 0);
      assert.equal(await stored(OVERLAY), null);
    });

    await check("Limit buy: low at or below target fills at target with correct qty/avg; toast once; pill decrements", async () => {
      limitLows = { NVDA: 99.5, QQQ: 999 };
      await openWith({ orders: [order("a", "NVDA", 100, 10), order("b", "QQQ", 100, 2)] });
      await readyHome();
      await tid("limit-fill-banner").waitFor();
      const banner = (await tid("limit-fill-banner").innerText()).replace(/\s+/g, " ");
      const expectAvg = (30 * 172.08 + 10 * 100) / 40;
      const avgText = "$" + expectAvg.toFixed(2);
      assert(banner.includes("NVDA 限价单已成交：10 股 @ $100.00"), "Fill toast mismatch: " + banner);
      assert(banner.includes("当前持仓 40 股 · 平均成本 " + avgText), "Holding line mismatch: " + banner + " expected " + avgText);
      await waitFor(async () => (await pillText()) === "挂单 · 1");
      const ov = await stored(OVERLAY);
      assert.equal(ov.NVDA.quantity, 40);
      assert(Math.abs(ov.NVDA.averagePrice - expectAvg) < 1e-9, "Average cost wrong: " + ov.NVDA.averagePrice);
      assert.equal((await stored(ORDERS)).map((o) => o.symbol).join(","), "QQQ");
      await noOverflow();
      await shot("limit-filled-toast-zh-light.png");
      // Reload would re-apply the seeded orders from the init script, so reopen with the stored state instead.
      const snap = await page.evaluate(() => ({ ...localStorage }));
      await openPage({ lang: "zh", theme: "light", storage: snap });
      await readyHome();
      await page.waitForTimeout(1200);
      assert.equal(await tid("limit-fill-banner").count(), 0, "Fill toast repeated after reload");
      assert.equal(await pillText(), "挂单 · 1");
      assert.equal((await stored(OVERLAY)).NVDA.quantity, 40, "Fill applied twice");
      await page.locator('[data-holding-row="NVDA"]').click();
      await tid("pos-shares").waitFor();
      assert((await tid("pos-shares").innerText()).includes("40"), "Detail shares not updated");
      assert.equal((await tid("pos-avg-cost").innerText()).trim(), avgText);
    });

    await check("Limit buy: unheld ticker order from + sheet fills into a new holding (count +1)", async () => {
      limitLows = { NVDA: 999, AAPL: 999 };
      await openWith();
      await readyHome();
      await tid("add-stock-btn").click();
      await lookupTicker("AAPL");
      await tid("add-stock-match").click();
      await tid("price-mode-toggle").waitFor();
      assert.equal(await tid("price-mode-market").getAttribute("aria-selected"), "true");
      assert(await tid("add-stock-cost").isVisible(), "Market mode changed on add-stock sheet");
      await tid("price-mode-limit").click();
      await tid("add-limit-target").fill("90");
      await tid("add-limit-shares").fill("3");
      await tid("add-limit-place-btn").click();
      await tid("add-stock-sheet").waitFor({ state: "detached" });
      await waitFor(async () => (await pillText()) === "挂单 · 1");
      assert.equal((await renderedRows()).length, 28, "Unfilled order changed holdings");
      await page.waitForTimeout(700);
      await tid("limit-orders-pill").click();
      await page.waitForTimeout(500);
      const row = (await tid("limit-order-row").innerText()).replace(/\s+/g, " ");
      assert(row.includes("AAPL") && row.includes("尚未持有"), "Unheld tag missing: " + row);
      await tid("limit-orders-close").click();
      limitLows = { NVDA: 999, AAPL: 89 };
      await page.reload({ waitUntil: "networkidle" });
      await readyHome();
      await tid("limit-fill-banner").waitFor();
      const banner = (await tid("limit-fill-banner").innerText()).replace(/\s+/g, " ");
      assert(banner.includes("AAPL 限价单已成交：3 股 @ $90.00") && banner.includes("当前持仓 3 股 · 平均成本 $90.00"), "New holding toast mismatch: " + banner);
      assert.equal((await renderedRows()).length, 29);
      assert((await countLabel()).includes("29"));
      assert.equal(await tid("limit-orders-pill").count(), 0);
      const ov = await stored(OVERLAY);
      assert.equal(ov.AAPL.quantity, 3);
      assert.equal(ov.AAPL.averagePrice, 90);
      assert.equal(ov.AAPL.added, true);
    });

    await check("Limit buy: missing quote data never fills", async () => {
      limitLows = {};
      quotesDown = true;
      try {
        await openWith({ orders: [order("a", "NVDA", 100000, 10)] });
        await page.waitForTimeout(2500);
        assert.equal((await stored(ORDERS)).length, 1, "Order filled while quotes were unavailable");
        assert.equal(await stored(OVERLAY), null, "Holding changed while quotes were unavailable");
      } finally {
        quotesDown = false;
      }
    });

    await check("Limit buy: zh dark and en light sheets fit 390x844 without overflow", async () => {
      limitLows = { NVDA: 999, AAPL: 999 };
      for (const [lang, theme] of [["zh", "dark"], ["en", "light"]]) {
        await openWith({ lang, theme, orders: [order("a", "NVDA", 100, 10), { ...order("b", "AAPL", 90, 3), name: "Apple Inc." }] });
        await readyHome();
        assert(await tid("limit-orders-pill").isVisible(), lang + " " + theme + ": pill missing");
        await tid("limit-orders-pill").click();
        await tid("limit-orders-sheet").waitFor();
        assert.equal(await tid("limit-order-row").count(), 2);
        await noOverflow();
        await tid("limit-orders-close").click();
        await page.waitForTimeout(700);
        await page.goto(origin + BASE + "stock/NVDA", { waitUntil: "networkidle" });
        await tid("limit-pending-line").waitFor();
        await noOverflow();
        await tid("add-pos-btn").click();
        await tid("price-mode-limit").click();
        await tid("limit-target").fill("0");
        await tid("limit-place-btn").click();
        assert(await tid("limit-target-error").isVisible(), "No hint for target 0");
        await noOverflow();
      }
      limitLows = {};
    });

    await check("Limit buy: cancelling the last order closes the list and it stays closed when a new order is placed", async () => {
      limitLows = { NVDA: 999 };
      await openWith({ orders: [order("a", "NVDA", 100, 10)] });
      await readyHome();
      await waitFor(async () => (await pillText()) === "挂单 · 1");
      await tid("limit-orders-pill").click();
      await tid("limit-orders-sheet").waitFor();
      await tid("limit-order-cancel").click();
      await tid("limit-orders-sheet").waitFor({ state: "detached" });
      await page.waitForTimeout(700);
      await page.locator('[data-holding-row="NVDA"]').click();
      await tid("add-pos-btn").click();
      await tid("price-mode-limit").click();
      await tid("limit-target").fill("100");
      await tid("limit-shares").fill("5");
      await tid("limit-place-btn").click();
      await page.waitForTimeout(800);
      await page.locator('[data-testid="back-btn"]').click();
      await readyHome();
      await waitFor(async () => (await pillText()) === "挂单 · 1");
      assert.equal(await tid("limit-orders-sheet").count(), 0, "Orders sheet reopened by itself after a new order");
      limitLows = {};
    });

    await check("Limit buy: double-tap Place order stores one order and stays on the detail page", async () => {
      limitLows = { NVDA: 999 };
      await openWith();
      await readyHome();
      await page.locator('[data-holding-row="NVDA"]').click();
      await tid("add-pos-btn").click();
      await tid("price-mode-limit").click();
      await tid("limit-target").fill("100");
      await tid("limit-shares").fill("10");
      await settle();
      const box = await tid("limit-place-btn").boundingBox();
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(150);
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(800);
      assert.equal((await stored(ORDERS)).length, 1, "Double tap stored more than one order");
      assert(page.url().includes("/stock/NVDA"), "Double tap left the detail page: " + page.url());
      assert.equal(await tid("limit-pending-line").count(), 1);
      limitLows = {};
    });

    await check("Limit buy: English dark toggle, sheets and pill fit 390x844", async () => {
      limitLows = { NVDA: 999, AAPL: 999 };
      await openWith({ lang: "en", theme: "dark", orders: [order("a", "NVDA", 100, 10), { ...order("b", "AAPL", 90, 3), name: "Apple Inc." }] });
      await readyHome();
      assert.equal(await pillText(), "Orders · 2");
      await tid("limit-orders-pill").click();
      await tid("limit-orders-sheet").waitFor();
      const sheet = (await tid("limit-orders-sheet").innerText()).replace(/\s+/g, " ");
      assert(sheet.includes("Not held") && sheet.includes("Cancel order") && sheet.includes("Close"), "English orders sheet mismatch: " + sheet);
      await noOverflow();
      await tid("limit-orders-close").click();
      await page.goto(origin + BASE + "stock/NVDA", { waitUntil: "networkidle" });
      await tid("add-pos-btn").click();
      await tid("price-mode-limit").click();
      assert.equal((await tid("price-mode-market").innerText()).trim(), "Market");
      assert.equal((await tid("limit-place-btn").innerText()).trim(), "Place order");
      await tid("limit-target").fill("100");
      await tid("limit-shares").fill("10");
      await settle();
      await noOverflow();
      await shot("limit-toggle-en-dark.png");
      limitLows = {};
    });

    // #13 Marketable limits fill at the available price, never above the limit.
    const money = (n) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const near = (actual, expected, message) =>
      assert(Math.abs(actual - expected) < 1e-8, message + ": " + actual + " != " + expected);
    const reset13 = () => {
      limitLows = {};
      quoteOverrides = {};
      customBars = {};
      quotesDown = false;
      fallbackSnapshot = null;
    };
    const heldForm = async (symbol, target, shares) => {
      if (!page.url().includes("/stock/" + symbol)) {
        await page.goto(origin + BASE + "stock/" + symbol, { waitUntil: "networkidle" });
      }
      await tid("add-pos-btn").click();
      await tid("price-mode-limit").click();
      await tid("limit-target").fill(String(target));
      await tid("limit-shares").fill(String(shares));
    };
    const unheldForm = async (symbol, target, shares) => {
      await tid("add-stock-btn").click();
      await lookupTicker(symbol);
      await tid("add-stock-match").click();
      await tid("price-mode-limit").click();
      await tid("add-limit-target").fill(String(target));
      await tid("add-limit-shares").fill(String(shares));
    };
    const bannerText = async () => (await tid("limit-fill-banner").innerText()).replace(/\s+/g, " ");
    const assertPending = async (count = 1) => {
      await settle(300);
      assert.equal(((await stored(ORDERS)) || []).length, count, "Wrong number of pending orders");
      assert.equal(await stored(OVERLAY), null, "Holding changed although order should remain pending");
      assert.equal(await tid("limit-fill-banner").count(), 0, "Unexpected fill toast");
    };
    const checkToastLayout = async () => {
      await page.evaluate(() => window.scrollTo(0, 0));
      await settle();
      await noOverflow();
      await tid("limit-fill-banner").evaluate(el => {
        const r = el.getBoundingClientRect();
        if (r.left < 0 || r.right > innerWidth + 1 || r.top < 0 || r.bottom > innerHeight + 1)
          throw new Error("Fill toast is outside the viewport");
        for (const node of [el, ...el.querySelectorAll("*")]) {
          if (node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0)
            throw new Error("Fill toast text is truncated");
        }
      });
    };
    const ohlc = (iso, open, low) => ({
      ...bar(Date.parse(iso), open),
      open: String(open),
      low: String(low),
      high: String(Math.max(open, low)),
    });

    await check("#13 marketable limit fills immediately at current price with correct cost and average", async () => {
      reset13();
      try {
        await openWith();
        await readyHome();
        const h = holdings.find(x => x.symbol === "NVDA");
        const fill = prices("NVDA").last;
        await heldForm("NVDA", 200, 2);
        assert((await tid("limit-marketable").innerText()).includes(money(fill)));
        assert.equal((await tid("limit-est").innerText()).trim(), money(fill * 2));
        await noOverflow();

        const box = await tid("limit-place-btn").boundingBox();
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForTimeout(150);
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        await tid("limit-fill-banner").waitFor();

        const qty = h.quantity + 2;
        const avg = (h.quantity * h.price + 2 * fill) / qty;
        const ov = await stored(OVERLAY);
        near(ov.NVDA.quantity, qty, "Quantity");
        near(ov.NVDA.averagePrice, avg, "Average");
        near(ov.NVDA.quantity * ov.NVDA.averagePrice - h.quantity * h.price, fill * 2, "Added cost");
        assert.equal(((await stored(ORDERS)) || []).length, 0, "Immediate fill left a pending order");
        assert.equal(await tid("limit-pending-line").count(), 0);
        const banner = await bannerText();
        assert(banner.includes("NVDA 限价单已成交：2 股 @ " + money(fill)), banner);
        assert(banner.includes(money(avg)), banner);
        assert.equal((await tid("pos-avg-cost").innerText()).trim(), money(avg));
        assert(page.url().includes("/stock/NVDA"));
        await checkToastLayout();
        await shot("limit-immediate-fill-zh-light.png");
        await page.waitForTimeout(600);
        await page.locator('[data-testid="back-btn"]').click();
        await readyHome();
        assert.equal(await tid("limit-orders-pill").count(), 0, "Pending pill shown after immediate fill");

        const snap = await page.evaluate(() => ({ ...localStorage }));
        await openPage({ lang: "zh", theme: "light", storage: snap });
        await readyHome();
        await settle(300);
        near((await stored(OVERLAY)).NVDA.quantity, qty, "Fill repeated after reopening");
        assert.equal(await tid("limit-orders-pill").count(), 0);
      } finally { reset13(); }
    });

    await check("#13 unheld marketable order fills at current price with zero profit or loss", async () => {
      reset13();
      try {
        await openWith({ lang: "en", theme: "dark" });
        await readyHome();
        const fill = prices("MSFT").last;
        await unheldForm("MSFT", 110, 2);
        assert((await tid("add-limit-marketable").innerText()).includes(money(fill)));
        assert.equal((await tid("add-limit-est").innerText()).trim(), money(fill * 2));
        await noOverflow();
        await tid("add-limit-place-btn").click();
        await tid("add-stock-sheet").waitFor({ state: "detached" });
        await tid("limit-fill-banner").waitFor();
        const banner = await bannerText();
        assert(banner.includes(("MSFT limit order filled: 2 shares @ " + money(fill))), banner);
        assert(banner.includes(money(fill)), banner);
        const ov = await stored(OVERLAY);
        assert.equal(ov.MSFT.quantity, 2);
        assert.equal(ov.MSFT.averagePrice, fill);
        await waitFor(async () => (await renderedRows()).length === 29);
        assert.equal((await renderedRows()).filter(x => x === "MSFT").length, 1);
        assert.equal(((await stored(ORDERS)) || []).length, 0);
        assert.equal(await tid("limit-orders-pill").count(), 0);
        await waitFor(async () => Math.abs((await totalValue()) - (expectedTotal() + 2 * fill)) <= 1);
        await checkToastLayout();
        await page.waitForTimeout(600);
        await page.locator('[data-holding-row="MSFT"]').click();
        await tid("pos-avg-cost").waitFor();
        assert.equal((await tid("pos-avg-cost").innerText()).trim(), money(fill));
        const totalReturn = (await page.locator(".returns-list .return-row").last().innerText()).replace(/\s+/g, " ");
        assert(/Total return \+?\$0\.00 \(\+?0\.00%\)/.test(totalReturn), "P/L after fill: " + totalReturn);
        await checkToastLayout();
        await tid("limit-fill-banner").waitFor();
        await shot("limit-immediate-fill-en-dark.png");
      } finally { reset13(); }
    });

    await check("#13 equal limit fills immediately; pending orders are preserved alongside immediate fills", async () => {
      reset13();
      try {
        await openWith({ orders: [order("keep", "QQQ", 1, 1)] , route: "stock/NVDA" });
        await tid("add-pos-btn").waitFor();
        const current = prices("NVDA").last;
        await heldForm("NVDA", current, 0.5);
        await tid("limit-place-btn").click();
        await tid("limit-fill-banner").waitFor();
        assert((await bannerText()).includes(money(current)));
        assert.deepEqual((await stored(ORDERS)).map(o => o.id), ["keep"]);
      } finally { reset13(); }
    });

    await check("#13 history fills at target when the first triggering bar opens above target", async () => {
      reset13();
      try {
        customBars.NVDA = {
          "1D": [
            // Intentionally unordered: a later gap must not override the first chronological trigger.
            ohlc("2026-12-23T16:30:00Z", 90, 89),
            ohlc("2026-12-23T15:30:00Z", 104, 99),
            ohlc("2026-12-23T14:30:00Z", 80, 79), // before placement
            ohlc("2026-12-23T15:00:00Z", 110, 105),
          ],
        };
        await openWith({ orders: [order("a", "NVDA", 100, 2)] });
        await readyHome();
        await tid("limit-fill-banner").waitFor();
        const h = holdings.find(x => x.symbol === "NVDA");
        near((await stored(OVERLAY)).NVDA.averagePrice, (h.quantity * h.price + 200) / (h.quantity + 2), "History average");
        assert((await bannerText()).includes("@ $100.00"));
      } finally { reset13(); }
    });

    await check("#13 history fills at the open when the first triggering bar gaps below target", async () => {
      reset13();
      try {
        customBars.AAPL = {
          "1D": [
            ohlc("2026-12-23T15:00:00Z", 110, 105),
            ohlc("2026-12-23T15:30:00Z", 94, 92),
            ohlc("2026-12-23T16:30:00Z", 85, 84),
          ],
        };
        // Older order: only daily bars reach its placement date.
        customBars.MSFT = {
          "1D": [ohlc("2026-12-23T14:30:00Z", 105, 104)],
          "5D": [ohlc("2026-12-23T14:30:00Z", 105, 104)],
          "1Y": [
            ohlc("2026-12-18T05:00:00Z", 100, 99),
            ohlc("2026-12-21T05:00:00Z", 93, 91),
          ],
        };
        await openWith({
          orders: [
            { ...order("a", "AAPL", 100, 2), name: "Apple Inc." },
            { ...order("b", "MSFT", 96, 1, Date.parse("2026-12-18T20:00:00Z")), name: "Microsoft Corporation" },
          ],
        });
        await readyHome();
        await waitFor(async () => {
          const ov = await stored(OVERLAY);
          return !!ov?.AAPL && !!ov?.MSFT;
        });
        const ov = await stored(OVERLAY);
        assert.equal(ov.AAPL.averagePrice, 94);
        assert.equal(ov.MSFT.averagePrice, 93);
        const banner = await bannerText();
        assert(banner.includes("AAPL 限价单已成交：2 股 @ $94.00"), banner);
        assert(banner.includes("MSFT 限价单已成交：1 股 @ $93.00"), banner);
      } finally { reset13(); }
    });

    await check("#13 every quote refresh evaluates all pending orders at the current price", async () => {
      reset13();
      try {
        customBars.NVDA = { "1D": [ohlc("2026-12-23T14:30:00Z", 150, 149)] };
        customBars.MSFT = { "1D": [ohlc("2026-12-23T14:30:00Z", 120, 119)] };
        quoteOverrides.NVDA = { last: "150", low: "149" };
        quoteOverrides.MSFT = { last: "120", low: "119" };
        await openWith({
          controlTime: true,
          orders: [
            order("a", "NVDA", 145, 1),
            order("b", "MSFT", 110, 2),
            order("c", "QQQ", 1, 1),
          ],
        });
        await readyHome();
        await assertPending(3);

        // First refresh changes nothing; the next one must still evaluate every order.
        await page.clock.fastForward(60_000);
        await page.waitForLoadState("networkidle");
        await assertPending(3);

        quoteOverrides.NVDA = { last: "140", low: "140" };
        quoteOverrides.MSFT = { last: "108", low: "108" };
        await page.clock.fastForward(60_000);
        await waitFor(async () => ((await stored(ORDERS)) || []).length === 1);
        const ov = await stored(OVERLAY);
        const h = holdings.find(x => x.symbol === "NVDA");
        near(ov.NVDA.quantity, h.quantity + 1, "Refreshed quantity");
        near(ov.NVDA.averagePrice, (h.quantity * h.price + 140) / (h.quantity + 1), "Refreshed average");
        assert.equal(ov.MSFT.averagePrice, 108);
        const banner = await bannerText();
        assert(banner.includes("@ $140.00") && banner.includes("@ $108.00"), banner);
        assert.deepEqual((await stored(ORDERS)).map(o => o.id), ["c"]);
      } finally { reset13(); }
    });

    await check("#13 stale snapshot, old quotes, and closed market never fill immediately", async () => {
      reset13();
      try {
        const snapshot = { fetchedAt: FIXED_NOW.toISOString(), quotes: {} };
        for (const symbol of KNOWN_QUOTES) {
          const p = prices(symbol);
          snapshot.quotes[symbol] = {
            symbol, last: p.last, previousClose: p.previous, change: p.delta, changePct: 0,
            lastTime: FIXED_NOW.toISOString(), lastTimeDate: "", marketStatus: "REG_MKT",
          };
        }
        fallbackSnapshot = snapshot;
        quotesDown = true;
        await openWith();
        await page.locator("[data-holding-row]").first().waitFor();
        await heldForm("NVDA", 1000, 1);
        assert.equal(await tid("limit-marketable").count(), 0);
        await tid("limit-place-btn").click();
        await assertPending();
        await page.waitForTimeout(600);
        await page.goto(origin + BASE, { waitUntil: "networkidle" });
        await unheldForm("MSFT", 1000, 1);
        await tid("add-limit-place-btn").click();
        await assertPending(2);

        reset13();
        // No bar has started since placement; only the old quote is available.
        customBars.NVDA = { "1D": [ohlc("2026-12-23T16:00:00Z", 174, 173)] };
        quoteOverrides.NVDA = { last_time: "2026-12-23T11:00:00.000-05:00" };
        await openWith({ route: "stock/NVDA" });
        await heldForm("NVDA", 1000, 1);
        assert.equal(await tid("limit-marketable").count(), 0);
        await tid("limit-place-btn").click();
        await assertPending();

        // A refresh failure after a successful live load also prevents immediate fills.
        reset13();
        // Only bars from before placement, so the pending-order check has no new price data.
        customBars.NVDA = { "1D": [ohlc("2026-12-23T16:00:00Z", 174, 173)] };
        customBars.MSFT = { "1D": [ohlc("2026-12-23T16:00:00Z", 100, 99)] };
        await openWith({ route: "stock/NVDA", controlTime: true });
        await heldForm("NVDA", 1000, 1);
        await tid("limit-marketable").waitFor();
        quotesDown = true;
        fallbackSnapshot = snapshot;
        await page.clock.fastForward(60_000);
        await waitFor(async () => (await tid("limit-marketable").count()) === 0);
        await tid("limit-place-btn").click();
        await assertPending();

        // Same day's quotes outside regular hours, even if the feed still reports REG_MKT.
        reset13();
        // Only bars from before placement, so the pending-order check has no new price data.
        customBars.NVDA = { "1D": [ohlc("2026-12-23T16:00:00Z", 174, 173)] };
        customBars.MSFT = { "1D": [ohlc("2026-12-23T16:00:00Z", 100, 99)] };
        await openWith({ route: "stock/NVDA" });
        await heldForm("NVDA", 1000, 1);
        await page.clock.setFixedTime(new Date("2026-12-23T21:05:00Z"));
        await tid("limit-place-btn").click();
        await assertPending();

        // Feed reports a closed market during otherwise regular hours.
        for (const symbol of KNOWN_QUOTES) {
          quoteOverrides[symbol] = {
            curmktstatus: "POST_MKT",
            last_time: "2026-12-23T11:59:59.000-05:00",
          };
        }
        await openWith();
        await readyHome();
        await unheldForm("MSFT", 1000, 1);
        assert.equal(await tid("add-limit-marketable").count(), 0);
        await tid("add-limit-place-btn").click();
        await assertPending();
      } finally { reset13(); }
    });

    await check("#13 huge numeric inputs are rejected with inline hints", async () => {
      reset13();
      try {
        await openWith({ route: "stock/NVDA" });
        for (const huge of ["1000000001", "1e308"]) {
          await heldForm("NVDA", huge, huge);
          assert.equal((await tid("limit-target-error").innerText()).trim(), "请输入不超过 1,000,000,000 的数值");
          assert(await tid("limit-shares-error").isVisible());
          assert(!(await page.locator("body").innerText()).includes("∞"), "Infinity displayed");
          await tid("limit-place-btn").click();
          await assertPending(0);
          await noOverflow();
          await page.getByRole("dialog").locator(".sheet-actions .btn-secondary").click();

          await tid("add-pos-btn").click();
          await tid("price-mode-market").click();
          await tid("edit-shares-input").fill(huge);
          await tid("edit-too-large").waitFor();
          assert(await tid("edit-review-btn").isDisabled());
          await page.getByRole("dialog").locator(".sheet-actions .btn-secondary").click();
        }

        await openWith({ lang: "en", theme: "dark" });
        await readyHome();
        await unheldForm("MSFT", "1e308", "2");
        assert.equal((await tid("add-limit-target-error").innerText()).trim(), "Enter a value up to 1,000,000,000");
        await tid("add-limit-place-btn").click();
        await assertPending(0);
        await tid("add-limit-target").fill("90");
        await tid("add-limit-shares").fill("1e308");
        assert(await tid("add-limit-shares-error").isVisible());
        assert(!(await page.locator("body").innerText()).includes("∞"), "Infinity displayed");
        await tid("price-mode-market").click();
        await tid("add-stock-shares").fill("1e308");
        await tid("add-stock-cost").fill("1000000001");
        assert.equal((await tid("add-stock-shares-error").innerText()).trim(), "Enter a value up to 1,000,000,000");
        assert.equal((await tid("add-stock-cost-error").innerText()).trim(), "Enter a value up to 1,000,000,000");
        assert(await tid("add-stock-preview").isDisabled());
        assert(!(await page.locator("body").innerText()).includes("∞"), "Infinity displayed");
        await noOverflow();

        // Chrome clears a numeric input whose value overflows to Infinity; confirmation stays blocked.
        await tid("add-stock-shares").fill("1e309");
        await tid("add-stock-shares").blur();
        assert(await tid("add-stock-shares-error").isVisible());
        assert(await tid("add-stock-preview").isDisabled());

        // The boundary itself remains valid for one field.
        await tid("price-mode-limit").click();
        await tid("add-limit-target").fill("1");
        await tid("add-limit-shares").fill("1000000000");
        assert.equal(await tid("add-limit-shares-error").count(), 0);
        await tid("add-limit-place-btn").click();
        await waitFor(async () => ((await stored(ORDERS)) || []).length === 1);
      } finally { reset13(); }
    });

    await check("#13 home orders pill and cancel buttons have tap targets of at least 44px", async () => {
      reset13();
      try {
        await openWith({ orders: [order("a", "NVDA", 1, 1)] });
        await readyHome();
        const assertTap = async (id) => {
          const loc = tid(id);
          await loc.scrollIntoViewIfNeeded();
          await settle();
          const failures = await loc.evaluate(el => {
            const r = el.getBoundingClientRect();
            const x = r.left + r.width / 2;
            const y = r.top + r.height / 2;
            const failures = [];
            for (const dx of [-21.5, 0, 21.5]) {
              for (const dy of [-21.5, 0, 21.5]) {
                const hit = document.elementFromPoint(x + dx, y + dy);
                if (!hit || !(hit === el || el.contains(hit))) {
                  failures.push({ dx, dy, hit: hit ? String(hit.className) : null, width: r.width, height: r.height });
                }
              }
            }
            return failures;
          });
          assert.deepEqual(failures, [], id + " tap target is smaller than 44px or obscured");
        };
        await assertTap("limit-orders-pill");
        await tid("limit-orders-pill").click();
        await tid("limit-orders-sheet").waitFor();
        await assertTap("limit-order-cancel");
        await tid("limit-orders-close").click();
        await page.goto(origin + BASE + "stock/NVDA", { waitUntil: "networkidle" });
        await tid("limit-pending-cancel").waitFor();
        await assertTap("limit-pending-cancel");
      } finally { reset13(); }
    });

  }

}


await run(tests, ["zh-light.png","zh-dark.png","en-light.png","en-dark.png","add-stock-sheet-zh-light.png","add-stock-review-zh-light.png","add-stock-added-zh-light.png","add-stock-sheet-en-dark.png","add-stock-invalid-hint-zh-light.png","add-stock-invalid-hint-en-dark.png","limit-toggle-zh-light.png","limit-orders-sheet-zh-light.png","limit-detail-line-zh-light.png","limit-filled-toast-zh-light.png","limit-toggle-en-dark.png","limit-immediate-fill-zh-light.png","limit-immediate-fill-en-dark.png","shimmer-loading-zh-light.png","shimmer-loading-en-dark.png","shimmer-loaded-zh-light.png"]);
