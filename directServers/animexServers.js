"use strict";

const axios = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const { getAnilistTitle } = require("../utils/anilist");
const { filterPlayable } = require("../utils/validateStream");
const { createRateLimitGuard } = require("../utils/rateLimitGuard");

const ANIMEX_SITE = "https://animex.one";
const ANIMEX_API = "https://pp.animex.one";

// Used when a /rest/api/sources response gives neither Origin nor
// Referer at all (hasn't been observed yet in confirmed examples — both
// so far gave one or the other — but every other provider in this
// codebase falls back to the site's own origin rather than sending no
// header at all, so this matches that convention).
const ANIMEX_FALLBACK_REFERER = `${ANIMEX_SITE}/`;

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
};

// Separate headers for the pp.animex.one API calls specifically —
// confirmed by direct testing: /rest/api/servers returns a 403 using
// the plain HEADERS above (no Referer/Origin at all), right after the
// page scrape against animex.one itself succeeds fine. A real browser
// loading animex.one's own watch page would have its JS call
// pp.animex.one with a Referer/Origin of animex.one automatically —
// our server-to-server request wasn't sending either, which reads
// exactly like a basic anti-hotlinking/CSRF check rejecting us for
// looking like a request that didn't come from their own site.
const API_HEADERS = {
    ...HEADERS,
    Referer: `${ANIMEX_SITE}/`,
    Origin: ANIMEX_SITE,
};

// animex.one's rate limit is severe — confirmed by direct testing:
// {"error":"too_many_requests","retry_after":1163} (~19 MINUTES). See
// utils/rateLimitGuard.js for why this needs an explicit check at all
// (axios never throws on this shape) and why it's worth backing off
// entirely once detected rather than continuing to hammer it.
const animexGuard = createRateLimitGuard("animex");

// ── STEP 0: find animex's own internal anime id ─────────────────────────
//
// animex.one's real API (/rest/api/servers, /rest/api/sources) is keyed
// by an internal id like "daemons-of-the-shadow-realm-tfs6s" — a slug
// with a short, effectively random-looking suffix that has no
// relationship to anilistId or MAL id. It's NOT derivable from anything
// AniScraper already has; it only exists embedded in animex's own watch
// page as `animeId: "..."`.
//
// What IS derivable (confirmed from one example) is animex's own
// human-facing watch-page URL:
//   /watch/{title-slugified}-{anilistId}-episode-{episodeNumber}
//   e.g. title "Daemons of the Shadow Realm", anilistId 195600 ->
//        /watch/daemons-of-the-shadow-realm-195600-episode-1
//
// So the approach is: build that guessed URL (it only needs to resolve
// to the RIGHT page — its own exact slug format doesn't have to be
// perfect, since we're not calling it as an API, just scraping the page
// it renders), fetch it, and pull the REAL internal animeId back out of
// the HTML.
//
// CONFIDENCE NOTE: the slugification rule below (lowercase, spaces and
// punctuation collapsed to single hyphens) is reverse-engineered from a
// single punctuation-free example. Titles with colons/apostrophes/
// ampersands etc. may not match animex's own slugging exactly — if a
// given anime's Mex servers never show up, this guessed URL 404ing is
// the first thing to check.
const slugifyTitle = (title) =>
    (title || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");

const ANIME_ID_PATTERN = /animeId\s*:\s*["']([^"']+)["']/;

// animeId->slug lookup is a full HTML page fetch (heavier than a plain
// API call) and the result is stable for the anime's entire run —
// cached generously, same 24h convention as utils/anilist.js's MAL id
// mapping.
const animexIdCache = new SimpleCache(24 * 60 * 60 * 1000);

const _fetchAnimexAnimeId = async (anilistId, episodeNumber, title) => {
    const slug = slugifyTitle(title);
    if (!slug) return { success: false, id: null };

    const pageUrl = `${ANIMEX_SITE}/watch/${slug}-${anilistId}-episode-${episodeNumber}`;

    try {
        const { data: html } = await axios.get(pageUrl, { headers: HEADERS, timeout: 10000 });
        const htmlStr = typeof html === "string" ? html : "";
        const match = ANIME_ID_PATTERN.exec(htmlStr);

        if (match) {
            console.info(`[animex] resolved animeId="${match[1]}" for anilistId=${anilistId} via ${pageUrl}`);
            return { success: true, id: match[1] };
        }

        // Page fetch succeeded (no exception below) but the regex found
        // nothing — this used to return null silently with zero log
        // output, making "wrong guessed URL", "right page but a
        // different animeId format than expected", and "genuinely no
        // animeId on this page" all look identical from the outside.
        // Distinguishing those now: does "animeId" appear ANYWHERE in
        // the html at all (case-insensitive, ignoring our exact regex's
        // quote/spacing assumptions)? If yes, the page is probably right
        // but our ANIME_ID_PATTERN doesn't match their actual formatting
        // — the loose match's surrounding snippet shows exactly what to
        // fix the regex against. If no, the guessed url likely resolved
        // to the wrong page entirely (or a generic 404/error page that
        // still returned HTTP 200), not a parsing problem.
        const looseIdx = htmlStr.search(/animeId/i);
        if (looseIdx === -1) {
            console.warn(`[animex] no "animeId" found anywhere in the page at all — ${pageUrl} (HTTP 200, ${htmlStr.length} bytes) likely isn't the right page for this anime`);
        } else {
            const snippet = htmlStr.slice(Math.max(0, looseIdx - 20), looseIdx + 80);
            console.warn(`[animex] found "animeId" text but the regex didn't match its exact format at ${pageUrl} — nearby text: ...${snippet}...`);
        }
        return { success: false, id: null };
    } catch (err) {
        console.warn(`[animex] page lookup failed for anilistId=${anilistId} (${pageUrl}):`, err?.response?.status ?? err.code ?? err.message);
        return { success: false, id: null };
    }
};

const getAnimexAnimeId = async (anilistId, episodeNumber, title) => {
    if (!anilistId || !title) return null;
    // Cache key is anilistId alone (not episode) — the same anime id
    // applies to every episode; episode 1's page is just as good a page
    // to scrape it from as any other, and reusing it across episodes
    // avoids re-fetching a whole HTML page per episode switch.
    const result = await animexIdCache.getOrSet(String(anilistId), () => _fetchAnimexAnimeId(anilistId, 1, title));
    return result?.id ?? null;
};

// ── STEP 1: discover which providers exist for this anime+episode ──────
const fetchProviderList = async (animeId, episodeNumber) => {
    try {
        const { data } = await axios.get(`${ANIMEX_API}/rest/api/servers`, {
            params: { id: animeId, epNum: episodeNumber },
            headers: API_HEADERS,
            timeout: 10000,
        });

        if (animexGuard.checkResponse(data, `provider list, animeId=${animeId}`)) {
            return { subProviders: [], dubProviders: [] };
        }

        return {
            subProviders: Array.isArray(data?.subProviders) ? data.subProviders : [],
            dubProviders: Array.isArray(data?.dubProviders) ? data.dubProviders : [],
        };
    } catch (err) {
        console.warn(`[animex] provider list failed for animeId=${animeId}:`, err?.response?.status ?? err.code ?? err.message);
        return { subProviders: [], dubProviders: [] };
    }
};

// ── STEP 2: resolve ONE provider — returns EVERY quality it has, not
//    just the first (same "don't drop renditions" fix as anikuroServers.js
//    /expandSources) ──────────────────────────────────────────────────
const mexName = (category) => (category === "dub" ? "Mex-Dub" : "Mex-Sub");

const resolveProvider = async (animeId, episodeNumber, category, providerId) => {
    try {
        const { data } = await axios.get(`${ANIMEX_API}/rest/api/sources`, {
            params: { id: animeId, epNum: episodeNumber, type: category, providerId },
            headers: API_HEADERS,
            timeout: 10000,
        });

        const sources = Array.isArray(data?.sources) ? data.sources.filter((s) => s?.url) : [];
        if (animexGuard.checkResponse(data, `sources, providerId=${providerId} (${category})`)) return [];
        if (sources.length === 0) return [];

        // Both confirmed examples give exactly one of Origin/Referer,
        // never both. Kept as SEPARATE fields (not collapsed into one
        // "referer") now that our own proxy (proxy/hlsProxy.js) accepts
        // both independently and sets whichever header the upstream CDN
        // actually asked for — collapsing Origin into Referer was only
        // ever a workaround for relying on someone else's proxy that had
        // no Origin parameter to begin with. Falls back to animex.one as
        // Referer if a response ever gives neither.
        const referer = data?.headers?.Referer || (!data?.headers?.Origin ? ANIMEX_FALLBACK_REFERER : undefined);
        const origin = data?.headers?.Origin || undefined;

        // Quality only gets appended to the name when THIS provider
        // actually returned more than one distinct quality (e.g. uwu's
        // 1080p/720p/360p) — a single-quality provider (most of them,
        // "auto") keeps the plain Mex-Sub/Mex-Dub name.
        const distinctQualities = new Set(sources.map((s) => s.quality).filter((q) => q && q !== "auto"));
        const shouldLabelQuality = distinctQualities.size > 1;

        return sources.map((s) => ({
            category,
            serverName: shouldLabelQuality ? `${mexName(category)} ${s.quality}` : mexName(category),
            url: s.url,
            referer,
            origin,
            preProxied: false,
            subtitles: [], // `tracks` is null in every confirmed animex response so far — nothing to map yet
        }));
    } catch (err) {
        console.warn(`[animex] ${providerId} (${category}) failed:`, err?.response?.status ?? err.code ?? err.message);
        return [];
    }
};

// ── Bulk resolve — discover, then resolve every provider in parallel,
//    merged into one Mex-Sub/Mex-Dub group (same shape as AniKuro's
//    Kuro-Sub/Kuro-Dub). filterPlayable drops anything whose url doesn't
//    actually serve a real m3u8 — a provider being LISTED as available
//    doesn't mean its stream is currently live. ─────────────────────────
// TEMPORARILY DISABLED — confirmed 403 on /rest/api/servers across many
// different anime, every single time, even after adding Referer/Origin
// headers matching animex.one's own site (which was the first
// reasonable guess and didn't fix it). Every page load was paying this
// group's full ~16s timeout budget for zero results, which was very
// likely contributing to the overall page feeling slower. Flip this
// back to `false` once the real cause of the 403 is confirmed — a
// direct comparison of a REAL browser's request (DevTools → right-click
// the request → Copy as cURL, while animex.one's own site is actually
// playing something) against what this file sends is the next concrete
// step, not another blind guess at headers.
// STAYS DISABLED — confirmed via a real browser's own request that
// pp.animex.one sits behind active Cloudflare bot protection: the
// working request carries a `cf_clearance` cookie, which only exists
// after a real browser solves a JS challenge, and the site was
// observed returning 429 even to the real browser. No header
// combination fixes this — a server-side axios call can't execute
// JavaScript to solve that challenge or obtain a valid cf_clearance on
// its own. The only real path forward is a headless browser (Puppeteer/
// Playwright) to solve the challenge and extract the cookie, which is a
// much heavier, slower, more fragile approach than anything else in
// this codebase, needs periodic re-solving as the cookie expires, and
// tends to break again whenever Cloudflare updates its detection. Not
// attempted here — a deliberate call to leave this disabled rather than
// take on that complexity, unless a future decision explicitly wants it.
const ANIMEX_DISABLED = true;

const resolveAllAnimexServers = async (anilistId, episodeNumber, title) => {
    if (!anilistId) return [];
    if (ANIMEX_DISABLED) return [];

    if (animexGuard.isLimited()) {
        if (animexGuard.shouldLogStillLimited()) console.warn(`[animex] still rate limited (${animexGuard.remainingSeconds()}s remaining) — skipping animex.one entirely for anilistId=${anilistId}`);
        return [];
    }

    const animeId = await getAnimexAnimeId(anilistId, episodeNumber, title);
    if (!animeId) return [];

    const { subProviders, dubProviders } = await fetchProviderList(animeId, episodeNumber);
    if (subProviders.length === 0 && dubProviders.length === 0) return [];

    const tasks = [
        ...subProviders.filter((p) => p?.id).map((p) => () => resolveProvider(animeId, episodeNumber, "sub", p.id)),
        ...dubProviders.filter((p) => p?.id).map((p) => () => resolveProvider(animeId, episodeNumber, "dub", p.id)),
    ];

    // Concurrency-limited instead of firing every provider at once —
    // this anime can have up to 8 sub + 5 dub = 13 providers, and
    // animex.one's own rate limit is severe (confirmed by direct
    // testing: a 429-equivalent with a ~19-MINUTE retry_after). Fanning
    // out 13 simultaneous requests per episode view, multiplied across
    // however many people are watching at once, is very plausibly what
    // trips that limit — this caps it at 4 in flight at a time instead,
    // same worker-pool shape as the frontend's own segment downloader.
    // Stops early (skips remaining tasks) the moment the circuit breaker
    // trips mid-run, rather than continuing to fire requests into a
    // lockout that just started.
    const CONCURRENCY = 4;
    const servers = [];
    let nextIndex = 0;

    const worker = async () => {
        while (nextIndex < tasks.length) {
            if (animexGuard.isLimited()) return; // tripped by another worker mid-run — stop immediately
            const task = tasks[nextIndex++];
            try {
                const result = await task();
                servers.push(...result);
            } catch {
                // individual provider failures are already logged inside resolveProvider
            }
        }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));

    // Different provider ids here can genuinely resolve to the exact
    // same underlying stream url (a couple of these providers are
    // effectively mirrors of each other) — expandSources() already
    // dedupes within ONE provider's own response, but this is the first
    // point where every provider's results sit in one combined list, so
    // it's the first point a cross-provider duplicate can actually be
    // caught. Without this, two entries with different display names
    // (e.g. "Mex-Sub 2" and "Mex-Sub 4") but an identical url would both
    // show as selected whenever either was picked, since the frontend's
    // active-server check compares by url, not by name.
    const seen = new Set();
    const deduped = servers.filter((s) => {
        const key = `${s.category}:${s.url}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });

    return filterPlayable(deduped);
};

module.exports = { resolveAllAnimexServers, getAnimexAnimeId, slugifyTitle };
