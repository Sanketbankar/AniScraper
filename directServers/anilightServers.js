"use strict";

const axios = require("axios");
const { SimpleCache } = require("../utils/simpleCache");

const ANILIGHT_BASE = "https://api.anilight.live";
const ANILIGHT_REFERER = "https://anilight.live/";
const ANILIGHT_TTL_MS = 2 * 60 * 1000;
const anilightCache = new SimpleCache(ANILIGHT_TTL_MS);

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept: "application/json, text/plain, */*",
    Referer: ANILIGHT_REFERER,
};

// anilight.live has its own dedicated proxy — NOT nekowatch's. Confirmed by
// direct testing that this differs per provider:
//   - misa   → /api/lb/misa/proxy?url=...   (its own load-balanced path)
//   - misora → /api/proxy?url=...           (generic path)
//   - light  → /api/proxy?url=...           (generic path)
// Anything not explicitly "misa" falls through to the generic path.
const buildProxyUrl = (providerId, rawUrl) => {
    const encoded = encodeURIComponent(rawUrl);
    if (providerId === "misa") {
        return `${ANILIGHT_BASE}/api/lb/misa/proxy?url=${encoded}`;
    }
    return `${ANILIGHT_BASE}/api/proxy?url=${encoded}`;
};

const ANILIGHT_PROVIDERS = ["misa", "misora", "light"];

const fetchAnilightProvider = async (providerId, anilistId, episodeNumber, category) => {
    const url = `${ANILIGHT_BASE}/api/sources?id=${anilistId}&epNum=${episodeNumber}&type=${category}&providerId=${providerId}`;
    try {
        const { data } = await axios.get(url, { headers: HEADERS, timeout: 12000 });
        if (!Array.isArray(data?.sources) || !data.sources.length) return [];

        // Track shape varies by provider — misa uses `url`, misora uses
        // `file`, light returns no tracks at all. Normalize to one field.
        const subtitles = (data.tracks || [])
            .map((t) => ({
                file: t.url || t.file || null,
                label: t.label || t.lang || "Subtitle",
                kind: "captions",
                default: !!t.default,
            }))
            .filter((t) => t.file);

        const introChapter = (data.chapters || []).find((c) => /intro|opening/i.test(c.title || ""));
        const outroChapter = (data.chapters || []).find((c) => /outro|ending/i.test(c.title || ""));

        return data.sources.map((src) => ({
            category,
            serverName: providerId.charAt(0).toUpperCase() + providerId.slice(1),
            url: buildProxyUrl(providerId, src.url),
            subtitles,
            intro: introChapter ? { start: introChapter.start, end: introChapter.end } : null,
            outro: outroChapter ? { start: outroChapter.start, end: outroChapter.end } : null,
            // Already anilight's own proxy — the frontend must NOT wrap
            // this again in nekowatch's buildProxiedHlsUrl.
            preProxied: true,
        }));
    } catch {
        return [];
    }
};

const _getAnilightServers = async (anilistId, episode) => {
    if (!anilistId) return { success: false, servers: [] };
    return anilightCache.getOrSet(`anilight:${anilistId}:${episode}`, () => fetchAnilightServers(anilistId, episode));
};

const fetchAnilightServers = async (anilistId, episode) => {
    const jobs = [];
    for (const providerId of ANILIGHT_PROVIDERS) {
        jobs.push(fetchAnilightProvider(providerId, anilistId, episode, "sub"));
        jobs.push(fetchAnilightProvider(providerId, anilistId, episode, "dub"));
    }

    const settled = await Promise.allSettled(jobs);
    const servers = settled.filter((r) => r.status === "fulfilled").flatMap((r) => r.value);

    return { success: true, servers };
};

module.exports = { getAnilightServers: _getAnilightServers };
