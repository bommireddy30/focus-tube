# Focus Tube — YouTube Shorts & Keyword Blocker

Removes YouTube Shorts everywhere — Home, Search, Subscriptions, History,
channel pages, and up-next — plus lets you block any video by keyword.
Runs entirely client-side, with no account, no tiers, and no daily caps.
Everything is free. Talks to no third party and no server it controls —
the one exception is Watch Stats, which occasionally makes a same-origin
request back to youtube.com itself to read a video's category; see
`PRIVACY.md` for details.

## Categories (mirrors the popup UI)

- **The Shorts player** — redirects any `/shorts/VIDEO_ID` you open, either
  back to the normal watch player or straight to the YouTube home page
  (your choice, via the two pill buttons under this toggle).
- **Shorts shelves** — the horizontal "Shorts" carousel on Home and
  Subscriptions.
- **Shorts in search** — the "Shorts" shelf and filter chip on the search
  results page.
- **Loose Shorts** — individual Shorts cards wherever they show up: feeds,
  History, channel pages, and the up-next sidebar on a watch page. This is
  a single generic pass (any card linking to `/shorts/`) so it naturally
  covers surfaces we don't otherwise special-case.
- **Shorts links** — the sidebar nav entry, the search filter chip, and the
  "Shorts" tab on a channel page.
- **Mixes** — YouTube's auto-generated "Mixes for you" / "Your Mix" radio
  playlists. Shelf heading text for these varies too much to exact-match
  (unlike "Shorts"), so this uses a heading substring/word check plus a
  link-pattern fallback (`list=RD`, the id prefix YouTube uses for every
  Mix/radio playlist) that catches Mix cards regardless of heading wording
  — the same "structural signal over exact text" approach Loose Shorts
  uses. Scoped specifically to Mixes rather than "personalized content" in
  general, since there's no DOM signal that distinguishes a personalized
  recommendation from an ordinary video — nearly everything a signed-in
  user sees is personalized to some degree, so a broader rule would risk
  hiding the entire Home feed.
- **End-of-video suggestions** — the player's own suggestion grid ("video
  wall") shown once a video finishes, plus the single-video teaser card
  that pops up in a corner during the last ~15s of playback. These render
  inside the raw `.ytp-*` player chrome rather than the surrounding `ytd-*`
  page, so none of the feed-card passes (Keywords, Blocked Channels, etc.)
  ever reach them — a channel or keyword blocked everywhere else in the app
  could still turn up here. Rather than trying to text-match individual
  tiles (the player renders more than one endscreen layout into the page at
  once and switches between them via CSS/JS state — see Calm Mode's
  thumbnail-blur section below for how that was confirmed), this removes
  the whole panel outright: `.html5-endscreen` (classic videowall),
  `.ytp-modern-videowall-still` (the newer full-viewport grid, matched at
  the tile level since no shared outer container was confirmed), and
  `.ytp-ce-element` (the corner teaser card).
- **Explore more topics** — the chip shelf on Home/Subscriptions suggesting
  other topics to browse ("Telugu film speeches", "Latest iPhone leaks",
  etc., with a "Show more" expander). Same heading-based pass
  (`hideShelvesByHeading`) the Shorts shelf already uses, matched on the
  exact heading text "Explore more topics".
- **Continue watching** — any video card showing YouTube's own "resume
  where you left off" progress bar, wherever it shows up (Home,
  Subscriptions, search, etc.) — matched structurally via the progress-bar
  element YouTube renders into the thumbnail for a partially-watched video
  (`yt-thumbnail-overlay-progress-bar-view-model` on current cards, plus the
  older `ytd-`/`ytw-thumbnail-overlay-resume-playback-renderer`), the same
  "match by element, not text" approach `GENERIC_SHORTS_LINK` and
  `MIX_LINK_SELECTOR` use. Deliberately skipped on the History page itself
  — hiding every partially-watched video there would defeat the point of
  that page.
- **Autoplay** — finds the Autoplay toggle on a watch page, clicks it off
  if it's currently on, then hides the control so it can't be flipped back
  on from the UI. Unmetered, like the nav/chip passes, since it's removing
  a UI control rather than blocking content.
- **Calm Mode** — recolors YouTube's own persistent red UI accents
  (subscribe button, video progress bar, brand CSS custom properties, and
  the YouTube wordmark's play-button icon in the masthead itself) to
  a muted slate blue, hides the notification bell's unread-count badge
  (the bell itself still works), and disables the thumbnail hover-autoplay
  preview on Home/search. The logo's red is baked directly into its own
  SVG fill rather than one of YouTube's CSS custom properties, so it
  needs a `filter` on its container (`ytd-logo`/`#logo-icon`, with an
  `aria-label="YouTube Home"` fallback) rather than the variable override
  that handles the rest of the chrome — same
  saturate/contrast/brightness/hue-rotate values as the rest of Calm
  Mode's pixel-level treatment, for one consistent look. This targets YouTube's own engagement-hook
  design, not content — red-for-urgency and unread-count badges are
  deliberate attention triggers, and the hover preview is designed to
  pull you into a video before you've clicked anything. Deliberately
  leaves the Live badge red, since that color is informational there
  (recorded vs. live), not just decorative. Also disables animation on
  the Live badge and notification bell (kills the blinking/shake urgency
  cues) and dims — doesn't hide — view-count/metadata numbers, since
  large bold view counts are a social-proof signal but the number itself
  is still useful info. "New"/trending badges are deliberately left
  alone: they'd likely be matched by the same renderer used for
  verified-channel checkmarks, and getting that wrong would dim something
  people rely on rather than a hook. Tunable via `--focustube-calm-accent`
  at the top of `content.css`. Like the Autoplay/Shorts selectors, some of
  the class-name guesses here (the notification badge and hover-preview
  elements especially) may need adjustment if YouTube's markup doesn't
  match — confirmed via live testing (Playwright driving the real
  unpacked extension) that the recoloring and progress-bar override work.
  The subscribe-button recolor was confirmed live too, and turned out to
  be broken on channel pages: YouTube's newer channel-header component
  doesn't use `ytd-subscribe-button-renderer` at all, so that selector
  only ever matched on watch pages. Fixed with an added aria-label-based
  selector (`button[aria-label^="Subscribe"]`), which is also more
  resilient than the class-based approach since it doesn't depend on
  YouTube's frequently-churning generated class names. The
  notification-badge selectors are still unconfirmed as of this writing —
  untestable signed-out, since the unread-count badge only renders for a
  signed-in session this repo doesn't have. The most aggressive
  rule in Calm Mode targets **thumbnail images themselves**, not just UI
  chrome — `filter: saturate(0.3) contrast(0.85) brightness(0.96)
  hue-rotate(-12deg) blur(4.5px)` plus `transform: scale(1.16)
  skewX(-8deg) skewY(3deg)`, since thumbnails lean on the exact same hyper-saturated,
  high-contrast "clickbait" visual design as a deliberate attention hook,
  and muting the chrome while leaving the thumbnail grid at full
  intensity would miss the single densest concentration of
  attention-engineered pixels in the whole UI. The blur+skew combo is a
  deliberately mild addition on top of the existing recolor — it softens
  *and warps* the shocked-face/big-arrow composition that desaturation
  alone leaves fully legible and easy to gloss past, while titles and
  channel names (real text, not part of the image) stay completely
  readable. `scale(1.16)` rides along with the skew so the image still
  fully covers its box afterward — skewing alone would pull one edge
  inward and reveal a sliver of the container's background through the
  gap; the container's `overflow: hidden` clips whatever the scale pushes
  past its edges, same as YouTube's own native hover-zoom. Enforced from
  `content.js`'s `applyThumbnailBlur()` (inline styles via `deepQueryAll`,
  plus JS `mouseenter`/`mouseleave` listeners that drop both the filter
  and the transform back to normal for the lift-on-hover affordance), not
  `content.css` alone — a plain stylesheet selector can only reach the
  light DOM, and YouTube's newer "view model" card components
  (`yt-lockup-view-model` and friends) render their thumbnail `<img>`
  inside a shadow root, invisible to a page-level stylesheet no matter how
  the selector is written. content.css keeps a matching filter/transform/
  `:hover` rule as a belt-and-braces for the light-DOM case (paints
  instantly, no waiting on JS), but the JS pass is what actually reaches
  shadow-rendered cards. Matched by the thumbnail CDN's URL pattern
  (`i.ytimg.com/vi/...`) rather than a wrapper tag/class name, the same
  "URL is sturdier than class names" reasoning as
  `GENERIC_SHORTS_LINK`/`MIX_LINK_SELECTOR` elsewhere in `content.js` —
  and it naturally leaves channel avatars alone, since those come from a
  different host (`yt3.ggpht.com`/`yt3.googleusercontent.com`).
- **Keywords** — hides any video whose **title, channel name, or visible
  description snippet** matches a word or phrase you've added.
  Case-insensitive, comma-separated for several at once. A "Match whole
  words only" toggle switches from substring matching (fast to set up,
  but "war" also catches "software") to exact word-boundary matching
  (fewer accidental hits, needs more precise keywords). Scans video-item
  containers directly (`ytd-rich-item-renderer`, `yt-lockup-view-model`,
  etc.) rather than anchoring on a `#video-title` sub-element — an
  earlier version anchored there and silently matched zero cards on
  layouts where that id didn't exist (confirmed on the Home feed's newer
  card components), so keyword blocking did nothing at all on those
  pages despite working fine elsewhere. The Keywords card also shows a
  curated **Suggested** list (`SUGGESTED_KEYWORDS` in `popup.js`, grouped
  "Rage bait & hostility" / "Clickbait & hype") — tapping a chip adds or
  removes it from the same `keywords` array as anything typed manually,
  it's purely a UI shortcut. Nothing on that list is applied
  automatically; every word is an explicit per-word choice. Picked
  deliberately specific phrasing (e.g. "you won't believe" rather than
  "reaction" or "prank") to keep false-positive risk low — a broad single
  word could silently hide videos from channels someone actually wants.

- **Blocked Channels** — a hard, deterministic block by channel identity,
  everywhere a video card can appear (Home, Search, Subscriptions,
  up-next/related). Unlike YouTube's own "Don't recommend this channel" —
  which is only a soft signal to the recommendation algorithm, doesn't
  touch Search results at all, and can fade or get overridden by other
  signals — this is unconditional: any video card whose channel matches
  a blocked entry gets hidden, full stop. Type a channel's display name,
  or paste its URL/bare `@handle`/bare channel ID for a more precise
  match; `parseChannelInput` in `popup.js` normalizes whichever form you
  give it into `{ id, name }`. Matching (`applyChannelBlock` in
  `content.js`) tries `id` first — the stable part of a channel's URL,
  extracted from a card's channel link via `parseChannelIdFromHref` —
  since names alone aren't unique (two different channels can share one)
  and a channel renaming itself doesn't change its handle/id, then falls
  back to a substring match of the name against the card's full text via
  `getDeepText` for entries added by name (or whenever the link-based
  lookup comes up empty). That fallback deliberately mirrors Keywords'
  own matching rather than isolating a narrow "channel name" sub-element
  — an earlier version tried the narrow-selector approach and it silently
  matched nothing on card layouts where that selector didn't line up, the
  same failure mode the Keywords section above already called out.
  Shares the same per-card scanning (`getOuterVideoItemContainers`)
  Keywords uses, so both passes see "one entry per visual card"
  consistently rather than duplicating that dedup logic. Both this
  fallback and `applyBlockedNames` (below) match through
  `normalizeForNameMatch`, which strips everything but letters/digits from
  both sides before comparing — a name can show up on someone else's card
  squished into a handle/tag with no space at all (confirmed: "Ravi Gupta"
  invisible to a plain substring check against a title containing
  "@raviguptacomedy", since there's literally no space between "Ravi" and
  "Gupta" in that text; normalizing both sides to "ravigupta" catches it).

  An opt-in toggle, **"Auto-block after watching 60%"** (off by default),
  populates this same list automatically — and a second one,
  `blockedNames` — via `maybeAutoBlockChannel`/`triggerAutoBlock` in
  `content.js`, which run on every watch-time tick already collected for
  Watch Stats. Once a video's watched fraction
  (`totalWatchedSec / lengthSeconds`) crosses `AUTO_BLOCK_WATCH_FRACTION`
  (0.6), its channel — identified by `videoDetails.channelId`, the same
  stable id `parseChannelIdFromHref` extracts from card links — is added to
  `blockedChannels` exactly like a hand-typed entry, silently, no
  confirmation prompt. Watching one video on a person's own channel only
  blocks *that* channel, though — it says nothing about a different
  channel re-uploading, interviewing, or reacting to the same person, so
  the video's channel display name (`videoDetails.author`) is *also* added
  to a second list, `blockedNames`, matched by `applyBlockedNames` against
  every video card's full text (any channel) the same substring technique
  Keywords already uses. Both additions are tagged with an `expiresAt`
  (midnight, local time, of the day they were added) that a hand-typed
  entry never has, and both take effect on every surface immediately via
  the existing settings storage-change listener. `purgeExpiredAutoBlocks`
  (content.js) drops expired entries from both lists on every pass,
  regardless of the master toggle, so anything auto-blocked one day is
  watchable again the next; the popup runs the same check
  (`isExpiredEntry`) on load so it never shows a stale chip, marking
  channel chips that'll expire with "(today)" and listing auto-blocked
  names in their own "Also blocking any video that mentions these names
  today" row underneath.

- **Watch Stats** — a separate tab in the popup, unrelated to blocking,
  and tracked independent of it too: there's no setting that turns
  tracking off, and it covers both `/watch` pages and the Shorts
  swipe-feed surface (`/shorts/<id>`, whose video id lives in the path,
  not a `?v=` query param the way `/watch` does — `getVideoIdFromUrl`
  handles both). In practice this means Shorts watch time is only ever
  actually recorded while blocking (or specifically `blockShortsPlayer`)
  is off, since otherwise `redirectIfShortsPage()` swaps the URL away
  before Watch Stats ever sees the Shorts surface. Tracks how many
  seconds of actual video playback you consume per **YouTube's own
  official video category** (Education, Entertainment, Autos & Vehicles,
  Howto & Style, and so on — the same field YouTube Studio shows
  creators), overridden by two synthetic buckets that take priority over
  whatever official category a video carries: **"Shorts"** for anything
  watched through that swipe-feed surface (a consumption pattern, not a
  property of the video itself — the same video watched normally at
  `/watch` still gets its real category), and **"Live"** for anything
  `videoDetails.isLiveContent` flags (YouTube keeps that flag true
  forever for past-live VODs too, and that content behaves differently
  enough to call out separately). Rendered as a donut/pie chart plus a
  legend (top 6 categories by watch time; anything past that folds into
  "Other" — a pie stays legible only to ~6 segments). Category/length/tags
  data comes from `ytInitialPlayerResponse`
  (`resolveVideoMeta`/`metaFromPlayerResponse` in `content.js`): read
  directly out of an inline `<script>` tag already on the page when
  possible (free, no network call), falling back to a same-origin
  `fetch()` of that video's own `youtube.com` watch page — never a third
  party — only when YouTube's in-app SPA navigation has left the embedded
  copy stale (i.e. you clicked to a new video without a full page
  reload). `extractBalancedJson`/`extractPlayerResponseFromText` do the
  actual parsing, tracking brace depth and string state so a `}` inside a
  video description doesn't truncate the match early. Watch time is
  measured from the `<video>` element's own `timeupdate` deltas (actual
  footage consumed — correctly handles skipped/scrubbed sections,
  faster-than-1x playback, and any number of pause/resume cycles without
  losing already-accumulated time) rather than wall-clock time the tab
  was open. Totals persist in `chrome.storage.local` indefinitely — there
  is deliberately no popup toggle to disable tracking and no reset
  button, so it runs continuously for as long as the extension is
  installed, independent of the blocking master toggle (`maintainWatchTracking`
  in `content.js` isn't gated by any setting). The only way to stop it or
  clear the accumulated data is to remove the extension. Category colors
  come from a fixed, CVD-validated
  8-hue palette (`CATEGORY_COLOR_TABLE`/`CATEGORY_COLOR_SLOTS` in
  `popup.js`) — common categories map to a curated slot, anything else
  (including "Live") gets a deterministic hash-based slot, and
  "Uncategorized"/"Other" are always a neutral gray rather than a hue, so
  a given category always reads as the same color and identity never
  depends on color alone (every slice is also named in the legend).
  "Shorts" is the one exception to the hue-slot/hash scheme: it's
  hard-coded to the app's own coral accent (`SHORTS_COLOR` in
  `popup.js`) rather than a categorical slot or a hash fallback, since
  it's the one category this whole extension is about and the same
  coral already means "this is what Focus Tube blocks" everywhere else
  in the popup. Re-validated as a 9th color via the dataviz skill's
  `validate_palette.js --pairs all` (pie slice adjacency is rank-sorted
  by watch time, not fixed order, so any two categories can end up
  neighboring) — it doesn't worsen the palette's existing worst-case CVD
  pair.

  The "Last watched" card (deliberately a single item, not a history
  list) also shows: **% of the video actually watched**, using
  `videoDetails.lengthSeconds` (e.g. "12m of 20m (60%)", capped at 100%
  for repeat views so a rewatch doesn't show 240%); and the **creator's
  own tags** (`videoDetails.keywords`, first 5) as a finer-grained signal
  than the one broad official category — e.g. distinguishing "cooking"
  from "travel" within People & Blogs, shown as plain text under the
  category badge, not fed into the pie's bucketing.

  A separate **"Watch time by upload age"** card breaks watch time down
  by how recently each video was published — **Recent** (≤30 days),
  **This year** (≤365 days), or **Older** — bucketed from
  `microformat.publishDate`/`uploadDate` (`bucketForPublishDate` in
  `content.js`) into `recencyTotals`, alongside `totals` in the same
  `chrome.storage.local` record. Rendered as a single stacked bar rather
  than a second pie, since these buckets are **ordinal** (order carries
  meaning — fresher first) rather than nominal categories: a one-hue
  ramp with monotone lightness (`--seq-600`/`--seq-450`/`--seq-300` in
  `popup.css`, darkest = most recent), validated via the dataviz skill's
  `validate_palette.js --ordinal`, distinct from the 8-hue categorical
  set used for the pie. A video with no usable publish date falls into
  "Unknown" (the same neutral gray used for "Uncategorized"/"Other"
  elsewhere) rather than being silently folded into a real bucket.

  A **"Time spent"** card breaks the same watch time down by *when*,
  rather than by category or upload age: an all-time total, then three
  rows each for month/week/day — current period first (This month/This
  week/Today), each of the two before it labeled and dated for context
  (e.g. "2 weeks ago — 24 Aug – 30 Aug"). Backed by a new `dailyTotals`
  bucket (content.js) recorded alongside `totals`/`recencyTotals` in the
  same `chrome.storage.local` record, keyed by **local, not UTC, calendar
  day** (`localDateKey` — duplicated identically in both `content.js` and
  `popup.js`, since the day boundary has to agree between where it's
  written and where it's read) so "Today"/"This week" line up with the
  viewer's own clock rather than UTC's. Weeks are Monday–Sunday
  (`startOfWeek`); `sumDailyTotalsInRange` just walks day-by-day over the
  range, which is fine at this scale (a week or a month is at most 31
  iterations). Rendered as plain labeled rows rather than a chart
  (`renderTimeStatGroup` in `popup.js`) — these are meant to be scanned as
  numbers, not compared as proportions — with the current period in each
  group visually called out via the accent gradient so it reads as "you
  are here" against the two rows before it. Each flush credits its seconds
  to the calendar day(s) actually watched — not whichever day the periodic
  flush happens to land on — via `splitSecondsByDay` (content.js), which
  proportionally splits a flush window's seconds across the day(s) it
  spans, weighted by how much of the window falls on each. This only ever
  differs from a naive "credit it all to now" for a flush window that
  itself crosses midnight, which a normal `WATCH_FLUSH_INTERVAL_MS` tick
  never does — but a browser throttling a backgrounded/inactive tab's
  timers can delay a flush well past midnight, and without this a video
  left playing overnight would have its whole backlog misattributed to
  whatever day the delayed flush happened to land on instead of split
  across the days actually watched. `watchTracker.lastFlushMs` tracks
  each window's start so `flushWatchTracker` can compute it.

The master on/off toggle at the top of the popup actually **restores**
everything the moment you switch it off — it doesn't just pause future
hiding, it walks the page and un-hides everything already blocked. Flip it
back on and the next pass re-hides normally.

A toolbar badge shows a running lifetime block count on the extension icon
itself, updated live by a background service worker (`background.js`)
that watches the same stats content scripts write to — content scripts
can't set the badge directly, only extension pages can. This is purely
informational (no cap tied to it) and never resets on its own — the only
way to zero it out is removing the extension.

The popup footer also carries a "Leave us a rating" link straight to the
item's Chrome Web Store listing (hardcoded to the real published item ID,
`kaajofnjggbnmehghhdkaagpipdlkogl` — not something this repo can derive on
its own, since a dev-mode unpacked load gets a different, random ID every
time).

## Design — Claymorphism

The popup uses a claymorphism style: puffy, rounded "clay" shapes carved
out of a soft gradient surface. Each card/button gets a soft dark
drop-shadow (lift) paired with a soft light highlight on the opposite
corner, plus a faint inset pair along the same diagonal for the rounded,
inflated edge — this is what makes controls read as squeezable blobs
rather than flat panels. **Grayscale UI**: every chrome token — surfaces,
text, the accent that marks anything "on"/active, both chip colors
(Keywords' gold-toned chip vs. Blocked Channels') — is a neutral
off-black/off-white gray, never a saturated hue. The one deliberate
exception is the Watch Stats donut + legend: those colors are data, not
decoration, so they stay in their validated CVD-safe categorical palette
regardless of the surrounding UI's palette — collapsing 8+ video
categories to gray would make that chart unreadable. WCAG-checked against
`--card` (`#FAFAF9`): text-primary 16.4:1, text-secondary 5.1:1, white on
`--accent` 8.9:1, white on `--accent-dark` 13.6:1 — all comfortably clear
AA. All of it lives in `:root` CSS variables at the top of `popup.css`
(`--bg`, `--card`, `--shadow-dark`, `--shadow-light`, `--accent`, `--gold`)
if the palette needs adjusting later — shadow/glow tints specifically are
RGB-triple variables (`--shadow-dark-rgb` etc.) consumed via
`rgba(var(--x-rgb), alpha)`, so every rule sharing a tint at different
alphas stays in sync from one source instead of needing hand-updated
copies. (An earlier crimson/lemon-chiffon brand pair — `#B81103` +
`#FFFACD` — lived here before this reskin; the Watch Stats chart colors
were deliberately left untouched by the switch, so they're the one part
of the palette that predates it.)

**Dark theme** defaults to the browser/OS's `prefers-color-scheme`
setting, with a three-way **Auto / Light / Dark** pill switcher
(`#themeSwitch` in the popup, right below the header) to override it —
`theme` in settings (`"system" | "light" | "dark"`, synced). "Auto" is
pure CSS: a `@media (prefers-color-scheme: dark)` block, zero JS
involvement, zero flash-of-wrong-theme, since it renders correctly before
`popup.js` even runs. Picking Light or Dark makes `applyTheme()` in
`popup.js` set (or remove) a `data-theme` attribute on `<html>`; a
`:root[data-theme="dark"]` rule — identical values to the `@media` block,
kept in sync by hand since CSS can't share a custom-property block across
an `@media` boundary without a preprocessor — forces dark regardless of
what the OS prefers. The `@media` block itself is gated on
`:root:not([data-theme])` so an explicit override always wins; forcing
*light* needs no rule of its own, since the plain `:root` at the top of
the file already is the light theme and the mere presence of
`data-theme="light"` is what blocks the `@media` block from applying.

Neither theme is simply the other darkened: every token, and every Watch
Stats chart color, was independently re-validated (WCAG contrast for UI
tokens; the dataviz skill's `validate_palette.js --pairs all`/`--ordinal`
for the categorical and ordinal chart colors) against dark mode's own
`--card`, since a palette validated on one surface doesn't transfer for
free. That distinction mattered in practice twice over: the dataviz
skill's own documented dark-mode steps for this exact 8-hue categorical
set — reused as-is, without re-validating — turned out to fail
`--pairs all` against this specific dark surface (a violet/blue collision
at ΔE 2.5 under protanopia, well below the floor), despite being
"pre-validated" elsewhere; and the scrollbar thumb color originally
reused `--shadow-dark-rgb`, which goes to pure black in dark mode
(correct for a clay drop-shadow's recessed side) but made the scrollbar
nearly invisible against the near-black page — caught only once dark mode
was actually checked, not assumed safe because the light version worked.
Fixed with its own `--scrollbar-thumb-rgb` token, kept deliberately
separate from the shadow tint. The dark 9-color categorical set actually
shipped here (`--series-1` through `--series-8` plus `--series-shorts`)
was generated from scratch — 8 hues spread via HSL, iteratively adjusted
against `validate_palette.js --pairs all` until it passed, the same way
the light-mode "Shorts" 9th slot was found. Also worth knowing: `--gold`
is a lighter gray than `--accent` even in dark mode, so `--gold-ink` (the
text color used *on* gold chips) flips to a dark ink in dark mode instead
of staying white — reusing `.keyword-chip`'s color for `.channel-chip` (a
different chip, always styled off `--accent` rather than `--gold`, that
shares the same markup) would have silently inherited that flip, so
`.channel-chip` sets its own explicit `color: #ffffff` rather than
relying on inheritance.

## How it works

- `content.js` runs on every youtube.com page and uses a debounced
  `MutationObserver` to continuously re-scan as YouTube's single-page app
  streams in new content.
- **Shadow DOM aware**: YouTube's newer components render inside shadow
  roots, which a plain `querySelectorAll` cannot see into and a plain
  `.closest()` cannot climb out of. `deepQueryAll()` recurses into shadow
  roots to find matches; `closestAcrossShadow()` and `climbToCard()` climb
  back OUT of a shadow root to find the right whole-card container to hide
  (this is what prevents leftover metadata — view counts, menus — being
  left behind when only the thumbnail gets matched). Keyword matching uses
  a related helper, `getDeepText()`, to read a card's full rendered text
  — title, channel name, description — even when those pieces live in
  separate shadow roots from each other.
- Feature toggles and your keyword list live in `chrome.storage.sync` (they
  follow you across signed-in Chrome installs). The badge's daily block
  count lives in `chrome.storage.local` (device-specific) since it's just
  a local stat, not a preference.

## Load it locally to test (Chrome / Edge)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this folder.
4. Open youtube.com — Shorts should disappear. Click the extension icon to
   toggle individual surfaces on/off.

**After editing any file**, you have to reload the extension for changes
to take effect — Chrome does not hot-reload content scripts into tabs that
were already open:
1. `chrome://extensions` → click the reload icon on Focus Tube's card.
2. Fully close and reopen the YouTube tab (a plain refresh sometimes isn't
   enough to drop a stale content-script instance).
If something seems stuck even after that, check for a red "Errors" button
on the extension's card first — that's usually the real story.

## Languages

Full popup translations: English, Japanese, German, Hindi, Indonesian,
Malay, Filipino, Vietnamese, Thai, Romanian, Portuguese (Brazil and
Portugal), Spanish, French, Russian, Ukrainian, Italian, Korean, Chinese
(Simplified and Traditional), Turkish, Polish, Dutch. Arabic localizes
only the store name/summary (the popup falls back to English): a full
right-to-left popup (Arabic, Hebrew, Persian) would need RTL layout work
first.

All popup text, plus the extension's name and description, lives in
`_locales/<lang>/messages.json` (`en`, `ja`, `de`, `id`, `ms`, `fil`,
`vi`, `th`, `ro`, `pt_BR`, `pt_PT`, `es`, `fr`, `ru`, `uk`, `it`, `ko`,
`zh_CN`, `zh_TW`, `tr`, `pl`, `nl`, `hi`, plus a partial `ar`). Chrome picks
the file from the browser's UI language automatically, trying the full
region first and then the bare language (`es-MX` → `es`), and falls back
to English for anything else. Portuguese needs both region files:
Chrome won't serve `pt_PT` to a `pt-BR` browser. `?lang=` and the
override take the folder name (`?lang=pt_BR`). YouTube category names are stored in English and only
translated when the popup shows them (`cat_*` / `recency_*` keys).

**Testing a language without changing your browser** (popup only; these
bypass Chrome's own locale pick):
- Open the popup as a tab with `?lang=`:
  `chrome-extension://<extension-id>/popup.html?lang=ja` (or any code
  in `SUPPORTED_LOCALES` in `i18n.js`).
  The ID is on Focus Tube's card in `chrome://extensions`.
- Or force it in the real toolbar popup: right-click the popup → Inspect →
  Console → `chrome.storage.local.set({ focusTubeLocaleOverride: "ja" })`,
  then reopen the popup. Undo with
  `chrome.storage.local.remove("focusTubeLocaleOverride")`.

**Testing the real browser-language behavior** (also localizes the name
on `chrome://extensions` and the toolbar tooltip): set Chrome's language
in Settings → Languages and restart, or launch a separate profile with
`chrome.exe --lang=ja --user-data-dir=%TEMP%\ft-ja`.

## Load it locally to test (Firefox)

Firefox supports Manifest V3 but is stricter about a couple of fields.
Two options:
1. Try loading as-is via `about:debugging` → **This Firefox** → **Load
   Temporary Add-on** → select `manifest.json`. Most of this manifest works
   unchanged.
2. If you hit manifest errors, the usual fix is adding a
   `browser_specific_settings` block with a Firefox extension ID, and
   double-checking `action` vs `browser_action` depending on your target
   Firefox version.

## Porting to Safari (iOS + macOS)

Safari doesn't load extensions directly like Chrome — they must be bundled
inside a native app and distributed through the App Store / Mac App Store.
The path:

1. Install Xcode on a Mac.
2. Run Apple's conversion tool from this folder:
   ```
   xcrun safari-web-extension-converter .
   ```
   This generates an Xcode project that wraps this extension in a minimal
   native app shell.
3. Build and run — Safari will let you enable the extension under
   **Settings → Extensions** (macOS) or in the Safari settings on iOS.
4. From there it follows the normal App Store submission process for the
   wrapper app.

This is the only legitimate way to get Shorts-level (not just whole-app)
blocking on iOS — see the earlier discussion on why native-app-level
blocking isn't possible on iOS.

## Known limitations

- YouTube changes its DOM structure periodically, which can silently break
  a selector. The generic fallback pass (matching any `/shorts/` link and
  hiding its containing card) exists specifically to reduce how often this
  happens, but expect occasional maintenance. The Autoplay toggle in
  particular has shipped under several different tag names across past
  redesigns — `AUTOPLAY_TOGGLE_SELECTOR` in `content.js` falls back to an
  `aria-label` match for this reason, but a future redesign could still
  need a selector update.
- `:has()` CSS selectors require a reasonably modern browser (Chrome 105+,
  Firefox 121+, Safari 15.4+). All are well past general availability as of
  2026, so this should be safe for the vast majority of users.
- Turning an individual category toggle off (e.g. "Shorts shelves"), or
  removing a Keyword, only stops *future* hiding for that category — it
  doesn't retroactively un-hide cards already hidden. The master on/off
  toggle at the top is the one that does a full un-hide; per-category
  toggles are scoped that way deliberately to keep the reveal logic
  simple for now. **Blocked Channels is the one exception**: `hideEl()`
  tags each hide with a reason (`"channel"` for this feature, a plain
  flag for everything else), so removing a channel entry can call
  `revealByReason("channel")` to un-hide exactly what that entry hid,
  without disturbing anything hidden for an unrelated reason — see the
  `revealByReason` comment in `content.js`. The same mechanism could
  extend to Keywords later; it just hasn't been wired up there yet.

## Publishing to the Chrome Web Store

- `PRIVACY.md` — privacy policy, covering the `storage`/host permissions
  and what Watch Stats reads, stores, and (occasionally, same-origin
  only) fetches. Link to this file's raw GitHub URL (or a GitHub Pages
  URL) in the dashboard's "Privacy policy" field.
- `STORE_LISTING.md` — draft title, summary, description, single-purpose
  statement, and permission justifications for the Developer Dashboard's
  listing and Privacy Practices tabs. **Also flags a checkbox that must
  be changed by hand in the dashboard** — "Does this item collect or use
  user data?" needs to go from No to Yes as of Watch Stats, since that's
  a dashboard-only setting this repo can't change for you.
- `focus-tube-v<manifest version>.zip` — packaged build (manifest +
  scripts + icons only) ready to upload as a new item/version.
  Regenerate after any further code change — it's gitignored, not
  tracked. Keep the version in the filename in sync with
  `manifest.json`'s `version` field.
- A popup footer disclaimer ("Unofficial · not affiliated with YouTube
  or Google") was added to reduce trademark-policy rejection risk.

Still needs a human before submitting:
- A paid ($5, one-time) Chrome Web Store developer account, if not
  already set up.
- The dashboard's data-usage checkbox change described above.
- Confirm GitHub Pages is actually live for the privacy policy URL
  (repo Settings → Pages → Deploy from branch → `main` → `/docs`), if
  using that fallback instead of the raw GitHub URL.
- ~~Fresh screenshots~~ Done — `store-assets/popup-blocking.png` and
  `popup-stats.png` replace the old single `popup.png`, captured live
  from the real extension with seeded demo data (see
  `store-assets/README.md`'s "Regenerating" section for how, including
  the Chrome-vs-Edge `--load-extension` policy gotcha on a managed
  machine). The three `youtube-*.png` screenshots were left as-is —
  the Shorts/Mixes/Autoplay blocking behavior they show didn't change
  this round, only the popup did.
- A quick manual check that Calm Mode's notification-badge/subscribe-
  button selectors still match current YouTube markup (see "Known
  limitations" above) before flipping it on by default for real users.

**3.8.1 release notes:** adds the auto-block-after-60%-watched feature
(channel + cross-channel name blocking, both self-expiring at midnight —
see the Blocked Channels section above) and fixes a name-matching gap
where a blocked name split across a squished handle (e.g. "Ravi Gupta"
inside "@raviguptacomedy") wasn't caught by the old plain-substring
check. `manifest.json` bumped 3.7.0 → 3.8.1, not 3.7.1 — **the dashboard
already had 3.8.0 published live that this repo's git history has no
record of** (no commit ever set `version` past 3.7.0), meaning a prior
release was zipped and uploaded straight from a locally-edited manifest
without committing that edit back. Uploads must strictly increase past
whatever's actually live on the dashboard, not just past this repo's
last commit — check the dashboard's current published version before
picking the next one, and commit the manifest bump this time so it
doesn't happen again. `store-assets/popup-blocking.png` was
regenerated to show the new toggle (see `store-assets/README.md`);
`focus-tube-v3.8.1.zip` is packaged and ready to upload.

**3.8.2 release notes:** purely a hide-animation change — `hideEl()`
(`content.js`) no longer flips `display:none` the instant something's
blocked; it now plays a brief shrink/lift/fade on the element plus a
light flash, multicolor twinkling sparkle stars, and a fairy-dust trail
(new `.focustube-poof`/`.focustube-poof-sparkles`/`.focustube-sparkle`/
`.focustube-dust` rules in `content.css`) before finishing the hide
~420ms later. No settings, toggles, or popup UI changed, and no new
permissions were added. **Store assets were deliberately NOT
regenerated this round** — `popup-blocking.png`, `popup-stats.png`, the
promo tiles, and the `youtube-*.png` screenshots all show static state,
and nothing static changed; the new effect is a transient animation a
still screenshot can't show anyway. `manifest.json` bumped 3.8.1 →
3.8.2 (confirmed 3.8.1 is what's actually live on the dashboard before
picking this number — see the 3.8.1 note above for why that check
matters). `focus-tube-v3.8.2.zip` is packaged and ready to upload.

**3.8.3 release notes:** brings a different flavor of magic to Calm
Mode's thumbnail blur/distort (`applyThumbnailBlur` in `content.js`) —
hovering a thumbnail to un-blur it, and moving off to let it re-blur,
now each pulse a soft warm glow around the thumbnail's edge (a new
`spawnThumbnailGlow` helper, new `.focustube-thumb-glow` rule in
`content.css`, pure `box-shadow`, no particles or moving parts), like
the card is briefly outlined by a spell, then fades — so the reveal
reads as a deliberate touch rather than a plain CSS filter snapping
on/off. Deliberately a separate, calmer effect from the 3.8.2 hide
animation's sparkle/dust burst rather than a reuse of it — this fires on
every hover across a whole grid of thumbnails, not once per blocked
video. `spawnSparkles()` itself is unchanged from 3.8.2.

Landed here after two discarded attempts, both reused/built during this
same release and swapped out on feedback before shipping: first, a
scaled-down reuse of the block "poof" sparkle/dust burst (too busy
repeated across a whole grid on every hover); then a diagonal shimmer
sweep (still too showy, and its first cut had a real bug worth noting —
sizing the effect's host off the `<img>` element's own
`getBoundingClientRect()` picked up `THUMBNAIL_DISTORT_TRANSFORM`
(`scale(1.16)` + skew), reporting a box bigger than, and skewed past,
the actual visible thumbnail; since the host is a separate
fixed-position element rather than a descendant of the thumbnail card,
nothing clipped it back down, so the effect visibly bled into
neighboring cards — confirmed worse still on YouTube's newer
`yt-thumbnail-view-model` cards, whose ancestor chain doesn't contain
any of the "known wrapper tag" guesses a first fix attempt checked for).
The eventual fix — sizing off the image's immediate `parentElement`
instead of any tag/class guess, confirmed by inspection to be a clean,
untransformed, aspect-ratio-locked box (exactly 500×281.25, a true 16:9,
vs. the img's own skewed ~621×357) on every layout checked — carried
forward into `spawnThumbnailGlow`, so the final glow effect is correctly
sized from the start. `manifest.json` bumped 3.8.2 → 3.8.3.

**3.8.4 release notes:** extends Calm Mode's thumbnail blur to the
end-of-video suggestion grid and in-video teaser card the YouTube
player draws over itself — previously left completely untouched, at
full clickbait intensity, while every other thumbnail on the page was
already blurred. Missed because these are built differently: rendered
by the player's own `ytp-*` chrome as plain `background-image` divs,
not `<img src="...ytimg.com/vi/...">` elements — so neither
`THUMBNAIL_IMG_SELECTOR` in `content.js` nor the `ytd-thumbnail
img`-family rules in `content.css` (both keyed off being an `<img>`)
ever matched them. First attempt at this (still in this same 3.8.4,
never separately released) only covered `.ytp-videowall-still-image`
and missed the actual fix — inspecting the live player's outerHTML
after that attempt visibly failed showed YouTube renders **three**
separate teaser/endscreen surfaces into the DOM, not one:
`.ytp-videowall-still-image` (the legacy endscreen wall),
`.ytp-modern-videowall-still-image` (the newer full-viewport grid,
gated by `.ytp-fullscreen-grid-active` on the player — the one actually
visible in the reported case), and `.ytp-ce-covering-image` (the small
single-video teaser card that pops up in a corner during the last ~15s
of playback, a wholly separate feature from the endscreen grid). All
three get the same desaturate/hue-rotate/blur filter (no skew/scale —
these divs lean on YouTube's own `background-size: cover` rather than
an `<img>` we control, and skewing risked revealing the edge of the
background instead of just warping it), with hover on each one's
containing link/card clearing the blur the same way hovering any other
thumbnail does. `manifest.json` bumped 3.8.3 → 3.8.4.

**3.8.5 release notes:** adds an "Auto-delete after 7 days" checkbox next
to the Keywords add box. A keyword added with it ticked carries an
`expiresAt` timestamp (reusing the same shape and the same
`isExpiredEntry`/`purgeExpiredAutoBlocks` purge pass in `content.js`
already used for the auto-block-after-watch feature's `blockedChannels`/
`blockedNames` lists) and self-removes 7 days later instead of blocking
forever; its chip shows the days remaining. Keyword entries added without
the checkbox stay plain strings exactly as before, so existing stored
keywords need no migration. `manifest.json` bumped 3.8.4 → 3.8.5.

**3.8.6 release notes:** adds a new "End-of-video suggestions" toggle
(default on) that removes the player's own end-of-video suggestion grid
and corner teaser card entirely, rather than just blurring them as Calm
Mode's 3.8.4 change did. Prompted by a report that a keyword/channel
block (e.g. a specific actor's name) had no effect on this panel — these
tiles render inside the raw `.ytp-*` player chrome, never reachable by
the feed-card keyword/channel-block passes (`getOuterVideoItemContainers`
only enumerates `ytd-*`/`yt-lockup-view-model`-family tags). Matching text
per tile would hit the same multi-layout fragility Calm Mode's blur fix
had to work around (`.html5-endscreen`, `.ytp-modern-videowall-still`,
`.ytp-ce-element` all coexist in the DOM — see the Calm Mode section
above), so this removes the whole panel outright instead — it also
settles the user's secondary ask to drop end-of-video suggestions
altogether. New `hideEndscreenSuggestions()` pass in `content.js`, gated
behind the new `blockEndscreenSuggestions` setting (defaults to `true`,
matching every other "What to block" toggle) and scoped to `surface ===
"watch"` only. `manifest.json` bumped 3.8.5 → 3.8.6.

**3.8.7 release notes:** adds two more "What to block" toggles, both
default on. "Explore more topics" removes the Home/Subscriptions chip
shelf suggesting other topics to browse — reuses the existing
`hideShelvesByHeading()` pass (the same one Shorts shelves already use),
matched on the exact heading text. "Continue watching" removes any video
card carrying a "resume where you left off" progress bar, wherever it
shows up — matched structurally via the
`ytd-thumbnail-overlay-resume-playback-renderer` element YouTube renders
into the thumbnail, the same "match by element, not text" approach
`GENERIC_SHORTS_LINK`/`MIX_LINK_SELECTOR` already use, rather than
scanning card text (which would've required guessing at a "you watched
X%" string that doesn't actually appear as text anywhere on the card).
Deliberately scoped to skip the History surface — hiding every
partially-watched video there would defeat the point of that page.
Also added `ytd-rich-section-renderer` to `CONTAINER_TAG_GUESSES` (the
set `findAndHideContainer()` climbs toward), since the "Explore more
topics" shelf — and other modern Home-feed sections like it — wraps in
that tag rather than any of the previously-recognized shelf tags.
`manifest.json` bumped 3.8.6 → 3.8.7.

**3.8.8 release notes:** the "rate us" button in the popup is now always
visible instead of sitting below every card where most users never
scrolled to it. It moved out of `<footer>` into its own `.rate-us-bar`,
a direct child of `<body>` with `position: sticky; bottom: 0` (inside the
footer, sticky could only stick within the footer's own box). It gets a
gold rotating border (a conic-gradient on `border-box` driven by an
`@property --rate-us-angle` animation) plus a pulsing gold glow, disabled
under `prefers-reduced-motion`. Gold is a deliberate exception to the
popup's grayscale palette, like the Watch Stats chart colors. Copy changed
to "Rate us & help Focus Tube reach more people". `manifest.json` bumped
3.8.7 → 3.8.8.

**3.8.10 release notes:** listing/ASO-only release, no code or behavior
changes. Reworded the store name and summary (`extName`/`extDescription`)
in `_locales/en`, `de`, and `ja` to lead with each market's main search
phrase ("Hide & Block YouTube Shorts", "ausblenden & blockieren",
"非表示・ブロック"), and added a partial `_locales/hi` (name, summary,
action title only — the popup falls back to English per key) so Hindi
Chrome users in India get a Hindi listing. `STORE_LISTING.md` now holds
per-language dashboard descriptions for en/de/ja/hi plus the ASO
rationale. After uploading, paste those descriptions into the
dashboard's per-language Store listing entries. `manifest.json` bumped
3.8.9 → 3.8.10. `focus-tube-v3.8.10.zip` is packaged and ready to upload.

**3.8.11 release notes:** fixes two popup layout bugs that only showed in
German and Japanese, found while capturing localized store screenshots.
The Blocked Channels/Keywords add row let a long button label
("Hinzufügen") push past the card edge, because the flex `<input>` kept
its default ~20-character minimum width (`min-width: 0` in `popup.css`).
The Watch Stats donut's center total ("3 h 55 min", "3時間55分")
overflowed the ring; `fitPieTotalToHole()` in `popup.js` now shrinks
it to fit. English is unaffected ("3h 55m" already fit). Adds
`store-assets/ja/` and `store-assets/de/` localized screenshots plus the
`store-assets/capture-localized.js` script that generates them.
`manifest.json` bumped 3.8.10 → 3.8.11.

**3.8.12 release notes:** localizes the full popup, name, and summary into
Indonesian (`id`), Malay (`ms`), Filipino (`fil`), Vietnamese (`vi`),
Thai (`th`), and Romanian (`ro`), each with its own suggested-keyword
lists and YouTube's category names in that language. `STORE_LISTING.md`
gets a dashboard description per new language and the ASO table now
covers Southeast Asia and Romania (Singapore, and most of Malaysia and the
Philippines, are served by `en`). Also fixes whole-word keyword matching
for non-English text: it used ASCII-only `\b`, so it never matched
around letters like "ș" or "ố", and never matched Thai or Japanese at all.
`matchesKeyword` in `content.js` now uses Unicode letter boundaries, and
falls back to substring matching for keywords in scripts written without
spaces (Thai, Lao, Myanmar, Khmer, Japanese, Chinese). `manifest.json`
bumped 3.8.11 → 3.8.12. Adds localized store screenshots for all six
languages (`store-assets/<lang>/`). `focus-tube-v3.8.12.zip` is packaged
and ready to upload.

**3.8.13 release notes:** localizes the full popup, name, and summary into
Portuguese (`pt_BR`, `pt_PT`), Spanish (`es`, which also serves Latin
America), French (`fr`), Russian (`ru`), Ukrainian (`uk`), Italian
(`it`), Korean (`ko`), Simplified and Traditional Chinese (`zh_CN`,
`zh_TW`), Turkish (`tr`), Polish (`pl`), and Dutch (`nl`), each with its
own suggested-keyword lists and YouTube's category names in that
language. `STORE_LISTING.md` gets a dashboard description per new
language and the ASO table covers the new markets. `i18n.js` now turns a
region-coded test override (`pt_BR`) into a BCP 47 tag (`pt-BR`) before
using it as the page `lang` and for date formatting, since
`toLocaleDateString("pt_BR")` throws. Adds localized store screenshots
for all thirteen (`store-assets/<lang>/`). `manifest.json` bumped
3.8.12 → 3.8.13.

Also in 3.8.13, for ASO: the Hindi popup is now fully translated (it
used to fall back to English), with Hindi store screenshots, so India's
Hindi-UI users see their language from listing to popup. A
listing-only Arabic locale (`ar`: name, summary, tooltip) and dashboard
description cover Saudi Arabia, Egypt and the Gulf. `STORE_LISTING.md`'s
off-listing section now lists the markets to watch in Analytics and
where to seed outside traffic in each new market.

**3.8.14 release notes:** fixes Shorts leaking through in UI languages where YouTube
translates the word itself (Japanese "ショート", Ukrainian "YouTube
Shorts"): the sidebar entry is now matched by its `/shorts/` link
rather than its label, the filter chip and shelf headings match the
label read off that sidebar entry plus a fallback list
(`SHORTS_LABELS` in `content.js`), and shelves holding nothing but
Shorts are hidden whole, which also removes topic-titled Shorts shelves
("Simple Dinner Recipes") that used to linger as empty headings. Every
non-English listing now has localized YouTube search/watch screenshots
(`store-assets/capture-youtube.js`), and Arabic gets its popup shots.

Also in 3.8.14: the popup has a small card, below the settings and above
"Rate us", linking to Tomato Potato, the same developer's expense-tracking
app on Google Play (`promoEyebrow`/`promoSub` in every popup locale; the
link carries `utm_source=focus_tube` so installs show up in Play Console).
It is popup-only, never injected into YouTube, and disclosed in the
listing description. `manifest.json` bumped 3.8.13 → 3.8.14.
`focus-tube-v3.8.14.zip` is packaged and ready to upload (older zips
removed).

**3.8.15 release notes:** catches up with YouTube's latest markup
changes, checked against the live site on 2026-12-02. "Continue watching" had
stopped working because YouTube's bundle no longer ships
`ytd-thumbnail-overlay-resume-playback-renderer`. The resume bar on
current cards is `yt-thumbnail-overlay-progress-bar-view-model`, which is
now matched along with the old tag and its `ytw-` variant. Blocked
channels now match by `@handle` on the newer `yt-lockup-view-model`
cards (channel pages, home, watch sidebar), whose channel link sits in
`yt-content-metadata-view-model`; before this, those cards only matched
by name. The end-of-video suggestion block now also removes the modern
grid's outer `.ytp-fullscreen-grid`, which used to leave its hover
overlay and expand button behind after the tiles were hidden. The
Autoplay pass no longer hides the up-next countdown's "Cancel autoplay"
button, which the `aria-label` fallback had started matching. Calm
Mode's CSS thumbnail rule also covers `yt-thumbnail-view-model`, and the
Shorts card lists include the new `ytm-shorts-lockup-view-model-v2`
wrapper.

Also in 3.8.15: Calm Mode broke clicking and hover on thumbnails.
YouTube now wraps the hover preview in `ytd-video-preview-loader`, which
anchors an invisible hit-box over the hovered thumbnail; Calm Mode hid
only the inner `ytd-video-preview`, so the empty box stayed on top,
swallowing clicks (only the title opened the video) and re-blurring the
thumbnail the moment it was hovered. The loader is now hidden too, as is
`animated-thumbnail-overlay-view-model`, the lockup cards' animated hover
preview, which played unblurred over the thumbnail. The un-blur now
listens on the thumbnail's link rather than the `<img>`, so badges and
overlays inside it no longer flip the blur back on, and its listeners do
nothing after Calm Mode is switched off. `manifest.json` bumped
3.8.14 → 3.8.15.
