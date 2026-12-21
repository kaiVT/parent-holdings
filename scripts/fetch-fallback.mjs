import fs from "node:fs";
import path from "node:path";

const SYMBOLS = [
  "APP", "ASTS", "AVGO", "BMNR", "CRCL", "CRDO", "CRWV",
  "DRAM", "FIG", "GEMI", "GOOG", "HD", "HOOD", "HROW",
  "MAGS", "NCLD", "NVDA", "ORCL", "QQQ", "RCL", "SCHG",
  "SMH", "SOXX", "SPY", "TSLA", "VOO", "VST", "WMT",
];

const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

const HEADERS = {
  "User-Agent": UA,
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: "https://www.cnbc.com/",
};

function parseNum(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string") return NaN;
  const cleaned = v.replace(/[$,%+\s,]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function main() {
  const quoteUrl =
    `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${SYMBOLS.join("|")}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json`;

  const quoteJson = await fetchJson(quoteUrl);
  const rawQuotes = quoteJson?.FormattedQuoteResult?.FormattedQuote || [];
  const quotes = {};

  for (const q of rawQuotes) {
    const sym = String(q.symbol || "").toUpperCase();
    if (!sym) continue;
    const last = parseNum(q.last);
    const previousClose = parseNum(q.previous_day_closing);
    const change = parseNum(q.change);
    const changePct = parseNum(q.change_pct);
    quotes[sym] = {
      symbol: sym,
      last: Number.isFinite(last) ? last : previousClose,
      previousClose: Number.isFinite(previousClose) ? previousClose : last,
      change: Number.isFinite(change) ? change : 0,
      changePct: Number.isFinite(changePct) ? changePct : 0,
      lastTime: q.last_time || "",
      lastTimeDate: q.last_timedate || "",
      marketStatus: q.curmktstatus || "",
    };
  }

  const keys = ["1D", "5D", "1Y", "5Y"];
  const history = { fetchedAt: new Date().toISOString(), ranges: {} };

  for (const key of keys) {
    const bySymbol = {};
    await mapLimit(SYMBOLS, 6, async (sym) => {
      const url = `https://ts-api.cnbc.com/harmony/app/charts/${key}.json?symbol=${encodeURIComponent(sym)}`;
      try {
        const j = await fetchJson(url);
        const bars = j?.barData?.priceBars || [];
        const compact = [];
        for (const b of bars) {
          const t = Number(b.tradeTimeinMills);
          const c = parseNum(b.close);
          if (Number.isFinite(t) && Number.isFinite(c) && c > 0) {
            compact.push([t, Math.round(c * 10000) / 10000]);
          }
        }
        bySymbol[sym] = compact;
      } catch (err) {
        console.warn(`[warn] ${key} ${sym}: ${err.message}`);
        bySymbol[sym] = [];
      }
    });
    history.ranges[key] = bySymbol;
  }

  const outDir = path.resolve(process.cwd(), "public");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "fallback-quotes.json"),
    JSON.stringify({ fetchedAt: new Date().toISOString(), quotes }, null, 2)
  );
  fs.writeFileSync(
    path.join(outDir, "fallback-history.json"),
    JSON.stringify(history)
  );

  const qCount = Object.keys(quotes).length;
  console.log(`Saved fallback-quotes.json (${qCount} quotes) and fallback-history.json (${keys.join(", ")})`);
  for (const key of keys) {
    const nonEmpty = Object.values(history.ranges[key]).filter((a) => a.length > 0).length;
    console.log(`  ${key}: ${nonEmpty}/${SYMBOLS.length} symbols with bars`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
