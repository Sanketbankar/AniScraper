"use strict";

const { SimpleCache } = require("../utils/simpleCache");
const { getAnilistIdFromMal } = require("../utils/anilist");
const { getFlixServers } = require("./flixServers");
const { resolveAllKittyServers } = require("./kittyServers");
const { getSenshiServers } = require("./senshiServers");
const { getAnikuroServers } = require("./anikuroServers");
const { resolveAllJust4AnimeServers } = require("./just4animeServers");
const { getAnilightServers } = require("./anilightServers");
const getEpisodeServers = require("../episodeServers/episodeServers");

// Direct servers (Flixcloud/AniKitty/Senshi/just4anime) used to be
// resolved INSIDE episodeServers.js, awaited sequentially before the
// embed server list — which doesn't need any of this — could even be
// returned. That meant the whole watch page sat waiting on reanime.to +
// AniKitty (each with their own ~12s timeouts) just to show the Embed tab.
//
// This module resolves them completely independently: it's exposed via
// its own /api/episode/direct-servers endpoint, which the frontend calls
// in parallel with /api/episode/sources (embed) instead of nesting one
// inside the other — same pattern already used for Nekowatch (hlsServers).
//
// Extended from 3 to 6 minutes — this directly cuts how often the full
// provider fan-out (Kitty's 12 external calls, just4anime's 18, etc.)
// gets re-triggered for the same popular anime/episode by different
// users, which is the actual unit Vercel bills as Observability Events
// (every external API call counts as its own event, confirmed via
// Vercel's own docs — not primarily about console.log volume, which
// was the wrong mental model this was originally sized against).
// Capped here, not longer: Kitty's own signed URLs expire in ~10
// minutes upstream (see kittyServers.js) — this cache holds the
// already-resolved results including those URLs, so it can't safely
// outlive that without risking a stale, dead link being served from
// cache. 6 minutes keeps real margin below that ceiling.
const directServersCache = new SimpleCache(6 * 60 * 1000);

// animex.one/Mex REMOVED from this orchestration entirely (was here
// before this comment) — confirmed via direct testing that
// pp.animex.one sits behind Cloudflare bot protection requiring a
// JS-challenge-solved cf_clearance cookie, which a server-side axios
// call fundamentally cannot obtain. Not a "wrong header" problem, not
// fixable the way everything else in this file is. animexServers.js
// itself is left in the repo (fully working animeId-discovery logic,
// well worth keeping if a future headless-browser-based resolver is
// ever built) but is no longer imported or called from here.

// Flixcloud and AniKitty are "nice to have" extras, not required for
// playback (Embed always works without them) — so neither is allowed to
// hold up the response for longer than this, no matter how slow
// reanime.to or AniKitty are being. A timeout here just means an empty
// array for that source this time, not a failed request.
//
// Includes room for the validation pass (filterPlayable, ~4s) that now
// runs AFTER resolution finishes, not alongside it — a sequential
// addition on top of however long resolving the candidates itself took.
const DIRECT_BUDGET_MS = 12000;

// just4anime fans out to up to 9 providers (sub+dub = up to 18 requests)
// — meaningfully heavier than the others. Discovery and the provider
// jobs run SEQUENTIALLY inside resolveAllJust4AnimeServers (discovery
// first, then the provider jobs, then validation), so the worst case is
// roughly the sum of all three stages, not just one of them. Discovery
// itself now retries once on failure (up to ~7500ms: 4500ms initial +
// 3000ms retry), and validation (filterPlayable) adds another ~4s on
// top after the provider stage resolves — this budget must stay
// comfortably above all three combined, or either the discovery retry
// or the validation pass gets cut off before it can actually help.
const JUST4ANIME_BUDGET_MS = 16000;

// anilight fans out to 3 providers x 2 categories = 6 requests, each
// with its own 12s per-request timeout inside anilightServers.js —
// comfortably covered by the same budget just4anime uses.
const ANILIGHT_BUDGET_MS = 16000;

const withTimeout = (promise, ms, fallback) => {
    let timer;
    const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
};

// Best-effort human-readable title from the URL slug (e.g.
// "one-piece" -> "One Piece") — used only as a fallback hint for
// AniKitty's `title` query param; the actual lookup key is anilistId.
const slugToTitle = (slug) =>
    (slug || "")
        .split("-")
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");

// Empty-shape helper — every early-return/only-branch below returns this
// same shape with just one group possibly populated, so this keeps that
// consistent instead of retyping all six keys everywhere.
const emptyGroups = (overrides = {}) => ({
    flixServers: [],
    kittyServers: [],
    senshiServers: [],
    just4animeServers: [],
    anikuroServers: [],
    anilightServers: [],
    ...overrides,
});

const _getDirectServers = async (animeEpisodeId, only = null) => {
    try {
        if (!animeEpisodeId || typeof animeEpisodeId !== "string") {
            return { success: false, message: "animeEpisodeId is required" };
        }

        const match = animeEpisodeId.match(/^(.+)\/ep-(\d+)$/);
        if (!match) {
            return { success: false, message: "Invalid format. Expected: anime-slug/ep-{number}" };
        }
        const [, animeId, episodeNumber] = match;

        // Reuses episodeServers.js's own 15-min cache. Since the frontend
        // fires this endpoint alongside (not after) the embed servers
        // request, this is almost always an instant cache hit — not a
        // second scrape of anikototv.to.
        const embedResult = await getEpisodeServers(animeEpisodeId);
        const malId = embedResult?.data?.malId;
        if (!malId) return { success: true, data: emptyGroups() };

        let anilistId = null;
        try {
            anilistId = await getAnilistIdFromMal(malId);
        } catch {
            // best-effort
        }
        if (!anilistId) return { success: true, data: emptyGroups() };

        // `only`: resolves just ONE provider group instead of all six.
        // Used for the watch page's own SSR load (only=flix — one clean
        // API call, resolves quickly) AND by the client-side fetch for
        // each of the others, called as SEPARATE requests instead of one
        // bundled one — so a fast group can display the moment IT
        // resolves, instead of waiting on a slower one (just4anime) to
        // also finish. Same per-group budget either way — this only
        // changes how many providers a single call waits on, not how
        // long any individual one gets.
        if (only === "flix") {
            const flixServers = await withTimeout(getFlixServers(anilistId, episodeNumber), DIRECT_BUDGET_MS, []);
            return { success: true, data: emptyGroups({ flixServers }) };
        }
        if (only === "kitty") {
            const kittyServers = await withTimeout(
                resolveAllKittyServers(anilistId, episodeNumber, slugToTitle(animeId)),
                DIRECT_BUDGET_MS,
                []
            );
            return { success: true, data: emptyGroups({ kittyServers }) };
        }
        if (only === "senshi") {
            const senshiServers = await withTimeout(getSenshiServers(anilistId, episodeNumber), DIRECT_BUDGET_MS, []);
            return { success: true, data: emptyGroups({ senshiServers }) };
        }
        if (only === "just4anime") {
            const just4animeServers = await withTimeout(resolveAllJust4AnimeServers(malId, episodeNumber), JUST4ANIME_BUDGET_MS, []);
            return { success: true, data: emptyGroups({ just4animeServers }) };
        }
        if (only === "anikuro") {
            const anikuroServers = await withTimeout(getAnikuroServers(anilistId, episodeNumber), DIRECT_BUDGET_MS, []);
            return { success: true, data: emptyGroups({ anikuroServers }) };
        }
        if (only === "anilight") {
            const anilightServers = await withTimeout(getAnilightServers(anilistId, episodeNumber), ANILIGHT_BUDGET_MS, []);
            return { success: true, data: emptyGroups({ anilightServers }) };
        }

        // Flixcloud, AniKitty, Senshi, just4anime, and AniKuro resolved
        // CONCURRENTLY (not one after another), each capped at its own
        // budget independently — so the worst case here is max(flix,
        // kitty, senshi, just4anime, anikuro, anilight), not their sum.
        // Only used as a fallback for callers that still want everything
        // in one request — the frontend itself no longer calls this shape.
        const [flixServers, kittyServers, senshiServers, just4animeServers, anikuroServers, anilightServers] = await Promise.all([
            withTimeout(getFlixServers(anilistId, episodeNumber), DIRECT_BUDGET_MS, []),
            withTimeout(
                resolveAllKittyServers(anilistId, episodeNumber, slugToTitle(animeId)),
                DIRECT_BUDGET_MS,
                []
            ),
            withTimeout(getSenshiServers(anilistId, episodeNumber), DIRECT_BUDGET_MS, []),
            withTimeout(resolveAllJust4AnimeServers(malId, episodeNumber), JUST4ANIME_BUDGET_MS, []),
            withTimeout(getAnikuroServers(anilistId, episodeNumber), DIRECT_BUDGET_MS, []),
            withTimeout(getAnilightServers(anilistId, episodeNumber), ANILIGHT_BUDGET_MS, []),
        ]);

        return { success: true, data: { flixServers, kittyServers, senshiServers, just4animeServers, anikuroServers, anilightServers } };
    } catch (err) {
        return { success: false, message: err.message };
    }
};

const getDirectServers = (animeEpisodeId, only = null) => {
    // Separate cache key per provider group (and for the full-bundle
    // shape) — each is a different response shape for the same episode,
    // so they can't share a cache entry.
    const cacheKey = only ? `${animeEpisodeId}:${only}-only` : animeEpisodeId;
    return directServersCache.getOrSet(
        cacheKey,
        () => _getDirectServers(animeEpisodeId, only),
        // A result where every array is empty usually means malId or
        // anilistId resolution failed upstream (a single missing/failed
        // lookup cascades into every group coming back empty at once) —
        // retry that soon rather than getting stuck on a transient miss
        // for the full 6 minutes a genuine result (some providers
        // succeeded, some didn't — normal, reflects real upstream
        // availability) is worth caching for.
        (value) => {
            const d = value?.data;
            const allEmpty = d
                && !d.flixServers?.length
                && !d.kittyServers?.length
                && !d.senshiServers?.length
                && !d.just4animeServers?.length
                && !d.anikuroServers?.length
                && !d.anilightServers?.length;
            return allEmpty ? 20000 : (6 * 60 * 1000);
        }
    );
};

module.exports = getDirectServers;
