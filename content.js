// Focus Tube — content script
//
// Blocking categories: Shorts player, Shorts shelves, Shorts in search,
// Loose Shorts (feeds/history/channels/up-next), Shorts links
// (nav/chip/tab), Mixes, Autoplay, Calm Mode, free-text Keywords, and
// Blocked Channels (a hard, deterministic block by channel identity —
// optionally populated automatically once you've watched 60% of a video,
// see AUTO_BLOCK_WATCH_FRACTION below). Everything is free — no daily cap,
// no tiers, no license keys.
//
// Also tracks watch time per YouTube video category (Education, Autos &
// Vehicles, Entertainment, etc. — YouTube's own official metadata) — see
// the "Watch time & category tracking" section below. Stored only in
// chrome.storage.local, never transmitted anywhere; the one exception to
// "no network calls" elsewhere in this file is a same-origin fetch back to
// youtube.com itself (never a third party) to read a video's own category
// after an in-app navigation — see that section for exactly when and why.
//
// Shadow DOM note: YouTube's newer components render inside shadow roots,
// invisible to plain querySelectorAll/.closest(). deepQueryAll() and
// closestAcrossShadow()/climbToCard() below account for that.

(function () {
  const SETTINGS_KEY = "focusTubeSettings";
  const STATS_KEY = "focusTubeStats";
  const CATEGORY_STATS_KEY = "focusTubeCategoryStats";

  const DEFAULT_SETTINGS = {
    enabled: true,
    blockShortsPlayer: true,
    shortsPlayerAction: "home", // "home" | "video"
    blockShelves: true,
    blockSearchShorts: true,
    blockLooseShorts: true,
    blockShortsLinks: true,
    blockMixes: true,
    blockEndscreenSuggestions: true, // removes the player's own end-of-video suggestion grid/teaser cards entirely — see ENDSCREEN_SELECTOR below
    blockExploreTopics: true, // removes the "Explore more topics" chip shelf on Home/Subscriptions
    blockContinueWatching: true, // removes any video card showing a "resume where you left off" progress bar — see RESUME_OVERLAY_SELECTOR below
    disableAutoplay: true,
    calmMode: true,
    keywords: [], // entries are either a plain string (blocks forever) or { word, expiresAt } when "auto-delete after 7 days" was checked in the popup at add time — see isExpiredEntry/purgeExpiredAutoBlocks below
    matchWholeWord: false, // false = substring match, true = whole-word only
    blockedChannels: [], // [{ id, name }] — id is the stable @handle/UCxxxx/legacy-slug when resolvable
    autoBlockAfterWatch: false, // once AUTO_BLOCK_WATCH_FRACTION of a video has been watched, block its channel AND its name everywhere else (see blockedNames)
    blockedNames: [], // [{ name, expiresAt }] — auto-added only; matches any video's full card text (any channel), same technique Keywords uses, so a person isn't just blocked on their own channel but wherever else their name is mentioned too
  };

  function defaultStats() {
    return { blockedCount: 0 };
  }

  let settings = { ...DEFAULT_SETTINGS };
  let stats = defaultStats();

  // content.css has a static belt-and-braces rule (covers Shorts containers
  // present in the initial HTML before this script's first pass) scoped to
  // this class, so it can be switched off in step with the enabled setting
  // instead of always applying regardless of the toggle. Default to "on"
  // synchronously, before settings have even loaded from storage — this
  // runs at document_start, so guessing enabled=true (the default) here is
  // what prevents a flash of Shorts while the async storage read resolves;
  // syncActiveClass() below corrects it once the real stored value is in.
  document.documentElement.classList.add("focustube-active");
  // Same reasoning, for the Autoplay toggle's CSS rule — default it hidden
  // before settings load; syncAutoplayHideClass() corrects it afterward.
  document.documentElement.classList.add("focustube-hide-autoplay-toggle");
  // Same reasoning again, for Calm Mode's recoloring/badge-hiding rules.
  document.documentElement.classList.add("focustube-calm-mode");

  // Single source of truth for "should blocking actually be happening right
  // now" — every call site (hiding passes, the player redirect, the CSS
  // class) reads this instead of settings.enabled directly.
  function effectivelyEnabled() {
    return !!settings.enabled;
  }

  function syncActiveClass() {
    document.documentElement.classList.toggle("focustube-active", effectivelyEnabled());
  }

  // The in-player Autoplay toggle (.ytp-autonav-toggle-button-container)
  // is owned by the raw video-player chrome, which re-renders its own
  // inline styles on click/state-change — clobbering a one-time
  // el.style.setProperty("display", "none") almost immediately, and our
  // MutationObserver (childList/subtree only) never notices since that's
  // an attribute change, not a node being added/removed, so it never gets
  // re-hidden. A persistent CSS rule (content.css) isn't subject to that
  // churn, so visibility is enforced there instead; this class is just the
  // on/off switch content.css's rule is scoped behind.
  function syncAutoplayHideClass() {
    document.documentElement.classList.toggle(
      "focustube-hide-autoplay-toggle",
      effectivelyEnabled() && !!settings.disableAutoplay
    );
  }

  // Calm Mode's recoloring and notification-badge rules are pure CSS
  // (content.css) scoped behind this class, for the same reason as
  // Autoplay above — nothing here needs a one-time inline style write.
  function syncCalmModeClass() {
    document.documentElement.classList.toggle(
      "focustube-calm-mode",
      effectivelyEnabled() && !!settings.calmMode
    );
  }

  // ---- Surfaces --------------------------------------------------------

  function getSurface() {
    const path = window.location.pathname;
    if (path.startsWith("/feed/history")) return "history";
    if (path.startsWith("/feed/subscriptions")) return "subscriptions";
    if (path.startsWith("/results")) return "search";
    if (path.startsWith("/shorts/")) return "shorts";
    if (path.startsWith("/watch")) return "watch";
    if (path === "/" || path.startsWith("/feed")) return "home";
    if (path.startsWith("/@") || path.startsWith("/channel/") || path.startsWith("/c/")) return "channel";
    return "other";
  }

  // ---- Selectors ---------------------------------------------------------

  const GENERIC_SHORTS_LINK = "a[href^='/shorts/']";

  const CONTAINER_TAG_GUESSES =
    "ytd-reel-shelf-renderer, ytd-shelf-renderer, ytd-rich-shelf-renderer, " +
    "ytd-rich-section-renderer, ytd-item-section-renderer, grid-shelf-view-model, " +
    "yt-shelf-view-model, ytd-rich-item-renderer, ytd-video-renderer, " +
    "ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-reel-item-renderer, " +
    "yt-lockup-view-model, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2";

  // Item-level only (no shelves/sections) — this is what keyword scanning
  // enumerates directly as "one video card" each. Deliberately narrower
  // than CONTAINER_TAG_GUESSES above, which mixes in shelf/section wrapper
  // tags used for a different purpose (climbing UP from some matched
  // sub-element to find the right ancestor to hide). Enumerating those
  // wholesale here would treat an entire shelf of many videos as a single
  // blob of text, which is wrong for per-video keyword matching.
  const VIDEO_ITEM_SELECTORS =
    "ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, " +
    "ytd-grid-video-renderer, ytd-reel-item-renderer, yt-lockup-view-model, " +
    "ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2";

  const CHIP_SELECTOR =
    "yt-chip-cloud-chip-renderer, tp-yt-paper-tab, ytd-search-filter-renderer, " +
    "yt-chip-cloud-chip-view-model, yt-tab-shape, [role='tab'], a[role='tab'], " +
    "tp-yt-paper-tabs a, yt-tab-group-shape a";

  // Matched by link, not label: the label is translated in some UI
  // languages (Japanese "ショート", Ukrainian "YouTube Shorts").
  const NAV_SELECTORS = [
    "ytd-guide-entry-renderer:has(a[href='/shorts/'])",
    "ytd-mini-guide-entry-renderer:has(a[href='/shorts/'])",
    "ytd-guide-entry-renderer:has(a[title='Shorts'])",
    "ytd-mini-guide-entry-renderer:has(a[title='Shorts'])",
  ];

  // YouTube's own word for Shorts, used to match the filter chip and shelf
  // headings, which carry no structural marker. Most UI languages keep the
  // English "Shorts"; the rest are listed here, and shortsLabels() also
  // reads the live label off the sidebar's Shorts entry (found by its
  // href), so a translation missing from this list is still caught
  // whenever the sidebar has rendered.
  const SHORTS_LABELS = ["Shorts", "ショート", "YouTube Shorts"];

  // Shelf wrappers that YouTube fills with Shorts only. Hiding each Short
  // individually would leave the shelf's heading behind on an empty row,
  // and topic-titled Shorts shelves ("Simple Dinner Recipes") never match
  // a "Shorts" heading in the first place.
  const SHORTS_SHELF_SELECTOR = "grid-shelf-view-model, ytd-reel-shelf-renderer";
  const SHORTS_ITEM_SELECTOR = `${GENERIC_SHORTS_LINK}, ytm-shorts-lockup-view-model`;
  const NON_SHORTS_VIDEO_LINK = "a[href^='/watch']";

  // Mixes are YouTube's auto-generated "personalized" radio playlists
  // ("Mixes for you", "Your Mix", "Mix" cards inside ordinary shelves).
  // Their shelf headings vary too much to exact-match like "Shorts" does,
  // so MIX_HEADING_PATTERN does a substring/word check instead. The link
  // fallback below is the more reliable signal though — every Mix links to
  // a playlist whose id is prefixed "RD" (YouTube's own convention for
  // radio/mix playlists), so it catches Mix cards regardless of whatever
  // heading text a given layout uses, the same way GENERIC_SHORTS_LINK
  // catches Shorts cards regardless of shelf structure.
  const MIX_HEADING_PATTERN = /\bmix(es)?\b/i;
  const MIX_LINK_SELECTOR = "a[href*='list=RD']";

  // The live Autoplay toggle lives INSIDE the HTML5 video player's own
  // control bar (the .ytp-* prefixed chrome rendered by the player itself,
  // e.g. alongside .ytp-settings-button/.ytp-fullscreen-button) — not
  // among the surrounding ytd-* Polymer page elements. The ytd-*/aria-label
  // guesses are kept as a fallback for whatever layout doesn't use the
  // .ytp-autonav-toggle-button-container structure. Same "expect
  // occasional maintenance" caveat as the Shorts selectors (see README).
  const AUTOPLAY_TOGGLE_SELECTOR =
    ".ytp-autonav-toggle-button-container, ytd-autoplay-mode-toggle, " +
    "ytd-autonav-toggle-button-renderer, [aria-label='Autoplay'], [aria-label*='utoplay' i]";

  // ---- Shadow-DOM aware helpers -----------------------------------------

  function deepQueryAll(selector, root) {
    root = root || document;
    const results = [];
    try {
      root.querySelectorAll(selector).forEach((el) => results.push(el));
    } catch (e) {
      // selector unsupported on this engine — skip
    }
    const all = root.querySelectorAll("*");
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el.shadowRoot) {
        results.push(...deepQueryAll(selector, el.shadowRoot));
      }
    }
    return results;
  }

  function closestAcrossShadow(el, selector) {
    let node = el;
    let hops = 0;
    while (node && hops < 12) {
      if (node.closest) {
        const match = node.closest(selector);
        if (match) return match;
      }
      const root = node.getRootNode ? node.getRootNode() : null;
      if (root && root instanceof ShadowRoot) {
        node = root.host;
      } else {
        break;
      }
      hops++;
    }
    return null;
  }

  function climbToCard(el, maxHops) {
    let node = el;
    let hops = 0;
    let best = el;
    while (node && hops < maxHops) {
      const parent = node.parentElement
        ? node.parentElement
        : node.getRootNode && node.getRootNode() instanceof ShadowRoot
        ? node.getRootNode().host
        : null;
      if (!parent) break;
      node = parent;
      hops++;
      if (node.tagName && /^(YTD-APP|YTD-PAGE-MANAGER|BODY|HTML)$/i.test(node.tagName)) {
        break;
      }
      best = node;
    }
    return best;
  }

  function alreadyHandled(el) {
    return !!(el && el.closest && el.closest("[data-focustube-hidden]"));
  }

  // Concatenates textContent from `root` AND every shadow root nested
  // inside it — a plain .textContent stops at a shadow boundary, so a
  // card's channel name or description (often rendered in a separate
  // shadow-DOM component from the title) would otherwise be invisible
  // to keyword matching.
  function getDeepText(root) {
    let text = root.textContent || "";
    const all = root.querySelectorAll("*");
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el.shadowRoot) {
        text += " " + getDeepText(el.shadowRoot);
      }
    }
    return text;
  }

  // Scripts written without spaces between words (Thai, Lao, Myanmar, Khmer,
  // Japanese kana, CJK ideographs) have no word boundaries to match
  // against, so whole-word mode falls back to substring for those keywords.
  const UNSPACED_SCRIPT_RE = /[฀-໿က-႟ក-៿぀-ヿ㐀-鿿]/;

  function matchesKeyword(haystackLower, keywordLower, wholeWord) {
    if (!wholeWord || UNSPACED_SCRIPT_RE.test(keywordLower)) return haystackLower.includes(keywordLower);
    const escaped = keywordLower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    try {
      // Unicode-aware boundaries: plain \b is ASCII-only, so it never matched
      // around letters like "ș" (Romanian) or "ố" (Vietnamese).
      return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${escaped}(?![\\p{L}\\p{M}\\p{N}_])`, "iu").test(haystackLower);
    } catch (e) {
      return haystackLower.includes(keywordLower);
    }
  }

  // Safety net against blanking the actual video player. findAndHideContainer's
  // climbToCard fallback (below) can walk several parent levels up from a
  // matched Shorts/Mix link with no tag-based ceiling — on a /watch page, a
  // link that isn't wrapped in one of CONTAINER_TAG_GUESSES (e.g. a "Shorts
  // remixing this video" shelf or a Mix queue entry using a layout this
  // extension doesn't specifically recognize) can cause that climb to land on
  // a shared ancestor that also happens to wrap the player — hiding the
  // player along with it. Confirmed report: video plays with audio but
  // nothing renders on screen. Checked centrally in hideEl() so it protects
  // every hide path, not just the one that's misbehaved so far.
  function containsMainPlayer(el) {
    if (!el || !el.querySelector) return false;
    try {
      return !!el.querySelector("#movie_player, .html5-video-player, #player-container-outer");
    } catch (e) {
      return false;
    }
  }

  // Magic disappear: rather than yanking display:none the instant
  // something matches, hideEl() below plays a brief shrink/lift/fade (the
  // .focustube-poof class in content.css) while spawnSparkles() layers a
  // warm light flash, a burst of multicolor twinkling sparkle stars, and
  // a trail of drifting fairy-dust motes over the element's former spot
  // — then finishes the hide once the element's own fade is done (the
  // dust is allowed to linger a bit longer than that, on purpose — a
  // little shimmer after the thing is already gone is what sells "poof",
  // not just "faded out"). pendingPoofs tracks the in-flight timeout per
  // element so revealAll()/revealByReason() can cancel it and snap the
  // element straight back to visible if a reveal happens mid-animation
  // (e.g. the user flips the master toggle off while a poof is playing).
  const POOF_DURATION_MS = 420;
  const SPARKLE_LIFETIME_MS = 900; // covers the flash (500ms), stars (620ms), and dust (750ms), all with random start delay
  const pendingPoofs = new WeakMap();
  // Real glitter is never one flat color — mixing the brand red in with
  // warm gold/white is what makes the burst read as sparkle rather than
  // "red dots flew off the div."
  const SPARKLE_COLORS = ["#ff4d6d", "#ffd76a", "#fff6e0"];

  function spawnSparkles(rect) {
    const host = document.createElement("div");
    host.className = "focustube-poof-sparkles";
    host.style.left = `${rect.left}px`;
    host.style.top = `${rect.top}px`;
    host.style.width = `${rect.width}px`;
    host.style.height = `${rect.height}px`;

    const flash = document.createElement("div");
    flash.className = "focustube-poof-flash";
    host.appendChild(flash);

    const spread = Math.max(rect.width, rect.height);

    // Scale particle counts with element size so a small chip gets a
    // light dusting and a whole shelf gets a fuller burst, capped either
    // way so this never turns into hundreds of nodes for a huge shelf.
    const starCount = Math.min(18, Math.max(8, Math.round((rect.width + rect.height) / 28)));
    for (let i = 0; i < starCount; i++) {
      const s = document.createElement("span");
      s.className = "focustube-sparkle";
      const angle = (Math.PI * 2 * i) / starCount + Math.random() * 0.8;
      const dist = spread * (0.25 + Math.random() * 0.55);
      const size = 5 + Math.random() * 9;
      const color = SPARKLE_COLORS[Math.floor(Math.random() * SPARKLE_COLORS.length)];
      s.style.left = `${5 + Math.random() * 90}%`;
      s.style.top = `${5 + Math.random() * 90}%`;
      s.style.width = `${size}px`;
      s.style.height = `${size}px`;
      s.style.marginLeft = `${-size / 2}px`;
      s.style.marginTop = `${-size / 2}px`;
      s.style.background = color;
      s.style.boxShadow = `0 0 ${4 + size / 2}px 1px ${color}`;
      s.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
      s.style.setProperty("--dy", `${Math.sin(angle) * dist}px`);
      s.style.animationDelay = `${Math.random() * 140}ms`;
      host.appendChild(s);
    }

    const dustCount = Math.min(14, Math.max(6, Math.round((rect.width + rect.height) / 40)));
    for (let i = 0; i < dustCount; i++) {
      const d = document.createElement("span");
      d.className = "focustube-dust";
      const angle = Math.random() * Math.PI * 2;
      const dist = spread * (0.15 + Math.random() * 0.45);
      const size = 3 + Math.random() * 4;
      d.style.left = `${Math.random() * 100}%`;
      d.style.top = `${Math.random() * 100}%`;
      d.style.width = `${size}px`;
      d.style.height = `${size}px`;
      d.style.marginLeft = `${-size / 2}px`;
      d.style.marginTop = `${-size / 2}px`;
      d.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
      d.style.setProperty("--dy", `${Math.sin(angle) * dist}px`);
      d.style.animationDelay = `${Math.random() * 180}ms`;
      host.appendChild(d);
    }

    document.body.appendChild(host);
    setTimeout(() => host.remove(), SPARKLE_LIFETIME_MS);
  }

  // `reason` (optional) is stored as the attribute's value instead of a
  // plain "true" flag, so a specific category can later reveal just its
  // own hides via revealByReason() below without disturbing anything
  // hidden for a different reason. alreadyHandled()/revealAll() only ever
  // check for the attribute's presence, not its value, so this is a
  // backward-compatible addition — every existing hideEl(el) call site
  // (no reason passed) keeps behaving exactly as before.
  function hideEl(el, reason) {
    if (!el || !el.style) return false;
    if (el.getAttribute && el.getAttribute("data-focustube-hidden")) return false;
    if (containsMainPlayer(el)) return false;
    if (el.setAttribute) el.setAttribute("data-focustube-hidden", reason || "true");

    let rect = null;
    try {
      rect = el.getBoundingClientRect();
    } catch (e) {
      // ignore — falls through to the plain instant hide below
    }
    if (rect && rect.width > 0 && rect.height > 0) {
      spawnSparkles(rect);
      el.classList.add("focustube-poof");
      const timeoutId = setTimeout(() => {
        pendingPoofs.delete(el);
        el.classList.remove("focustube-poof");
        el.style.setProperty("display", "none", "important");
      }, POOF_DURATION_MS);
      pendingPoofs.set(el, timeoutId);
    } else {
      // Not laid out (e.g. already display:none upstream) — nothing to
      // animate away, so skip straight to the actual hide.
      el.style.setProperty("display", "none", "important");
    }
    return true;
  }

  // Cancels an in-flight poof (if any) and strips the animation class,
  // so a reveal that lands mid-animation snaps the element straight back
  // to normal instead of leaving it stuck mid-fade or racing the timeout
  // that would otherwise still hide it a moment later.
  function cancelPoof(el) {
    const timeoutId = pendingPoofs.get(el);
    if (timeoutId) {
      clearTimeout(timeoutId);
      pendingPoofs.delete(el);
    }
    if (el.classList) el.classList.remove("focustube-poof");
  }

  function findAndHideContainer(el) {
    if (alreadyHandled(el)) return false;
    let container = closestAcrossShadow(el, CONTAINER_TAG_GUESSES);
    if (!container) container = climbToCard(el, 8);
    return hideEl(container || el);
  }

  // Undoes every hide on the page — used when the master toggle is switched
  // off, so flipping it actually restores Shorts/keyword-matched videos
  // instead of just pausing future hides.
  function revealAll() {
    for (const el of deepQueryAll("[data-focustube-hidden]")) {
      cancelPoof(el);
      el.style.removeProperty("display");
      el.removeAttribute("data-focustube-hidden");
    }
  }

  // Undoes only the hides tagged with a specific reason (see hideEl above)
  // — used when a specific block list shrinks, so removing one entry
  // reveals what it hid without touching anything hidden for an unrelated
  // reason (Shorts, a different keyword, a different blocked channel).
  // Whatever it reveals that's still legitimately blocked for that same
  // reason gets re-hidden within the same tick by the pass that runs right
  // after — this only ever un-hides things that are actually no longer
  // supposed to be hidden.
  function revealByReason(reason) {
    for (const el of deepQueryAll(`[data-focustube-hidden="${reason}"]`)) {
      cancelPoof(el);
      el.style.removeProperty("display");
      el.removeAttribute("data-focustube-hidden");
    }
  }

  // ---- Category passes ---------------------------------------------------

  // `headings`/`texts` take one string or several (e.g. shortsLabels()).
  function hideShelvesByHeading(headings) {
    let count = 0;
    const wanted = new Set([].concat(headings));
    const headingSelectors = "#title, [id='title'], span.title, yt-formatted-string#title, h2";
    for (const el of deepQueryAll(headingSelectors)) {
      const txt = el.textContent && el.textContent.trim();
      if (!wanted.has(txt)) continue;
      if (findAndHideContainer(el)) count++;
    }
    return count;
  }

  function hideChipsAndTabsByText(texts) {
    let count = 0;
    const wanted = new Set([].concat(texts).map((t) => t.trim().toLowerCase()));
    deepQueryAll(CHIP_SELECTOR).forEach((el) => {
      const txt = el.textContent && el.textContent.trim().toLowerCase();
      if (wanted.has(txt) && hideEl(el)) count++;
    });
    return count;
  }

  function shortsLabels() {
    const labels = new Set(SHORTS_LABELS);
    for (const a of deepQueryAll("a[href='/shorts/'][title]")) {
      const title = a.getAttribute("title").trim();
      if (title) labels.add(title);
    }
    return [...labels];
  }

  // A shelf counts as a Shorts shelf only if it holds Shorts and no regular
  // videos, so a mixed shelf keeps its regular videos (its Shorts still go
  // through hideLooseShorts).
  function hideShortsShelves() {
    let count = 0;
    for (const shelf of deepQueryAll(SHORTS_SHELF_SELECTOR)) {
      if (alreadyHandled(shelf)) continue;
      if (!shelf.querySelector(SHORTS_ITEM_SELECTOR) || shelf.querySelector(NON_SHORTS_VIDEO_LINK)) continue;
      if (hideEl(shelf)) count++;
    }
    return count;
  }

  function hideNavEntries() {
    let count = 0;
    NAV_SELECTORS.forEach((selector) => {
      deepQueryAll(selector).forEach((el) => {
        if (hideEl(el)) count++;
      });
    });
    return count;
  }

  function hideLooseShorts() {
    let count = 0;
    for (const link of deepQueryAll(GENERIC_SHORTS_LINK)) {
      if (findAndHideContainer(link)) count++;
    }
    return count;
  }

  // Hides Mixes shelves/cards — see MIX_HEADING_PATTERN/MIX_LINK_SELECTOR
  // above for why this needs two passes (heading text is unreliable,
  // link pattern is the sturdier signal).
  function hideMixes() {
    let count = 0;
    const headingSelectors = "#title, [id='title'], span.title, yt-formatted-string#title, h2";
    for (const el of deepQueryAll(headingSelectors)) {
      const txt = el.textContent && el.textContent.trim();
      if (!txt || !MIX_HEADING_PATTERN.test(txt)) continue;
      if (findAndHideContainer(el)) count++;
    }
    for (const link of deepQueryAll(MIX_LINK_SELECTOR)) {
      if (findAndHideContainer(link)) count++;
    }
    return count;
  }

  // Any video card carrying this overlay is one you've started but not
  // finished — YouTube renders it as a distinct custom element (a resume
  // progress bar baked into the thumbnail) rather than plain text, so it's
  // matched structurally the same way GENERIC_SHORTS_LINK/MIX_LINK_SELECTOR
  // are above, not by scanning card text. Deliberately skipped on the
  // History surface (see the blockContinueWatching call site in
  // runAllPasses) — hiding every partially-watched video there would
  // defeat the page's own purpose.
  // YouTube's current bundle no longer defines the ytd-* tag; lockup cards
  // draw the bar as yt-thumbnail-overlay-progress-bar-view-model, and the
  // ytw-* renderer is the other name the bundle ships. The old tag stays
  // for builds that still render it.
  const RESUME_OVERLAY_SELECTOR =
    "ytd-thumbnail-overlay-resume-playback-renderer, ytw-thumbnail-overlay-resume-playback-renderer, " +
    "yt-thumbnail-overlay-progress-bar-view-model";

  function hideContinueWatchingCards() {
    let count = 0;
    for (const overlay of deepQueryAll(RESUME_OVERLAY_SELECTOR)) {
      if (findAndHideContainer(overlay)) count++;
    }
    return count;
  }

  // The player's own end-of-video suggestions — the multi-thumbnail "video
  // wall" grid shown once a video finishes, plus the single-video teaser
  // card that pops up in a corner during the last ~15s of playback. These
  // live inside the raw .ytp-* player chrome (not the surrounding ytd-*
  // Polymer page), so none of the feed-card passes above (keyword filter,
  // channel block, etc.) ever see them — confirmed report: a video/channel
  // blocked everywhere else in the app still showed up here. Rather than
  // trying to text-match each tile (fragile against the player's own
  // layout churn — see THUMBNAIL_IMG_SELECTOR's comment on the same
  // problem), this just removes the whole panel outright, every time.
  //
  // Three selectors because YouTube renders more than one endscreen layout
  // into the page at once and switches between them via CSS/JS state — see
  // the matching comment in content.css (added for Calm Mode's blur on
  // these same elements) for how that was confirmed:
  //   - .html5-endscreen — the classic videowall's outer container
  //     (.ytp-endscreen-content > .ytp-videowall-still tiles)
  //   - .ytp-modern-videowall-still — the newer full-viewport grid's tiles
  //     (no shared outer container confirmed, so matched at the tile level)
  //   - .ytp-ce-element — the corner teaser card during playback
  //   - .ytp-fullscreen-grid — the modern grid's outer container (holds the
  //     .ytp-modern-videowall-still tiles plus its own hover overlay and
  //     expand button, which tile-level hiding left behind)
  // alreadyHandled() means hiding .html5-endscreen first makes the
  // redundant .ytp-videowall-still matches inside it a no-op, not a bug.
  const ENDSCREEN_SELECTOR =
    ".html5-endscreen, .ytp-fullscreen-grid, .ytp-modern-videowall-still, .ytp-ce-element";

  function hideEndscreenSuggestions() {
    let count = 0;
    for (const el of deepQueryAll(ENDSCREEN_SELECTOR)) {
      if (alreadyHandled(el)) continue;
      if (hideEl(el, "endscreen")) count++;
    }
    return count;
  }

  function findToggleSwitch(container) {
    if (
      container.hasAttribute &&
      (container.hasAttribute("aria-pressed") || container.hasAttribute("aria-checked"))
    ) {
      return container;
    }
    const nested = deepQueryAll(
      ".ytp-autonav-toggle-button, tp-yt-paper-toggle-button, [role='switch'], [aria-pressed], [aria-checked]",
      container
    );
    return nested[0] || null;
  }

  function isSwitchOn(toggle) {
    const pressed = toggle.getAttribute("aria-pressed");
    if (pressed != null) return pressed === "true";
    const checked = toggle.getAttribute("aria-checked");
    if (checked != null) return checked === "true";
    return toggle.hasAttribute("checked");
  }

  function disableAndHideAutoplay() {
    let count = 0;
    for (const container of deepQueryAll(AUTOPLAY_TOGGLE_SELECTOR)) {
      if (alreadyHandled(container)) continue;
      // The up-next countdown's "Cancel autoplay" button also matches the
      // aria-label fallback; hiding it would remove the way out of a
      // countdown if autoplay ever does fire.
      if (container.closest && container.closest(".ytp-autonav-endscreen-countdown-overlay")) continue;
      const toggle = findToggleSwitch(container);
      if (toggle && isSwitchOn(toggle)) {
        toggle.click();
      }
      // Every player control-bar icon (CC, settings, fullscreen, ...) is
      // wrapped in YouTube's own .ytp-button — the element that actually
      // owns the padding/hover hit-area and receives the click. Hiding
      // only the inner container we matched above (its state-holding
      // child) left that outer button rendered empty but still fully
      // clickable — confirmed: an invisible-but-functional toggle. Climb
      // to the real button so we hide/mark the thing users actually see
      // and interact with, not just its contents.
      const target = closestAcrossShadow(container, "button, .ytp-button") || container;
      if (target.classList) target.classList.add("focustube-autoplay-target");
      if (hideEl(target)) count++;
    }
    return count;
  }

  // Part of Calm Mode: the muted mini-video that starts playing when you
  // hover a thumbnail on Home/search is designed to pull you into a video
  // before you've even clicked — content.css hides ytd-video-preview
  // visually, but display:none doesn't pause a <video> element on its
  // own, so this stops it from actually playing (and burning bandwidth)
  // as a belt-and-braces on top of the CSS hide.
  function pauseHoverPreviews() {
    for (const video of deepQueryAll("ytd-video-preview video")) {
      if (!video.paused) {
        try {
          video.pause();
        } catch (e) {
          // no-op — next pass tries again
        }
      }
    }
  }

  // Part of Calm Mode: softly blurs AND geometrically warps thumbnail
  // images so they're still identifiable at a glance but lose the
  // clickbait punch that hooks idle scrolling — the skew/scale on top of
  // the blur makes faces and expressions read as "off" rather than just
  // "soft," which is harder for a scrolling eye to gloss past as "basically
  // fine." content.css carries a matching filter/transform/:hover rule as a
  // belt-and-braces (paints instantly, no waiting on JS), but a plain
  // stylesheet selector can only reach the light DOM — YouTube's newer
  // "view model" card components (yt-lockup-view-model and friends, the
  // same shadow-DOM architecture called out at the top of this file) render
  // their thumbnail <img> inside a shadow root, which a page-level
  // stylesheet cannot pierce by design, no matter how the selector is
  // written. This is why it silently didn't apply on cards using that
  // newer layout. deepQueryAll CAN reach in there (same mechanism the
  // hiding passes already rely on), so this JS pass is the actual
  // enforcement for those cards; content.css's rule now only matters as a
  // flash-of-undistorted-thumbnail guard for the light-DOM case.
  //
  // The scale(1.08) accompanying the skew is deliberate, not decorative —
  // skewing alone pulls one edge of the image inward and can reveal the
  // container's background/rounded-corner clipping through a sliver of
  // now-empty space at the opposite edge; scaling the image up first
  // guarantees it still fully covers its box after the skew, the same way
  // YouTube's own native hover-zoom relies on the thumbnail's `overflow:
  // hidden` box (not the image itself) as the visible boundary.
  //
  // Matched by the thumbnail CDN's own URL pattern (i.ytimg.com/vi/...)
  // rather than any wrapper tag/class name — that survives YouTube's
  // markup churn far better than a class guess (same reasoning as
  // GENERIC_SHORTS_LINK/MIX_LINK_SELECTOR above), and it naturally leaves
  // channel avatars alone, since those are served from a different host
  // (yt3.ggpht.com / yt3.googleusercontent.com), not i.ytimg.com.
  const THUMBNAIL_IMG_SELECTOR = "img[src*='ytimg.com/vi/'], img[srcset*='ytimg.com/vi/']";
  const THUMBNAIL_DISTORT_FILTER = "saturate(0.3) contrast(0.85) brightness(0.96) hue-rotate(-12deg) blur(4.5px)";
  const THUMBNAIL_NORMAL_FILTER = "saturate(0.3) contrast(0.85) brightness(0.96) hue-rotate(-12deg)";
  const THUMBNAIL_DISTORT_TRANSFORM = "scale(1.16) skewX(-8deg) skewY(3deg)";
  const THUMBNAIL_NORMAL_TRANSFORM = "none";
  const THUMBNAIL_TRANSITION = "filter 0.15s ease-out, transform 0.15s ease-out";

  // A different flavor of magic than the block "poof" burst above — a
  // soft warm glow pulses once around the thumbnail's edge (the
  // .focustube-thumb-glow rule in content.css) each time it crosses the
  // blur/clear boundary, like the card is briefly outlined by a spell,
  // then fades — no particles, no band, just a box-shadow bloom, since a
  // diagonal shimmer sweep tried before this one read as too showy for
  // something that fires on every hover across a whole grid of
  // thumbnails (the block "poof" burst stays more dramatic — it only
  // ever fires once per blocked video, not constantly).
  const THUMBNAIL_GLOW_MS = 620; // matches the 0.6s pulse keyframe in content.css, plus a small buffer

  function spawnThumbnailGlow(el) {
    // Sized off the thumbnail img's PARENT element, not the <img> itself
    // — the img carries THUMBNAIL_DISTORT_TRANSFORM (scale(1.16) + skew),
    // so its own getBoundingClientRect() is bigger than, and skewed past,
    // the actual visible thumbnail (confirmed this exact mismatch caused
    // the earlier shimmer attempt to bleed into neighboring cards). The
    // immediate parent is reliably the aspect-ratio-locked, untransformed
    // box on every thumbnail layout checked — including YouTube's newer
    // yt-thumbnail-view-model cards, where none of the "known" wrapper
    // tags (ytd-thumbnail, yt-image, etc.) even appear in the ancestor
    // chain — without needing to track YouTube's current tag/class names.
    const container = (el && el.parentElement) || el;
    let rect = null;
    try {
      rect = container.getBoundingClientRect();
    } catch (e) {
      return;
    }
    if (!rect || rect.width <= 0 || rect.height <= 0) return;

    const host = document.createElement("div");
    host.className = "focustube-thumb-glow";
    host.style.left = `${rect.left}px`;
    host.style.top = `${rect.top}px`;
    host.style.width = `${rect.width}px`;
    host.style.height = `${rect.height}px`;

    document.body.appendChild(host);
    setTimeout(() => host.remove(), THUMBNAIL_GLOW_MS);
  }

  function applyThumbnailBlur() {
    const active = effectivelyEnabled() && !!settings.calmMode;
    for (const img of deepQueryAll(THUMBNAIL_IMG_SELECTOR)) {
      if (!active) {
        if (img.dataset && img.dataset.focustubeBlurred) {
          img.style.removeProperty("filter");
          img.style.removeProperty("transform");
          img.style.removeProperty("transition");
          delete img.dataset.focustubeBlurred;
        }
        continue;
      }
      if (img.dataset && img.dataset.focustubeBlurred) continue; // already wired up
      img.style.setProperty("filter", THUMBNAIL_DISTORT_FILTER, "important");
      img.style.setProperty("transform", THUMBNAIL_DISTORT_TRANSFORM, "important");
      img.style.setProperty("transition", THUMBNAIL_TRANSITION, "important");
      // Hover is tracked on the thumbnail's link, not the <img>: YouTube
      // layers badges and hover overlays over the image inside that link,
      // and each one fired mouseleave on the <img> and re-blurred it while
      // the cursor was still over the thumbnail. The dataset guard keeps
      // these listeners inert after Calm Mode is switched off (they can't
      // be removed, and a later re-enable binds a fresh pair).
      if (!img.dataset.focustubeHoverBound) {
        const hoverTarget = closestAcrossShadow(img, "a[href]") || img.parentElement || img;
        hoverTarget.addEventListener("mouseenter", () => {
          if (!img.dataset.focustubeBlurred) return;
          img.style.setProperty("filter", THUMBNAIL_NORMAL_FILTER, "important");
          img.style.setProperty("transform", THUMBNAIL_NORMAL_TRANSFORM, "important");
          spawnThumbnailGlow(img);
        });
        hoverTarget.addEventListener("mouseleave", () => {
          if (!img.dataset.focustubeBlurred) return;
          img.style.setProperty("filter", THUMBNAIL_DISTORT_FILTER, "important");
          img.style.setProperty("transform", THUMBNAIL_DISTORT_TRANSFORM, "important");
          spawnThumbnailGlow(img);
        });
        img.dataset.focustubeHoverBound = "1";
      }
      if (img.dataset) img.dataset.focustubeBlurred = "1";
    }
  }

  // Enumerates VIDEO_ITEM_SELECTORS directly rather than anchoring on a
  // "#video-title" sub-element first — that anchor approach silently
  // found zero cards on layouts where the title element uses a different
  // id (confirmed on the Home feed's newer card components), which meant
  // keyword filtering did nothing at all on those pages despite matching
  // fine elsewhere. Enumerating the card containers themselves has no
  // such dependency. Shared by keyword and channel-block scanning below —
  // both need "one entry per visual video card," not per matched tag.
  function getOuterVideoItemContainers() {
    const candidates = deepQueryAll(VIDEO_ITEM_SELECTORS);
    const candidateSet = new Set(candidates);

    // Keep only the OUTERMOST match per card — some of these tags nest
    // inside each other (e.g. ytd-rich-item-renderer wrapping a
    // ytd-video-renderer), and without this we'd treat one visual card
    // as two separate entries.
    return candidates.filter((el) => {
      let parent = el.parentElement;
      while (parent) {
        if (candidateSet.has(parent)) return false;
        parent = parent.parentElement;
      }
      return true;
    });
  }

  // Scans every video card found on the page once, and reports whether
  // each one matches the active keyword list.
  function scanCardsAgainstKeywords(lowerKeywords, wholeWord) {
    const results = [];
    for (const container of getOuterVideoItemContainers()) {
      if (alreadyHandled(container)) continue;
      const cardText = getDeepText(container).toLowerCase().trim();
      if (!cardText) continue;
      const matched = lowerKeywords.some((kw) => matchesKeyword(cardText, kw, wholeWord));
      results.push({ container, matched });
    }
    return results;
  }

  // Hides any video (Shorts or not) whose title, channel name, or visible
  // description snippet matches a keyword you've added.
  function applyKeywordFilter() {
    if (!settings.keywords || settings.keywords.length === 0) return 0;
    // Entries are either a plain string or { word, expiresAt } (see
    // DEFAULT_SETTINGS.keywords) — pull the matchable text out of either.
    const lowerKeywords = settings.keywords
      .map((k) => (typeof k === "string" ? k : k.word || "").toLowerCase())
      .filter(Boolean);
    if (lowerKeywords.length === 0) return 0;
    const wholeWord = !!settings.matchWholeWord;

    const scanned = scanCardsAgainstKeywords(lowerKeywords, wholeWord);
    let count = 0;
    for (const { container, matched } of scanned) {
      if (matched && hideEl(container, "keyword")) count++;
    }
    return count;
  }

  // ---- Blocked channels ---------------------------------------------------
  //
  // A hard, deterministic block by channel identity — unlike YouTube's own
  // "Don't recommend this channel," which is only a soft signal to the
  // recommendation algorithm (doesn't touch Search at all, and can fade or
  // get overridden by other signals). This hides every video from a listed
  // channel, on every surface a video card can appear on, the same
  // VIDEO_ITEM_SELECTORS scan Keywords uses.
  //
  // Matches on the channel's id (the stable part of its URL — "@handle",
  // a "UCxxxx" channel id, or a legacy /c//user/ slug) when a card's
  // channel link is found, since display names alone aren't unique (two
  // different channels can share a name). Falls back to a substring match
  // of the channel name against the card's full text — deliberately the
  // same technique (and the same `getDeepText`) Keywords already uses,
  // not an isolated "channel name" sub-element: an earlier version of this
  // feature tried to isolate that element with a narrow selector, and it
  // silently matched nothing on card layouts where that selector didn't
  // line up — the exact failure mode the Keywords section comment above
  // already warns about, now confirmed to bite here too. Scanning the
  // whole card's text is more robust for the same reason it is there.

  const CHANNEL_LINK_SELECTOR =
    "ytd-channel-name a[href], #channel-name a[href], #text.ytd-channel-name a[href], " +
    "yt-formatted-string#text a[href], ytd-video-owner-renderer a[href], " +
    "#byline a[href], ytd-video-meta-block a[href], yt-content-metadata-view-model a[href]";

  // Pulls the stable identifier out of a channel URL/path — the part that
  // survives a channel renaming itself, unlike its display name.
  function parseChannelIdFromHref(href) {
    if (!href) return null;
    let path = href;
    try {
      path = href.startsWith("http") ? new URL(href).pathname : href;
    } catch (e) {
      return null;
    }
    const handleMatch = path.match(/\/(@[\w.-]+)/);
    if (handleMatch) return handleMatch[1].toLowerCase();
    const idMatch = path.match(/\/channel\/(UC[\w-]{10,})/i);
    if (idMatch) return idMatch[1];
    const legacyMatch = path.match(/\/(?:c|user)\/([\w-]+)/i);
    if (legacyMatch) return legacyMatch[1].toLowerCase();
    return null;
  }

  function findChannelIdInCard(container) {
    for (const link of deepQueryAll(CHANNEL_LINK_SELECTOR, container)) {
      const id = parseChannelIdFromHref(link.getAttribute("href"));
      if (id) return id;
    }
    return null;
  }

  // A person's name can show up on someone ELSE's card squished into a
  // handle or tag rather than typed out with its original spacing — e.g.
  // "Ravi Gupta" appearing as "@raviguptacomedy" in another channel's
  // video title. A plain lowercased substring check for "ravi gupta"
  // (with the space) silently misses that, since the source text has no
  // space there at all. Stripping everything but letters/digits from both
  // the stored name and the card text before comparing catches it —
  // "ravigupta" is still found inside "raviguptacomedy" — at the cost of
  // ignoring punctuation/spacing entirely, which is an acceptable
  // trade-off for a specific multi-word name (low odds of a coincidental
  // false positive) even though it wouldn't be for a single common word.
  function normalizeForNameMatch(str) {
    return (str || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  }

  // Hides every video card whose channel matches an entry in
  // settings.blockedChannels — see the section comment above for why this
  // is id-first (unique, stable, via the card's channel link) with a
  // whole-card text substring fallback (for entries added by typed name,
  // or whenever the link-based lookup above comes up empty).
  function applyChannelBlock() {
    if (!settings.blockedChannels || settings.blockedChannels.length === 0) return 0;

    const blockedIds = new Set();
    const blockedNames = [];
    settings.blockedChannels.forEach((entry) => {
      if (entry.id) blockedIds.add(entry.id.toLowerCase());
      if (entry.name) blockedNames.push(normalizeForNameMatch(entry.name));
    });

    let count = 0;
    for (const container of getOuterVideoItemContainers()) {
      if (alreadyHandled(container)) continue;
      const id = findChannelIdInCard(container);
      if (id && blockedIds.has(id.toLowerCase())) {
        if (hideEl(container, "channel")) count++;
        continue;
      }
      const cardText = normalizeForNameMatch(getDeepText(container));
      if (!cardText) continue;
      const matched = blockedNames.some((name) => name && cardText.includes(name));
      if (matched && hideEl(container, "channel")) count++;
    }
    return count;
  }

  // Hides any video card (any channel) whose full text mentions a name in
  // settings.blockedNames — auto-added when AUTO_BLOCK_WATCH_FRACTION is
  // crossed (see triggerAutoBlock above), so watching one video to
  // completion on a person's own channel also catches a different channel
  // re-uploading, interviewing, or reacting to that same person. Kept as
  // its own list/pass rather than folded into applyChannelBlock above —
  // that one's name fallback only fires as a per-entry fallback when its
  // own id lookup misses, whereas this is the primary, independently
  // expiring mechanism for "block this name everywhere," matching exactly
  // like Keywords (getDeepText + substring) since a person's name can
  // legitimately appear on a video whose channel is anything.
  function applyBlockedNames() {
    const activeNames = (settings.blockedNames || [])
      .filter((n) => !isExpiredEntry(n))
      .map((n) => normalizeForNameMatch(n.name))
      .filter(Boolean);
    if (activeNames.length === 0) return 0;

    let count = 0;
    for (const container of getOuterVideoItemContainers()) {
      if (alreadyHandled(container)) continue;
      const cardText = normalizeForNameMatch(getDeepText(container));
      if (!cardText) continue;
      if (activeNames.some((name) => cardText.includes(name))) {
        if (hideEl(container, "name")) count++;
      }
    }
    return count;
  }

  // ---- Orchestration -------------------------------------------------------

  function runAllPasses() {
    syncActiveClass();
    syncAutoplayHideClass();
    syncCalmModeClass();
    // Same reasoning as the sync*Class calls above — runs ahead of the
    // effectivelyEnabled() early-return below so toggling Calm Mode (or the
    // master switch) off actually un-blurs already-styled thumbnails
    // instead of just pausing future ones.
    applyThumbnailBlur();
    // Independent of the blocking master toggle below — watch-time
    // tracking is an analytics feature, not a hiding pass, and stays live
    // even while blocking itself is switched off.
    maintainWatchTracking();
    // Same reasoning — cleanup, not a hiding pass, stays live regardless
    // of the master toggle.
    purgeExpiredAutoBlocks();

    if (!effectivelyEnabled()) {
      revealAll();
      return 0;
    }

    const surface = getSurface();
    let hiddenCount = 0;

    if (settings.blockShortsLinks) {
      hideNavEntries();
      hideChipsAndTabsByText(shortsLabels());
    }

    if (settings.disableAutoplay) {
      disableAndHideAutoplay();
    }

    if (settings.calmMode) {
      pauseHoverPreviews();
    }

    if (settings.blockShelves && (surface === "home" || surface === "subscriptions")) {
      hiddenCount += hideShelvesByHeading(shortsLabels()) + hideShortsShelves();
    }

    if (settings.blockSearchShorts && surface === "search") {
      hiddenCount += hideShelvesByHeading(shortsLabels()) + hideShortsShelves();
    }

    if (settings.blockLooseShorts) {
      hiddenCount += hideLooseShorts();
    }

    if (settings.blockMixes) {
      hideChipsAndTabsByText("Mixes");
      hiddenCount += hideMixes();
    }

    if (settings.blockEndscreenSuggestions && surface === "watch") {
      hiddenCount += hideEndscreenSuggestions();
    }

    if (settings.blockExploreTopics && (surface === "home" || surface === "subscriptions")) {
      hiddenCount += hideShelvesByHeading("Explore more topics");
    }

    if (settings.blockContinueWatching && surface !== "history") {
      hiddenCount += hideContinueWatchingCards();
    }

    hiddenCount += applyKeywordFilter();
    hiddenCount += applyChannelBlock();
    hiddenCount += applyBlockedNames();

    return hiddenCount;
  }

  function redirectIfShortsPage() {
    if (!effectivelyEnabled() || !settings.blockShortsPlayer) return;
    const match = window.location.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]+)/);
    if (!match) return;
    if (settings.shortsPlayerAction === "home") {
      window.location.replace("https://www.youtube.com/");
    } else {
      window.location.replace(`https://www.youtube.com/watch?v=${match[1]}`);
    }
  }

  // ---- Watch time & category tracking (local only, never transmitted) ----
  //
  // Classifies whichever video is currently open using YouTube's own
  // official category metadata (the same field YouTube Studio shows
  // creators — "Education", "Autos & Vehicles", "Entertainment", etc.,
  // with a "Live" override for anything that originated as a live
  // broadcast), plus a few more fields pulled from the same source: the
  // creator's own tags (for the "last watched" card — finer-grained than
  // the one broad official category), video length (to show % watched),
  // and an upload-recency bucket derived from publishDate. All read from
  // the video's embedded ytInitialPlayerResponse data. Watch time itself
  // accumulates how many seconds of that video's actual footage played
  // (via <video> timeupdate deltas, not wall-clock time — so scrubbing
  // past a section doesn't count, pausing doesn't lose already-accumulated
  // time, and 2x playback correctly counts as consuming content twice as
  // fast). Totals persist in chrome.storage.local until the user resets
  // them from the popup's Watch Stats tab (no daily rollover, unlike the
  // block-count badge).
  //
  // ytInitialPlayerResponse lives in the page's own JS context (window),
  // which an isolated-world content script can't see — but it's also
  // embedded as plain JSON text inside an inline <script> tag, which IS
  // visible to a content script without executing any page JS. That covers
  // the common case (a fresh page load) at zero extra network cost. YouTube
  // is a single-page app though, so navigating from one video to the next
  // without a full reload leaves that inline script tag stale; the only
  // way to get the new video's official category then is to ask YouTube
  // for it — same-origin fetch() of that video's own watch page (no
  // third party involved, just the site already being browsed), scraping
  // the same ytInitialPlayerResponse field out of the response.

  const UNCATEGORIZED_CATEGORY = "Uncategorized";
  const WATCH_FLUSH_INTERVAL_MS = 8000;
  // Guards against a seek/scrub or a stall-then-jump being misread as
  // continuous playback — a real timeupdate tick lands well under this.
  const MAX_TIMEUPDATE_DELTA_SEC = 1.5;

  // Scans forward from `startIndex` (which must point at an opening `{`)
  // tracking brace depth and string state, so a `}` inside a quoted string
  // (e.g. a video description containing literal braces) doesn't end the
  // match early — a plain non-greedy regex can't do this reliably.
  function extractBalancedJson(text, startIndex) {
    let depth = 0;
    let inString = false;
    let stringChar = "";
    let escaped = false;
    for (let i = startIndex; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === stringChar) inString = false;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inString = true;
        stringChar = ch;
        continue;
      }
      if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) return text.slice(startIndex, i + 1);
      }
    }
    return null;
  }

  function extractPlayerResponseFromText(text) {
    const markerIdx = text.indexOf("ytInitialPlayerResponse");
    if (markerIdx === -1) return null;
    const braceIdx = text.indexOf("{", markerIdx);
    if (braceIdx === -1) return null;
    const jsonText = extractBalancedJson(text, braceIdx);
    if (!jsonText) return null;
    try {
      return JSON.parse(jsonText);
    } catch (e) {
      return null;
    }
  }

  // Videos that originated as a live broadcast keep videoDetails.isLiveContent
  // true forever (even long after the stream ends and it's just a VOD
  // replay) — this is YouTube's own flag, not something we infer, and past-
  // live content behaves differently enough (unedited, often long-form) to
  // warrant its own bucket rather than whatever official category it
  // happens to carry.
  const LIVE_CATEGORY = "Live";
  // Overrides whatever official category a video carries whenever it's
  // being watched through the Shorts swipe-feed surface itself (see
  // getSurface()'s "shorts" branch) — this reflects the short-form
  // consumption pattern, not an inherent property of the video, so a
  // video watched normally at /watch still gets its real category even
  // if it happens to also exist as a Short elsewhere. Only reachable at
  // all when Shorts aren't being redirected away (blocking off, or
  // blockShortsPlayer off) — see maintainWatchTracking().
  const SHORTS_CATEGORY = "Shorts";
  const MAX_TAGS = 5;

  function bucketForPublishDate(publishDate) {
    if (!publishDate) return "Unknown";
    const published = new Date(publishDate);
    if (isNaN(published.getTime())) return "Unknown";
    const days = (Date.now() - published.getTime()) / 86400000;
    if (days < 0) return "Unknown"; // clock skew / bad data guard
    if (days <= 30) return "Recent";
    if (days <= 365) return "This year";
    return "Older";
  }

  // Pulls everything Watch Stats uses out of a player response in one
  // place: category (YouTube's own, with the Live override above),
  // length, the creator's own tags (for the "last watched" card — a
  // finer-grained signal than the one broad official category), and the
  // upload-recency bucket derived from publishDate.
  function metaFromPlayerResponse(pr) {
    const vd = (pr && pr.videoDetails) || {};
    const mf = (pr && pr.microformat && pr.microformat.playerMicroformatRenderer) || {};
    const isLive = !!vd.isLiveContent;
    const category = isLive ? LIVE_CATEGORY : mf.category || UNCATEGORIZED_CATEGORY;
    const lengthSeconds = parseInt(vd.lengthSeconds || mf.lengthSeconds || "0", 10) || 0;
    const tags = Array.isArray(vd.keywords) ? vd.keywords.slice(0, MAX_TAGS) : [];
    const publishDate = mf.publishDate || mf.uploadDate || "";
    return {
      category,
      title: vd.title || "",
      lengthSeconds,
      tags,
      recencyBucket: bucketForPublishDate(publishDate),
      channelId: vd.channelId || "",
      channelName: vd.author || "",
    };
  }

  function tryReadEmbeddedPlayerResponse(videoId) {
    for (const s of document.querySelectorAll("script")) {
      const text = s.textContent;
      if (!text || text.indexOf("ytInitialPlayerResponse") === -1) continue;
      const pr = extractPlayerResponseFromText(text);
      if (pr && pr.videoDetails && pr.videoDetails.videoId === videoId) return pr;
    }
    return null;
  }

  async function fetchPlayerResponseFromWatchPage(videoId) {
    const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      credentials: "include",
    });
    const html = await res.text();
    return extractPlayerResponseFromText(html);
  }

  const videoMetaCache = new Map(); // videoId -> { category, title, lengthSeconds, tags, recencyBucket }
  const videoMetaFetchPromises = new Map(); // videoId -> in-flight Promise

  // Resolves watch-stats metadata for a video, preferring data already
  // embedded in the current page (covers a fresh page load for free) and
  // falling back to fetching the video's own watch page only when the SPA
  // has navigated to a different video without a full reload.
  function resolveVideoMeta(videoId) {
    if (videoMetaCache.has(videoId)) return Promise.resolve(videoMetaCache.get(videoId));
    if (videoMetaFetchPromises.has(videoId)) return videoMetaFetchPromises.get(videoId);

    const promise = (async () => {
      let pr = tryReadEmbeddedPlayerResponse(videoId);
      if (!pr) {
        try {
          pr = await fetchPlayerResponseFromWatchPage(videoId);
        } catch (e) {
          pr = null;
        }
      }
      const result = metaFromPlayerResponse(pr);
      videoMetaCache.set(videoId, result);
      return result;
    })();

    videoMetaFetchPromises.set(videoId, promise);
    promise.finally(() => videoMetaFetchPromises.delete(videoId));
    return promise;
  }

  // A Shorts URL carries its video id in the path (/shorts/<id>), not the
  // ?v= query param /watch pages use — Watch Stats needs both forms to
  // track Shorts consumption at all.
  function getVideoIdFromUrl() {
    const shortsMatch = window.location.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]+)/);
    if (shortsMatch) return shortsMatch[1];
    return new URLSearchParams(window.location.search).get("v") || "";
  }

  // On Shorts, several <video> elements can coexist in the DOM at once —
  // adjacent items in the vertical swipe feed, kept mounted for smooth
  // scrolling — so grabbing the first DOM match (fine on a normal /watch
  // page, which only ever has one) can silently pick a paused/inactive
  // neighbor whose currentTime never advances. That would look like
  // tracking "started" (a tracker object exists) while never actually
  // accumulating anything, since its timeupdate events never fire.
  function findWatchVideoEl() {
    const candidates = Array.from(
      document.querySelectorAll(
        "video.html5-main-video, #movie_player video, #shorts-player video, " +
          "ytd-shorts video, ytd-reel-video-renderer video"
      )
    );
    if (candidates.length === 0) {
      // Last-resort generic fallback, same philosophy as the Shorts-card
      // hiding passes elsewhere in this file: better to find *a* video
      // than silently track nothing if a future YouTube layout change
      // breaks every guess above.
      return document.querySelector("video");
    }
    if (candidates.length === 1) return candidates[0];
    return (
      candidates.find((v) => !v.paused && v.currentTime > 0) ||
      candidates.find((v) => !v.paused) ||
      candidates[0]
    );
  }

  function defaultCategoryStats() {
    return { totals: {}, recencyTotals: {}, dailyTotals: {}, lastVideo: null };
  }

  // Local (not UTC) calendar-day key, e.g. "2026-09-03" — the Watch Stats
  // day/week/month breakdown in popup.js buckets on this, so a viewer in
  // any timezone sees "today"/"this week" line up with their own clock
  // rather than UTC's.
  function localDateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  // Splits `seconds` of watch time across the actual calendar day(s) the
  // [windowStartMs, windowEndMs) wall-clock window spans, weighted by how
  // much of that window falls on each day — e.g. a flush window that starts
  // at 23:58 and ends at 00:03 credits ~2/5 of its seconds to the earlier
  // day and ~3/5 to the next. Normally this window is one flush interval
  // (a few seconds, never crosses midnight), but a backgrounded tab can get
  // its timers throttled well past that, so a long-running session left
  // playing overnight is still attributed to the day(s) actually watched
  // instead of dumping the whole backlog onto whatever day the delayed
  // flush happens to fire on.
  function splitSecondsByDay(seconds, windowStartMs, windowEndMs) {
    const totalMs = windowEndMs - windowStartMs;
    if (totalMs <= 0) return { [localDateKey(new Date(windowEndMs))]: seconds };

    const perDay = {};
    let cursor = windowStartMs;
    while (cursor < windowEndMs) {
      const cursorDate = new Date(cursor);
      const dayStart = new Date(cursorDate.getFullYear(), cursorDate.getMonth(), cursorDate.getDate());
      const nextDayStartMs = dayStart.getTime() + 86400000;
      const spanEndMs = Math.min(windowEndMs, nextDayStartMs);
      const dayKey = localDateKey(cursorDate);
      perDay[dayKey] = (perDay[dayKey] || 0) + (seconds * (spanEndMs - cursor)) / totalMs;
      cursor = spanEndMs;
    }

    // Rounding each fractional share independently can lose or gain a
    // second versus the original total; folding the remainder into
    // whichever day already has the largest share keeps the sum exact
    // without visibly distorting any one day's number.
    const keys = Object.keys(perDay);
    const rounded = {};
    let roundedSum = 0;
    keys.forEach((k) => {
      rounded[k] = Math.round(perDay[k]);
      roundedSum += rounded[k];
    });
    const drift = Math.round(seconds) - roundedSum;
    if (drift !== 0 && keys.length > 0) {
      const largestKey = keys.reduce((a, b) => (perDay[b] > perDay[a] ? b : a));
      rounded[largestKey] += drift;
    }
    return rounded;
  }

  // Read-modify-write against fresh storage (rather than an in-memory
  // running total) so two YouTube tabs open at once don't clobber each
  // other's accumulated seconds — each flush only ever adds its own delta
  // on top of whatever is currently persisted. `lastVideo` deliberately
  // holds only the single most-recently-watched video, not a history list —
  // it resets to a fresh { seconds } count whenever tracking moves to a
  // different videoId, and keeps accumulating while you stay on the same one.
  function persistWatchedSeconds(videoId, meta, seconds, windowStartMs, windowEndMs) {
    if (seconds <= 0) return;
    try {
      chrome.storage.local.get(CATEGORY_STATS_KEY, (result) => {
        const catStats = { ...defaultCategoryStats(), ...(result && result[CATEGORY_STATS_KEY]) };
        catStats.totals = { ...catStats.totals };
        catStats.totals[meta.category] = (catStats.totals[meta.category] || 0) + seconds;

        catStats.recencyTotals = { ...catStats.recencyTotals };
        catStats.recencyTotals[meta.recencyBucket] = (catStats.recencyTotals[meta.recencyBucket] || 0) + seconds;

        // Credited to the actual calendar day(s) watched, not the day the
        // flush happens to land on — see splitSecondsByDay() above.
        catStats.dailyTotals = { ...catStats.dailyTotals };
        const dayShares = splitSecondsByDay(seconds, windowStartMs, windowEndMs);
        Object.keys(dayShares).forEach((dayKey) => {
          catStats.dailyTotals[dayKey] = (catStats.dailyTotals[dayKey] || 0) + dayShares[dayKey];
        });

        const last = catStats.lastVideo;
        catStats.lastVideo =
          last && last.videoId === videoId
            ? {
                ...last,
                seconds: last.seconds + seconds,
                category: meta.category,
                title: meta.title || last.title,
                lengthSeconds: meta.lengthSeconds || last.lengthSeconds,
                tags: meta.tags && meta.tags.length ? meta.tags : last.tags,
                lastWatchedAt: Date.now(),
              }
            : {
                videoId,
                title: meta.title || "(untitled)",
                category: meta.category,
                seconds,
                lengthSeconds: meta.lengthSeconds || 0,
                tags: meta.tags || [],
                lastWatchedAt: Date.now(),
              };

        chrome.storage.local.set({ [CATEGORY_STATS_KEY]: catStats });
      });
    } catch (e) {
      // non-critical
    }
  }

  // Auto-block: once a video has been watched to this fraction of its
  // length, its channel gets added to blockedChannels (same identity,
  // videoDetails.channelId, the Blocked Channels feature already matches
  // on) AND its display name gets added to blockedNames — a person isn't
  // just blocked on their own channel this way, but wherever else their
  // name shows up on a video card (a different channel re-uploading,
  // interviewing, or reacting to them), the same substring technique
  // Keywords already uses against a card's full text (see applyBlockedNames
  // below). Both lists are otherwise indistinguishable from entries typed
  // in by hand and take effect on every surface immediately — the only
  // difference is the `expiresAt` tag (see isExpiredEntry) that lets them
  // self-clear at midnight instead of staying blocked forever.
  const AUTO_BLOCK_WATCH_FRACTION = 0.6;

  function isChannelAlreadyBlocked(id, name) {
    const idLower = (id || "").toLowerCase();
    const nameLower = (name || "").trim().toLowerCase();
    return (settings.blockedChannels || []).some((c) => {
      if (idLower && c.id && c.id.toLowerCase() === idLower) return true;
      if (!c.id && nameLower && (c.name || "").trim().toLowerCase() === nameLower) return true;
      return false;
    });
  }

  function isNameAlreadyBlocked(name) {
    const nameLower = (name || "").trim().toLowerCase();
    if (!nameLower) return true; // nothing to add
    return (settings.blockedNames || []).some((n) => (n.name || "").trim().toLowerCase() === nameLower);
  }

  // Midnight, local time, of the day the entry was added — not "24 hours
  // from now" — matching "block for the rest of today" rather than a
  // rolling one-day window.
  function nextLocalMidnight() {
    const d = new Date();
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }

  // blockedChannels/blockedNames entries this feature auto-adds carry
  // `expiresAt`; anything typed in by hand via the popup has none and is
  // never purged. Keyword entries are the one case where a user can opt a
  // hand-typed entry into this too — ticking "auto-delete after 7 days" in
  // the popup tags that keyword with `expiresAt` at add time. Property
  // access on a plain string (an un-timed keyword) just yields undefined
  // rather than throwing, so this is safe to call on any entry shape.
  function isExpiredEntry(entry) {
    return typeof entry.expiresAt === "number" && Date.now() >= entry.expiresAt;
  }

  // Drops any expired entries across all three lists — auto-blocked
  // channels/names whose day has passed, and keywords whose 7-day
  // auto-delete has elapsed — so whatever expired is watchable/unblocked
  // again. Runs on every pass (regardless of the master enabled toggle,
  // like maintainWatchTracking above) so the lists self-clean as soon as a
  // YouTube tab is open, not just when a video happens to cross the
  // threshold again.
  function purgeExpiredAutoBlocks() {
    const channels = settings.blockedChannels || [];
    const keptChannels = channels.filter((c) => !isExpiredEntry(c));
    const names = settings.blockedNames || [];
    const keptNames = names.filter((n) => !isExpiredEntry(n));
    const keywords = settings.keywords || [];
    const keptKeywords = keywords.filter((k) => !isExpiredEntry(k));
    if (
      keptChannels.length === channels.length &&
      keptNames.length === names.length &&
      keptKeywords.length === keywords.length
    ) {
      return;
    }
    settings = { ...settings, blockedChannels: keptChannels, blockedNames: keptNames, keywords: keptKeywords };
    try {
      chrome.storage.sync.set({ [SETTINGS_KEY]: settings });
    } catch (e) {
      // non-critical
    }
    revealByReason("channel");
    revealByReason("name");
    revealByReason("keyword");
  }

  // Single combined write for both lists — triggerAutoBlock's two additions
  // both read/derive from the same `settings` snapshot, so folding them
  // into one assignment plus one storage.sync.set avoids one call
  // clobbering the other's in-memory update (they run synchronously back
  // to back, but a single write is simpler to reason about than two).
  function triggerAutoBlock(channelId, channelName) {
    let changed = false;
    let blockedChannels = settings.blockedChannels || [];
    let blockedNames = settings.blockedNames || [];

    if (channelId && !isChannelAlreadyBlocked(channelId, channelName)) {
      blockedChannels = [
        ...blockedChannels,
        { id: channelId, name: channelName || channelId, expiresAt: nextLocalMidnight() },
      ];
      changed = true;
    }

    if (!isNameAlreadyBlocked(channelName)) {
      blockedNames = [...blockedNames, { name: channelName.trim(), expiresAt: nextLocalMidnight() }];
      changed = true;
    }

    if (!changed) return;
    settings = { ...settings, blockedChannels, blockedNames };
    try {
      chrome.storage.sync.set({ [SETTINGS_KEY]: settings });
    } catch (e) {
      // non-critical
    }
  }

  // Checked on every timeupdate tick rather than only at flush time —
  // totalWatchedSec (unlike accumulatedSec) never resets, since flushing
  // to storage happens independently every WATCH_FLUSH_INTERVAL_MS and
  // would otherwise make this fraction dip back toward zero mid-video.
  function maybeAutoBlockChannel() {
    if (!watchTracker || watchTracker.autoBlocked) return;
    if (!settings.autoBlockAfterWatch) return;
    if (!watchTracker.channelId || !watchTracker.lengthSeconds) return;
    if (watchTracker.totalWatchedSec / watchTracker.lengthSeconds < AUTO_BLOCK_WATCH_FRACTION) return;
    watchTracker.autoBlocked = true;
    triggerAutoBlock(watchTracker.channelId, watchTracker.channelName);
  }

  let watchTracker = null; // { videoId, videoEl, category, title, lengthSeconds, tags, recencyBucket, channelId, channelName, totalWatchedSec, autoBlocked, accumulatedSec, lastTime, lastFlushMs, onTimeUpdate, flushTimer }

  function flushWatchTracker() {
    if (!watchTracker) return;
    const seconds = Math.round(watchTracker.accumulatedSec);
    watchTracker.accumulatedSec -= seconds;
    const windowStartMs = watchTracker.lastFlushMs;
    const windowEndMs = Date.now();
    watchTracker.lastFlushMs = windowEndMs;
    if (seconds > 0) {
      persistWatchedSeconds(
        watchTracker.videoId,
        {
          title: watchTracker.title,
          category: watchTracker.category,
          lengthSeconds: watchTracker.lengthSeconds,
          tags: watchTracker.tags,
          recencyBucket: watchTracker.recencyBucket,
        },
        seconds,
        windowStartMs,
        windowEndMs
      );
    }
  }

  function stopWatchTracking() {
    if (!watchTracker) return;
    flushWatchTracker();
    if (watchTracker.videoEl) {
      watchTracker.videoEl.removeEventListener("timeupdate", watchTracker.onTimeUpdate);
    }
    if (watchTracker.flushTimer) clearInterval(watchTracker.flushTimer);
    watchTracker = null;
  }

  function startWatchTracking(videoId, videoEl) {
    const fallbackTitle = (document.title || "").replace(/ - YouTube$/, "").trim();
    const isShorts = getSurface() === "shorts";

    watchTracker = {
      videoId,
      videoEl,
      category: isShorts ? SHORTS_CATEGORY : UNCATEGORIZED_CATEGORY,
      title: fallbackTitle,
      lengthSeconds: 0,
      tags: [],
      recencyBucket: "Unknown",
      channelId: "",
      channelName: "",
      totalWatchedSec: 0,
      autoBlocked: false,
      accumulatedSec: 0,
      lastTime: videoEl.currentTime || 0,
      lastFlushMs: Date.now(),
    };

    // Metadata resolves asynchronously — the tracker starts accumulating
    // immediately under placeholder values so a slow lookup never loses
    // watch time, then gets corrected in place the moment it resolves, as
    // long as the video hasn't changed again since. The Shorts override
    // stays pinned regardless of what the resolved official category
    // turns out to be — see the SHORTS_CATEGORY comment above for why.
    resolveVideoMeta(videoId).then((meta) => {
      if (watchTracker && watchTracker.videoId === videoId) {
        watchTracker.category = isShorts ? SHORTS_CATEGORY : meta.category;
        watchTracker.lengthSeconds = meta.lengthSeconds;
        watchTracker.tags = meta.tags;
        watchTracker.recencyBucket = meta.recencyBucket;
        watchTracker.channelId = meta.channelId;
        watchTracker.channelName = meta.channelName;
        if (meta.title) watchTracker.title = meta.title;
      }
    });

    watchTracker.onTimeUpdate = () => {
      if (!watchTracker) return;
      if (videoEl.paused || videoEl.seeking) {
        watchTracker.lastTime = videoEl.currentTime;
        return;
      }
      const delta = videoEl.currentTime - watchTracker.lastTime;
      watchTracker.lastTime = videoEl.currentTime;
      if (delta > 0 && delta < MAX_TIMEUPDATE_DELTA_SEC) {
        watchTracker.accumulatedSec += delta;
        watchTracker.totalWatchedSec += delta;
        maybeAutoBlockChannel();
      }
    };
    videoEl.addEventListener("timeupdate", watchTracker.onTimeUpdate);
    watchTracker.flushTimer = setInterval(flushWatchTracker, WATCH_FLUSH_INTERVAL_MS);
  }

  // Cheap no-op unless the watch page's video actually changed — safe to
  // call on every debounced pass alongside the blocking passes. Always on:
  // there is no setting to disable Watch Stats and no reset control —
  // it tracks continuously, independent of the blocking master toggle, on
  // both /watch pages and the Shorts surface. Shorts only stay reachable
  // here when they're not being redirected away — i.e. whenever blocking
  // is off, or blockShortsPlayer specifically is off — since
  // redirectIfShortsPage() swaps the URL before this ever sees "shorts"
  // as the surface otherwise.
  function maintainWatchTracking() {
    const surface = getSurface();
    if (surface !== "watch" && surface !== "shorts") {
      if (watchTracker) stopWatchTracking();
      return;
    }

    const videoId = getVideoIdFromUrl();
    if (!videoId) return;

    if (watchTracker && watchTracker.videoId !== videoId) {
      stopWatchTracking();
    }
    if (watchTracker) return; // already tracking this video

    const videoEl = findWatchVideoEl();
    if (!videoEl) return; // player not mounted yet — retry next pass

    startWatchTracking(videoId, videoEl);
  }

  // ---- Stats (local, per device — badge only, informational, no cap) ------

  function persistStats() {
    try {
      chrome.storage.local.set({ [STATS_KEY]: stats });
    } catch (e) {
      // non-critical
    }
  }

  function loadSettings(callback) {
    try {
      chrome.storage.sync.get(SETTINGS_KEY, (result) => {
        if (result && result[SETTINGS_KEY]) {
          settings = { ...DEFAULT_SETTINGS, ...result[SETTINGS_KEY] };
        }
        chrome.storage.local.get(STATS_KEY, (statsResult) => {
          stats = { ...defaultStats(), ...(statsResult && statsResult[STATS_KEY]) };
          callback();
        });
      });
    } catch (e) {
      callback();
    }
  }

  function runAndPersist() {
    const newlyHidden = runAllPasses();
    if (newlyHidden > 0) {
      stats.blockedCount += newlyHidden;
      persistStats();
    }
  }

  // ---- Lifecycle -------------------------------------------------------------

  let debounceTimer = null;
  function scheduleRun() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runAndPersist, 150);
  }

  function init() {
    redirectIfShortsPage();
    runAndPersist();

    const observer = new MutationObserver(() => scheduleRun());
    observer.observe(document.documentElement, { childList: true, subtree: true });

    document.addEventListener("yt-navigate-finish", () => {
      redirectIfShortsPage();
      scheduleRun();
    });

    // Best-effort flush of whatever watch time has accumulated but not yet
    // hit storage (up to WATCH_FLUSH_INTERVAL_MS worth) before the tab
    // closes or navigates away from youtube.com entirely.
    window.addEventListener("pagehide", () => stopWatchTracking());
  }

  loadSettings(init);

  chrome.storage.onChanged.addListener((changes) => {
    if (changes[SETTINGS_KEY]) {
      settings = { ...DEFAULT_SETTINGS, ...changes[SETTINGS_KEY].newValue };
      // Covers re-enabling (or turning blockShortsPlayer on) while already
      // sitting on a /shorts/ URL — e.g. disabled -> opened a Short -> it's
      // playing -> re-enabled mid-playback. Without this, the toggle only
      // affected hiding passes; the redirect check ran only on page load
      // and SPA navigation, so a Short already open would keep playing
      // uninterrupted until you navigated somewhere else yourself.
      redirectIfShortsPage();
      // Un-hide whatever the channel-block pass hid, so removing a channel
      // from the list actually brings its videos back instead of leaving
      // them hidden until a reload. Anything that's still blocked (a
      // different channel entry, or this same one if it wasn't actually
      // removed) gets re-hidden immediately below by runAndPersist() — the
      // reveal only ever sticks for entries that are genuinely gone now.
      revealByReason("channel");
      // Same reasoning, for blockedNames — removing an auto-added name (or
      // letting it expire) should bring its matches back without a reload.
      revealByReason("name");
      // Same reasoning, for keywords — removing one (or letting an
      // auto-delete one expire) should bring its matches back without a
      // reload too.
      revealByReason("keyword");
      runAndPersist();
    }
  });
})();
