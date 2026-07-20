"use strict";

const axios = require("axios");
const { createRateLimitGuard } = require("../utils/rateLimitGuard");

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
};

// Defensive coverage, same reasoning as every other provider group —
// see utils/rateLimitGuard.js.
const flixGuard = createRateLimitGuard("flix");

// Flixcloud (reanime.to) — needs an AniList id (resolved from the MAL id
// the embed-servers scrape already has). Kept OUT of the embed servers
// array on purpose — these are full third-party players the frontend
// shows in its Direct tab alongside Nekowatch/AniKitty, not mixed in
// with MegaPlay/VidWish under Embed.
//
// Previously ran INSIDE episodeServers.js, awaited before the embed
// server list was returned — meaning the whole watch page sat waiting
// on reanime.to (up to a 12s timeout) even though the embed servers were
// ready long before that. Now called independently, in parallel with
// embed resolution, via directServers/resolveDirectServers.js.
const getFlixServers = async (anilistId, episodeNumber) => {
    const flixServers = [];
    if (!anilistId) return flixServers;

    if (flixGuard.isLimited()) {
        if (flixGuard.shouldLogStillLimited()) console.warn(`[flix] still rate limited (${flixGuard.remainingSeconds()}s remaining) — skipping reanime.to entirely for anilistId=${anilistId}`);
        return flixServers;
    }

    try {
        const { data } = await axios.get(
            `https://reanime.to/api/flix/${anilistId}/${episodeNumber}`,
            { headers: HEADERS, timeout: 12000 }
        );

        if (flixGuard.checkResponse(data, `anilistId=${anilistId}`)) return flixServers;

        if (data?.success && Array.isArray(data.servers)) {
            data.servers.forEach((s) => {
                if (!s.dataLink) return;

                // dataLink alone is just `?v=1`/`?v=2` — the extra params
                // reanime.to's own player adds at watch time (autoplay,
                // skip-intro/outro flags, a freshness timestamp) aren't in
                // the API response, so they're reconstructed here.
                const category = s.dataType === "dub" ? "dub" : "sub";

                const url = new URL(s.dataLink);
                url.searchParams.set("autoPlay", "true");
                url.searchParams.set("skI", "false");
                url.searchParams.set("skO", "false");
                url.searchParams.set("kuudere_ts", String(Date.now()));
                // CRITICAL: the same dataLink serves both audio tracks in
                // one file — without "a=1" it always plays the sub track
                // regardless of which category was requested. Confirmed
                // by direct testing (dub was silently playing sub audio).
                if (category === "dub") {
                    url.searchParams.set("a", "1");
                }

                // reanime.to genuinely returns multiple distinct streams
                // (different dataLink) under the same label per category —
                // e.g. two separate "HD-1" entries. Bare name here on
                // purpose (no prefix, no disambiguating suffix) — the
                // frontend handles disambiguation/renaming on its side.
                const serverName = s.serverName || "HD";

                flixServers.push({
                    category,
                    serverName,
                    url: url.toString(),
                });
            });
        }
    } catch (err) {
        console.warn(`[flix] anilistId=${anilistId} ep=${episodeNumber} failed:`, err?.response?.status ?? err.code ?? err.message);
    }

    // No playability validation here on purpose — Flix entries are full
    // third-party iframe player PAGES (isHls: false), not raw HLS
    // streams, and they're deliberately shown in the Direct tab
    // regardless. Wired in as soon as reanime.to responds; no extra
    // round-trip added on top.
    return flixServers;
};

module.exports = { getFlixServers };
