"use strict";

const axios = require("axios");

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept: "application/json",
};

const BASE = "https://anikuro.ru";

// Senshi — resolved via anikuro.ru, keyed by AniList id, same anilistId
// already resolved once (from the MAL id) and shared with Flixcloud/
// AniKitty above — no extra lookup needed.
//
// The response's own source URLs are already anikuro.ru's own proxy
// paths (/api/v1/proxy/senshi?url=...) — pre-proxied/ready-to-play, same
// delivery pattern as AniKitty (kittyServers.js): no Referer/Origin
// handling needed client-side, anikuro.ru's proxy already attaches those
// itself.
const getSenshiServers = async (anilistId, episodeNumber) => {
    const senshiServers = [];
    if (!anilistId) return senshiServers;

    try {
        const { data } = await axios.get(
            `${BASE}/api/v1/sources/senshi/${anilistId}:${episodeNumber}`,
            { headers: HEADERS, timeout: 12000 }
        );

        if (!data?.ok || !Array.isArray(data?.data?.normalized)) return senshiServers;

        data.data.normalized.forEach((entry) => {
            const category = entry.variant === "dub" ? "dub" : "sub";
            const source = entry.sources?.[0];
            if (!source?.url) return;

            // Relative to anikuro.ru itself — its own reverse-proxy path,
            // not a real absolute stream URL.
            const url = source.url.startsWith("http") ? source.url : `${BASE}${source.url}`;

            senshiServers.push({
                category,
                serverName: "Senshi",
                url,
                preProxied: true, // anikuro.ru's own proxy already sets Referer/Origin (senshi.live)
            });
        });
    } catch {
        // best-effort, same as every other direct provider here — a
        // Senshi outage just means an empty senshiServers array
    }

    return senshiServers;
};

module.exports = { getSenshiServers };
