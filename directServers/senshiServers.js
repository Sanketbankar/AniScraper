"use strict";

const axios = require("axios");
const { filterPlayable } = require("../utils/validateStream");

const SENSHI_BASE = "https://anikuro.ru";

// Senshi (anikuro.ru) — keyed by AniList ID (confirmed: a sample id like
// 208044 resolves to a real AniList anime, not a MAL id), episode number
// joined with a colon: `{anilistId}:{episodeNumber}`.
//
// The `url` field in the response is a RELATIVE path
// (`/api/v1/proxy/senshi?url=...`) — anikuro.ru's own proxy, which
// already applies the correct upstream referer/origin server-side, same
// idea as AniKitty's own `/api/kitty/hls` proxy. Just needs the base
// URL prefixed to become directly playable — preProxied, same as Kitty.
const getSenshiServers = async (anilistId, episodeNumber) => {
    const servers = [];
    if (!anilistId) return servers;

    try {
        const { data } = await axios.get(
            `${SENSHI_BASE}/api/v1/sources/senshi/${anilistId}:${episodeNumber}`,
            { timeout: 12000 }
        );

        if (!data?.ok) return servers;
        const raw = data?.data?.raw;

        for (const category of ["sub", "dub"]) {
            const entry = raw?.[category];
            const source = entry?.sources?.[0];
            if (!source?.url) continue;

            // Subtitles come back in the SAME response as the stream
            // itself (entry.subtitles, alongside entry.sources) — no
            // separate request needed to get these.
            const subtitles = Array.isArray(entry?.subtitles)
                ? entry.subtitles
                    .filter((s) => s.url || s.file)
                    .map((s) => ({
                        file: s.url || s.file,
                        label: s.lang || s.language || "English",
                        kind: "captions",
                        default: !!s.default,
                    }))
                : [];

            servers.push({
                category,
                serverName: "Senshi",
                // Relative path from the API -> absolute, playable URL.
                url: source.url.startsWith("http") ? source.url : `${SENSHI_BASE}${source.url}`,
                preProxied: true, // anikuro.ru's own proxy already handles referer/origin — do NOT re-wrap in buildProxiedHlsUrl
                subtitles,
            });
        }
    } catch (err) {
        console.warn(`[senshi] anilistId=${anilistId} ep=${episodeNumber} failed:`, err?.response?.status ?? err.code ?? err.message);
    }

    return filterPlayable(servers);
};

module.exports = { getSenshiServers };
