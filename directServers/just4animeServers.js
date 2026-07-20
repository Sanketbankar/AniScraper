"use strict";

const axios = require("axios");
const { filterPlayable } = require("../utils/validateStream");
const { createRateLimitGuard } = require("../utils/rateLimitGuard");
const { httpAgent, httpsAgent } = require("../utils/httpAgents");

const J4A_BASE = "https://api.just4anime.online";

// See utils/rateLimitGuard.js and animexServers.js for the original
// confirmed case this pattern is built from. just4anime.online is
// completely separate infrastructure from anikuro.ru/animex.one, so its
// own guard is tracked independently — if this one trips, it has
// nothing to do with whether those two are also currently limited.
const j4aGuard = createRateLimitGuard("just4anime");

// Discovery step — confirmed URL: /api/v1/meta/availability/{malId}/servers.
// Returns which of just4anime's providers actually have this anime
// cached/available right now, each with a `types` array (sub/h-sub/dub/
// embed) saying what categories that specific provider supports.
//
// One retry on failure (shorter timeout than the first attempt) — a
// plain ECONNABORTED here is often just a brief network hiccup on
// their end, not a real outage, and giving up on the very first miss
// was throwing away otherwise-recoverable results. Only adds latency
// in the failure case; the common case (succeeds first try) is
// unchanged.
const fetchDiscovery = async (malId, timeout) => {
    const { data } = await axios.get(`${J4A_BASE}/api/v1/meta/availability/${malId}/servers`, { timeout, httpAgent, httpsAgent });
    if (j4aGuard.checkResponse(data, `discovery, malId=${malId}`)) return [];
    if (!data?.success) return [];
    return Array.isArray(data?.data?.servers) ? data.data.servers : [];
};

const discoverJust4AnimeServers = async (malId) => {
    try {
        return await fetchDiscovery(malId, 4500);
    } catch (err) {
        console.warn(`[just4anime] discovery failed for malId=${malId}, retrying once:`, err?.response?.status ?? err.code ?? err.message);
        try {
            return await fetchDiscovery(malId, 3000);
        } catch (err2) {
            console.warn(`[just4anime] discovery retry also failed for malId=${malId}:`, err2?.response?.status ?? err2.code ?? err2.message);
            return [];
        }
    }
};

// just4anime.online — keyed by MAL ID directly (confirmed: malId:21 in a
// sample response is One Piece's real MAL id), a multi-provider
// aggregator (aoi/echo/jin/kai/mai/ryuk/sai/sen/zeke seen so far).
//
// Each provider advertises which categories it supports via a `types`
// array from the discovery endpoint (e.g. ["sub","dub"], ["h-sub"],
// ["sub","h-sub","dub","embed"]). The actual sources call uses
// `type=sub` / `type=dub` / `type=hsub` (no hyphen, unlike the
// discovery response's "h-sub"). "h-sub" is treated as a fallback for
// the sub category — used only when a provider doesn't expose a plain
// "sub" alongside it.
const bestSubType = (types) => {
    if (types.includes("sub")) return "sub";
    if (types.includes("h-sub")) return "hsub";
    return null;
};

// Resolves ONE provider's stream(s) for one category. `episodeNumber`
// is the plain episode number (matches `num=` in the confirmed
// examples) — not the provider-specific episodeId string the discovery
// response also includes, which is a different (and not obviously
// interchangeable) identifier some providers use internally.
const resolveJust4AnimeServer = async (malId, providerCode, displayName, episodeNumber, type, category) => {
    try {
        const { data } = await axios.get(`${J4A_BASE}/api/v1/meta/sources/${malId}`, {
            params: { provider: providerCode, num: episodeNumber, type },
            timeout: 4500,
            httpAgent,
            httpsAgent,
        });

        if (j4aGuard.checkResponse(data, `sources, provider=${providerCode} (${category}), malId=${malId}`)) return null;
        if (!data?.success) return null;
        const source = data?.data?.sources?.[0];
        if (!source?.url) return null;

        return {
            category,
            serverName: displayName || providerCode,
            url: source.url,
            preProxied: true, // cors.just4anime.online proxy already applied — do NOT re-wrap in buildProxiedHlsUrl
            subtitles: Array.isArray(data.data.subtitles)
                ? data.data.subtitles
                    .filter((s) => s.url)
                    .map((s) => ({ file: s.url, label: s.lang || s.language || "English", kind: "captions" }))
                : [],
        };
    } catch (err) {
        return { error: String(err?.response?.status ?? err.code ?? err.message) };
    }
};

// Resolves every provider the discovery step found, both categories
// each provider actually supports, in parallel — same "try everything,
// keep only what actually returns a stream" resilience pattern as
// AniKitty (resolveAllKittyServers).
const resolveAllJust4AnimeServers = async (malId, episodeNumber) => {
    if (!malId) return [];

    if (j4aGuard.isLimited()) {
        if (j4aGuard.shouldLogStillLimited()) console.warn(`[just4anime] still rate limited (${j4aGuard.remainingSeconds()}s remaining) — skipping just4anime.online entirely for malId=${malId}`);
        return [];
    }

    const servers = await discoverJust4AnimeServers(malId);
    if (servers.length === 0) return [];

    const tasks = [];
    for (const server of servers) {
        if (!server?.code || !Array.isArray(server.types) || !server.hasEpisode) continue;

        const subType = bestSubType(server.types);
        if (subType) tasks.push(() => resolveJust4AnimeServer(malId, server.code, server.displayName, episodeNumber, subType, "sub"));

        if (server.types.includes("dub")) {
            tasks.push(() => resolveJust4AnimeServer(malId, server.code, server.displayName, episodeNumber, "dub", "dub"));
        }
    }

    // Concurrency-limited instead of firing every provider at once — up
    // to 9 providers x 2 categories = 18 simultaneous requests per
    // episode view was very plausibly what tripped just4anime's own
    // rate limit in the first place, same reasoning as animex's fix.
    // Stops early the moment the circuit breaker trips mid-run.
    const CONCURRENCY = 4;
    const candidates = [];
    const failureCounts = {};
    let nextIndex = 0;

    const worker = async () => {
        while (nextIndex < tasks.length) {
            if (j4aGuard.isLimited()) return; // tripped by another worker mid-run — stop immediately
            const task = tasks[nextIndex++];
            const result = await task();
            if (result?.error) {
                failureCounts[result.error] = (failureCounts[result.error] || 0) + 1;
            } else if (result) {
                candidates.push(result);
            }
        }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));

    // just4anime reporting a provider "returned a stream" only confirms
    // ITS OWN API call worked — the resulting URL can still be dead/
    // expired/blocked once actually fetched. Validated concurrently, not
    // one at a time.
    const results = await filterPlayable(candidates);

    // Failure counts folded into the existing summary line instead of
    // their own console.warn per provider — up to 18 requests per
    // episode view previously meant up to 18 separate log lines here.
    const failureSummary = Object.entries(failureCounts).map(([reason, count]) => `${reason}x${count}`).join(", ");
    console.log(`[just4anime] malId=${malId} ep=${episodeNumber}: ${results.length}/${tasks.length} playable (${candidates.length} reported success)${failureSummary ? ` — failures: ${failureSummary}` : ""}`);
    return results;
};

module.exports = { discoverJust4AnimeServers, resolveJust4AnimeServer, resolveAllJust4AnimeServers, bestSubType };
