// Regenerates store-assets/<lang>/youtube-{search,watch}.png (see README).
// Usage: npm i playwright-core (anywhere), then
//   node capture-youtube.js <extensionDir> <outDir> [lang,lang,...]
// (omit the language list to capture every language in MARKETS)
// Live, signed-out YouTube with the extension loaded at its defaults, with
// YouTube's UI language (hl) and region (gl) set to that market. Writes
// *.rgba.png; convert to 24-bit no-alpha before upload. Live results
// change, so look over every capture before uploading and re-run any
// language whose results show something unsuitable for a store listing.
const { chromium } = require("playwright-core");
const fs = require("fs");
const path = require("path");
const os = require("os");

const EXT = path.resolve(process.argv[2]);
const OUT = path.resolve(process.argv[3]);
const LANGS = process.argv[4] ? process.argv[4].split(",") : null;
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const WATCH_ID = "jNQXAC9IVRw"; // "Me at the zoo", same video as the English shot

// "Easy recipes" in each language: a harmless query whose results normally
// include a Shorts shelf, so the search shot shows the blocking at work.
const MARKETS = {
  de: { hl: "de", gl: "DE", q: "einfache Rezepte" },
  ja: { hl: "ja", gl: "JP", q: "簡単レシピ" },
  hi: { hl: "hi", gl: "IN", q: "आसान रेसिपी" },
  id: { hl: "id", gl: "ID", q: "resep mudah" },
  ms: { hl: "ms", gl: "MY", q: "resepi mudah" },
  fil: { hl: "fil", gl: "PH", q: "madaling recipe" },
  vi: { hl: "vi", gl: "VN", q: "món ăn dễ làm" },
  th: { hl: "th", gl: "TH", q: "สูตรอาหารง่ายๆ" },
  ro: { hl: "ro", gl: "RO", q: "rețete ușoare" },
  pt_BR: { hl: "pt", gl: "BR", q: "receitas fáceis" },
  pt_PT: { hl: "pt-PT", gl: "PT", q: "receitas fáceis" },
  es: { hl: "es-419", gl: "MX", q: "recetas fáciles" },
  fr: { hl: "fr", gl: "FR", q: "recettes faciles" },
  ru: { hl: "ru", gl: "RU", q: "простые рецепты" },
  it: { hl: "it", gl: "IT", q: "ricette facili" },
  ko: { hl: "ko", gl: "KR", q: "간단한 요리" },
  zh_CN: { hl: "zh-CN", gl: "SG", q: "简单食谱" },
  zh_TW: { hl: "zh-TW", gl: "TW", q: "簡單食譜" },
  tr: { hl: "tr", gl: "TR", q: "kolay tarifler" },
  pl: { hl: "pl", gl: "PL", q: "łatwe przepisy" },
  nl: { hl: "nl", gl: "NL", q: "makkelijke recepten" },
  uk: { hl: "uk", gl: "UA", q: "прості рецепти" },
  ar: { hl: "ar", gl: "SA", q: "وصفات سهلة" },
};

// Ads are removed before each shot: they're third-party brands, target the
// capturing machine's location rather than `gl`, and change every load.
const AD_SELECTOR =
  "ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-sparkles-web-renderer, " +
  "ytd-search-pyv-renderer, ytd-companion-slot-renderer, ytd-action-companion-ad-renderer, " +
  "#player-ads, ytd-player-legacy-desktop-watch-ads-renderer";

// Up-next and results are whatever YouTube serves that minute; reload
// (up to MAX_TRIES) while anything on screen matches this. Not exhaustive,
// so still review every capture by eye.
const AVOID = /epstein|trump|putin|dark web|murder|kill|dead|death|war\b|assassin|extinct|karma|shock|horror|forbidden|ban(ned)?\b|exposed|トランプ|殺|死|전쟁|사망|убий|смерт|війн|ölüm|cinayet|morte|muert|meurtre|mort\b/i;
const MAX_TRIES = 6;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "ft-yt-")), {
    executablePath: EDGE,
    headless: false,
    viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--window-position=-2400,0"],
  });
  if (!ctx.serviceWorkers().length) await ctx.waitForEvent("serviceworker", { timeout: 20000 });

  for (const lang of LANGS || Object.keys(MARKETS)) {
    const { hl, gl, q } = MARKETS[lang];
    const shots = {
      search: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=${hl}&gl=${gl}&persist_hl=1&persist_gl=1`,
      watch: `https://www.youtube.com/watch?v=${WATCH_ID}&hl=${hl}&gl=${gl}&persist_hl=1&persist_gl=1`,
    };
    for (const [kind, url] of Object.entries(shots)) {
      const page = await ctx.newPage();
      let flagged = [];
      for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(6000); // let results/up-next render and the extension sweep them
        flagged = await page.evaluate(
          ({ ads, avoid }) => {
            document.querySelectorAll(ads).forEach((el) => el.remove());
            const re = new RegExp(avoid, "i");
            return [...document.querySelectorAll("#video-title, h3, .yt-lockup-metadata-view-model__title, yt-formatted-string")]
              .filter((el) => {
                const r = el.getBoundingClientRect();
                return r.top < innerHeight && r.bottom > 0 && r.width > 0 && re.test(el.textContent);
              })
              .map((el) => el.textContent.trim().slice(0, 60));
          },
          { ads: AD_SELECTOR, avoid: AVOID.source }
        );
        if (!flagged.length) break;
        console.log("  retry", lang, kind, attempt, flagged[0]);
      }
      if (kind === "watch") {
        // Paused at 0:00 with the controls showing, like the English shot.
        await page.evaluate(() => document.querySelector("video")?.pause());
        await page.mouse.move(450, 400);
        await page.waitForTimeout(800);
      }
      const shortsLinks = await page.evaluate(
        () => [...document.querySelectorAll('a[href*="/shorts/"]')].filter((a) => a.offsetParent).length
      );
      await page.screenshot({ path: path.join(OUT, `youtube-${kind}-${lang}.rgba.png`) });
      console.log("done", lang, kind, `visible /shorts/ links: ${shortsLinks}`, flagged.length ? `STILL FLAGGED: ${flagged[0]}` : "");
      await page.close();
    }
  }
  await ctx.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
