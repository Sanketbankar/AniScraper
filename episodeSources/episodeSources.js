"use strict";

/**
 * episodeSources.js
 *
 * Resolves stream sources for any anime episode server.
 * - Fetches all servers from the local /api/episode/servers endpoint
 * - Resolves linkId → embed URL by hitting mirrors directly (with fallback)
 * - Supports unlimited dynamic categories (sub, dub, raw, hsub, multi, etc.)
 * - Returns ALL servers so the frontend can display every available option
 */

const axios = require("axios");

// ─────────────────────────────────────────────────────────────────────────────
// Configuration
// ─────────────────────────────────────────────────────────────────────────────

const LOCAL_PORT = process.env.PORT || 3000;

const MIRROR_POOL = [
    "https://anikototv.to",
    "https://hianimez.org",
    "https://anikoto.cz",
    "https://anikoto.me",
    "https://anikoto.net",
    "https://anikototv.se",
    "https://anisuge.tv",
    "https://animesogo.to",
    "https://anixtv.me",
    "https://animixplay.cz",
    "https://9animez.org",
];

const USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
];

const TTL = {
    SERVERS: 5 * 60 * 1000,  // 5 min
    SOURCES: 3 * 60 * 1000,  // 3 min
};

// ─────────────────────────────────────────────────────────────────────────────
// State
// ─────────────────────────────────────────────────────────────────────────────

let activeMirrorIndex = 0;

const cache = {
    servers: new Map(),
    sources: new Map(),
};

// ─────────────────────────────────────────────────────────────────────────────
// Utilities
// ─────────────────────────────────────────────────────────────────────────────

const randomUA = () =>
    USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];

const cacheGet = (store, key) => {
    const entry = store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) { store.delete(key); return null; }
    return entry.data;
};

const cacheSet = (store, key, data, ttl) =>
    store.set(key, { data, expiresAt: Date.now() + ttl });

/**
 * Flattens { category: [server, ...] } into a single array with category injected.
 * Works with any category names — not limited to sub/dub/raw.
 */
const flattenServers = (serversMap) => {
    const flat = [];

    for (const [category, entries] of Object.entries(serversMap)) {

        // Only keep sub and dub
        // if (!["sub", "dub"].includes(category.toLowerCase())) {
        //     continue;
        // }

        if (!Array.isArray(entries)) continue;

        for (const entry of entries) {
            flat.push({
                category,
                serverName: entry.serverName ?? null,
                linkId: entry.linkId ?? null,
                serverId: entry.serverId ?? null,
                epId: entry.meta?.epId ?? null,
                cmId: entry.meta?.cmId ?? null,
                svId: entry.meta?.svId ?? null,
            });
        }
    }

    return flat;
};

// ─────────────────────────────────────────────────────────────────────────────
// CDN detection & headers
// ─────────────────────────────────────────────────────────────────────────────

const getCdnFamily = (streamUrl) => {
    const host = new URL(streamUrl).hostname;
    if (host.includes("vidwish") || host.includes("vidcloud")) return "vidwish";
    if (host.includes("megaplay")) return "megaplay";
    return "generic";
};

const embedPageHeaders = (streamPageUrl) => {
    if (getCdnFamily(streamPageUrl) === "vidwish") {
        return {
            "User-Agent": randomUA(),
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
            "Accept-Language": "en-US,en;q=0.9",
            "Cache-Control": "max-age=0",
            "Referer": `${streamPageUrl}?autostart=true`,
            "Sec-Fetch-Dest": "iframe",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Site": "same-origin",
            "Sec-Fetch-Storage-Access": "active",
            "Upgrade-Insecure-Requests": "1",
        };
    }
    return {
        "User-Agent": randomUA(),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Referer": `${MIRROR_POOL[activeMirrorIndex]}/`,
    };
};

const sourcesApiHeaders = (streamPageUrl) => {
    const url = new URL(streamPageUrl);

    return {
        "User-Agent": randomUA(),
        "Accept": "application/json, text/plain, */*",
        "X-Requested-With": "XMLHttpRequest",
        "Referer": `${streamPageUrl}?autostart=true`,
        "Origin": url.origin,
        "Host": url.host,
    };
};

// ─────────────────────────────────────────────────────────────────────────────
// HTTP
// ─────────────────────────────────────────────────────────────────────────────

const httpGet = (url, headers = {}, timeout = 12000) =>
    axios.get(url, { headers, timeout, maxRedirects: 5 });

/**
 * Tries every mirror until one succeeds.
 * Promotes the successful mirror as active for future requests.
 */
const fetchWithMirrorFallback = async (urlBuilder, headersBuilder, label, timeout = 20000) => {
    const errors = [];
    const total = MIRROR_POOL.length;

    for (let i = 0; i < total; i++) {
        const idx = (activeMirrorIndex + i) % total;
        const mirror = MIRROR_POOL[idx];
        const url = urlBuilder(mirror);
        const hdrs = headersBuilder(mirror);

        try {
            console.log(`[mirror:${idx}] ${label} → ${url}`);
            const res = await httpGet(url, hdrs, timeout);

            if (activeMirrorIndex !== idx) {
                console.log(`[mirror] promoted ${mirror} (idx ${idx}) as active`);
                activeMirrorIndex = idx;
            }
            return { res, mirror };
        } catch (err) {
            const status = err?.response?.status ?? err.code ?? "timeout";
            console.warn(`[mirror:${idx}] ${status} — ${url}`);
            errors.push(`[${idx}] ${status}`);
        }
    }

    throw new Error(`All ${total} mirrors failed for "${label}": ${errors.join(", ")}`);
};

// ─────────────────────────────────────────────────────────────────────────────
// Step 1 — Fetch all servers via local endpoint
// ─────────────────────────────────────────────────────────────────────────────

// const fetchAllServers = async (animeEpisodeId) => {
//     const cacheKey = `servers:${animeEpisodeId}`;
//     const cached = cacheGet(cache.servers, cacheKey);
//     if (cached) { console.log("[cache] servers hit:", cacheKey); return cached; }

//     const url = `http://localhost:${LOCAL_PORT}/api/episode/servers?animeEpisodeId=${encodeURIComponent(animeEpisodeId)}`;
//     console.log("[fetchAllServers]", url);

//     let data;
//     try {
//         ({ data } = await httpGet(url, {}, 15000));
//     } catch (err) {
//         throw new Error(`Local servers endpoint unreachable: ${err.message}`);
//     }

//     console.log("[fetchAllServers] response:", JSON.stringify(data).slice(0, 300));

//     const serversMap = data?.data?.servers;
//     if (!serversMap || typeof serversMap !== "object" || Array.isArray(serversMap))
//         throw new Error(`Unexpected servers response: ${JSON.stringify(data).slice(0, 200)}`);

//     cacheSet(cache.servers, cacheKey, serversMap, TTL.SERVERS);
//     return serversMap;
// };


const getEpisodeServers = require("../episodeServers/episodeServers");

const fetchAllServers = async (animeEpisodeId) => {
    const cacheKey = `servers:${animeEpisodeId}`;
    const cached = cacheGet(cache.servers, cacheKey);
    if (cached) { console.log("[cache] servers hit:", cacheKey); return cached; }

    console.log("[fetchAllServers] calling getEpisodeServers directly:", animeEpisodeId);

    const data = await getEpisodeServers(animeEpisodeId);

    const serversMap = data?.data?.servers;
    if (!serversMap || typeof serversMap !== "object" || Array.isArray(serversMap))
        throw new Error(`Unexpected servers response: ${JSON.stringify(data).slice(0, 200)}`);

    cacheSet(cache.servers, cacheKey, serversMap, TTL.SERVERS);
    return serversMap;
};

// ─────────────────────────────────────────────────────────────────────────────
// Step 2 — Resolve linkId → embed page URL via mirror fallback
//
// Hits /ajax/server?get={linkId} directly on each mirror with full browser
// headers to pass Cloudflare. Uses a longer timeout since CF can be slow.
// ─────────────────────────────────────────────────────────────────────────────

const resolveLinkId = async (linkId, animeEpisodeId) => {
    const { res } = await fetchWithMirrorFallback(
        (mirror) => `${mirror}/ajax/server?get=${linkId}`,
        (mirror) => ({
            "User-Agent": randomUA(),
            "Accept": "application/json, text/javascript, */*; q=0.01",
            "X-Requested-With": "XMLHttpRequest",
            "Referer": `${mirror}/watch/${animeEpisodeId}`,
            "Origin": mirror,
            "Sec-Fetch-Site": "same-origin",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Dest": "empty",
        }),
        "resolveLinkId",
        20000,
    );

    const result = res.data?.result ?? res.data;
    if (!result?.url) throw new Error(`No URL in resolve response: ${JSON.stringify(res.data).slice(0, 200)}`);
    return result;
};

// ─────────────────────────────────────────────────────────────────────────────
// Step 3 — Fetch embed page and extract player metadata
// ─────────────────────────────────────────────────────────────────────────────

const fetchEmbedMeta = async (streamPageUrl) => {
    try {
        const headers = embedPageHeaders(streamPageUrl);

        const { data: html } = await httpGet(
            `${streamPageUrl}?autostart=true`,
            headers,
            15000
        );

        const meta = {
            fileId: html.match(/data-id="(\d+)"/)?.[1] ?? null,
            realId: html.match(/data-realid="(\d+)"/)?.[1] ?? null,
            mediaId: html.match(/data-mediaid="(\d+)"/)?.[1] ?? null,
            cid: html.match(/cid:\s*'([^']+)'/)?.[1] ?? null,
            domain2:
                html.match(/domain2_url:\s*'([^']+)'/)?.[1] ??
                "https://fxpy7.watching.onl/",
        };

        console.log("[fetchEmbedMeta]", meta);

        return {
            success: true,
            meta,
        };
    } catch (err) {
        console.warn(
            `[fetchEmbedMeta] failed: ${err.message}`
        );

        return {
            success: false,
            meta: {
                fileId: null,
                realId: null,
                mediaId: null,
                cid: null,
                domain2: null,
            },
            error: err.message,
        };
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// Step 4 — Fetch stream sources from CDN (cached by realId)
// ─────────────────────────────────────────────────────────────────────────────

const fetchStreamSources = async (
    streamPageUrl,
    realId
) => {
    if (!realId) {
        return {
            success: false,
            error: "realId missing",
            data: null,
        };
    }

    try {
        const cacheKey = `sources:${realId}`;
        const cached = cacheGet(
            cache.sources,
            cacheKey
        );

        if (cached) {
            return {
                success: true,
                data: cached,
            };
        }

        const url =
            `${new URL(streamPageUrl).origin}` +
            `/stream/getSources?id=${realId}`;

        const headers =
            sourcesApiHeaders(streamPageUrl);

        const { data } = await httpGet(
            url,
            headers,
            15000
        );

        cacheSet(
            cache.sources,
            cacheKey,
            data,
            TTL.SOURCES
        );

        return {
            success: true,
            data,
        };
    } catch (err) {
        console.warn(
            `[fetchStreamSources] failed: ${err.message}`
        );

        return {
            success: false,
            error: err.message,
            data: null,
        };
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// Main Export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {string}      animeEpisodeId  "anime-slug/ep-N"
 * @param {string|null} server          Server name e.g. "VidCloud-1" (null = first available)
 */
// const getEpisodeSources = async (animeEpisodeId, server = null) => {
//     try {
//         // 1. Fetch all servers across all categories
//         const serversMap = await fetchAllServers(animeEpisodeId);
//         const allServers = flattenServers(serversMap);

//         if (!allServers.length)
//             return { success: false, message: "No servers available for this episode" };

//         // 2. Select target server by name (case-insensitive, searches all categories)
//         let targetServer;
//         if (server) {
//             targetServer = allServers.find(
//                 s => s.serverName?.toLowerCase() === server.toLowerCase()
//             );
//             if (!targetServer) {
//                 console.warn(`[getEpisodeSources] server "${server}" not found — using first available`);
//                 targetServer = allServers[0];
//             }
//         } else {
//             targetServer = allServers[0];
//         }


// Change the function signature to accept category
const getEpisodeSources = async (animeEpisodeId, server = null, category = null) => {
    try {
        const serversMap = await fetchAllServers(animeEpisodeId);
        const allServers = flattenServers(serversMap);

        if (!allServers.length)
            return { success: false, message: "No servers available for this episode" };

        // ✅ Match on BOTH serverName AND category
        let targetServer;
        if (server) {
            targetServer = allServers.find(
                s => s.serverName?.toLowerCase() === server.toLowerCase()
                  && (!category || s.category?.toLowerCase() === category.toLowerCase())
            );
            // fallback: name only if category match fails
            if (!targetServer) {
                targetServer = allServers.find(
                    s => s.serverName?.toLowerCase() === server.toLowerCase()
                );
            }
            if (!targetServer) {
                console.warn(`[getEpisodeSources] server "${server}" not found — using first available`);
                targetServer = allServers[0];
            }
        } else {
            // No server specified — pick first server of the requested category
            targetServer = category
                ? (allServers.find(s => s.category?.toLowerCase() === category.toLowerCase()) ?? allServers[0])
                : allServers[0];
        }
        // rest stays the same...


        

        if (!targetServer?.linkId)
            return { success: false, message: `Server "${targetServer?.serverName}" has no linkId` };

        console.log(`[getEpisodeSources] server="${targetServer.serverName}" category="${targetServer.category}" linkId=${targetServer.linkId}`);

        // 3. Resolve linkId → CDN embed page URL
        const resolveResult = await resolveLinkId(targetServer.linkId, animeEpisodeId);
        const streamPageUrl = resolveResult?.url;

        if (!streamPageUrl)
            return { success: false, message: "Could not resolve embed URL for selected server" };

        console.log(`[getEpisodeSources] embed URL: ${streamPageUrl}`);

        // 4. Extract player metadata from embed page
        const metaResult =
            await fetchEmbedMeta(streamPageUrl);

        const meta = metaResult.meta;

        let sourcesData = null;
        let sourcesError = null;

        if (meta.realId) {
            const sourcesResult =
                await fetchStreamSources(
                    streamPageUrl,
                    meta.realId
                );

            sourcesData = sourcesResult.data;
            sourcesError = sourcesResult.error;
        } else {
            sourcesError =
                "realId could not be extracted";
        }

        return {
            success: true,
            data: {
                embedUrl: `${streamPageUrl}?autostart=true`,

                sources: sourcesData,

                fileId: meta.fileId,
                realId: meta.realId,
                mediaId: meta.mediaId,
                cid: meta.cid,
                domain2: meta.domain2,

                skipData:
                    resolveResult?.skip_data ?? null,

                activeServer:
                    targetServer.serverName,

                activeCategory:
                    targetServer.category,

                servers: allServers,

                warnings: {
                    embedMetaFailed:
                        !metaResult.success,

                    embedMetaError:
                        metaResult.error ?? null,

                    sourcesError,
                },
            },
        };

    } catch (err) {
        console.error("[getEpisodeSources] fatal:", err.message);
        return { success: false, message: err.message };
    }
};

module.exports = getEpisodeSources;