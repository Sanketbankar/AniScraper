"use strict";

const axios = require("axios");
const { filterPlayable } = require("../utils/validateStream");

const J4A_BASE = "https://api.just4anime.online";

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
    const { data } = await axios.get(`${J4A_BASE}/api/v1/meta/availability/${malId}/servers`, { timeout });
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
        });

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
        console.warn(`[just4anime] ${providerCode} (${category}) failed:`, err?.response?.status ?? err.code ?? err.message);
        return null;
    }
};

// Resolves every provider the discovery step found, both categories
// each provider actually supports, in parallel — same "try everything,
// keep only what actually returns a stream" resilience pattern as
// AniKitty (resolveAllKittyServers).
const resolveAllJust4AnimeServers = async (malId, episodeNumber) => {
    if (!malId) return [];

    const servers = await discoverJust4AnimeServers(malId);
    if (servers.length === 0) return [];

    const jobs = [];
    for (const server of servers) {
        if (!server?.code || !Array.isArray(server.types) || !server.hasEpisode) continue;

        const subType = bestSubType(server.types);
        if (subType) jobs.push(resolveJust4AnimeServer(malId, server.code, server.displayName, episodeNumber, subType, "sub"));

        if (server.types.includes("dub")) {
            jobs.push(resolveJust4AnimeServer(malId, server.code, server.displayName, episodeNumber, "dub", "dub"));
        }
    }

    const settled = await Promise.allSettled(jobs);
    const candidates = settled
        .filter((r) => r.status === "fulfilled" && r.value)
        .map((r) => r.value);

    // just4anime reporting a provider "returned a stream" only confirms
    // ITS OWN API call worked — the resulting URL can still be dead/
    // expired/blocked once actually fetched. Validated concurrently, not
    // one at a time.
    const results = await filterPlayable(candidates);

    console.log(`[just4anime] malId=${malId} ep=${episodeNumber}: ${results.length}/${jobs.length} providers returned a playable stream (${candidates.length} reported success)`);
    return results;
};

module.exports = { discoverJust4AnimeServers, resolveJust4AnimeServer, resolveAllJust4AnimeServers, bestSubType };
