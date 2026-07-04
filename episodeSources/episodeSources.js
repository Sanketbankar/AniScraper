// "use strict";

// /**
//  * episodeSources.js
//  *
//  * Resolves stream sources for any anime episode server.
//  * - Fetches all servers from the local /api/episode/servers endpoint
//  * - Resolves linkId → embed URL by hitting mirrors directly (with fallback)
//  * - Supports unlimited dynamic categories (sub, dub, raw, hsub, multi, etc.)
//  * - Returns ALL servers so the frontend can display every available option
//  */

// const axios = require("axios");

// // ─────────────────────────────────────────────────────────────────────────────
// // Configuration
// // ─────────────────────────────────────────────────────────────────────────────

// const LOCAL_PORT = process.env.PORT || 3000;

// const MIRROR_POOL = [
//     "https://anikototv.to",
//     "https://hianimez.org",
//     "https://anikoto.cz",
//     "https://anikoto.me",
//     "https://anikoto.net",
//     "https://anikototv.se",
//     "https://anisuge.tv",
//     "https://animesogo.to",
//     "https://anixtv.me",
//     "https://animixplay.cz",
//     "https://9animez.org",
// ];

// const USER_AGENTS = [
//     "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
//     "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
//     "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
//     "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
//     "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0",
//     "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
// ];

// const TTL = {
//     SERVERS: 5 * 60 * 1000,  // 5 min
//     SOURCES: 3 * 60 * 1000,  // 3 min
// };

// // ─────────────────────────────────────────────────────────────────────────────
// // State
// // ─────────────────────────────────────────────────────────────────────────────

// let activeMirrorIndex = 0;

// const cache = {
//     servers: new Map(),
//     sources: new Map(),
// };

// // ─────────────────────────────────────────────────────────────────────────────
// // Utilities
// // ─────────────────────────────────────────────────────────────────────────────

// const randomUA = () =>
//     USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];

// const cacheGet = (store, key) => {
//     const entry = store.get(key);
//     if (!entry) return null;
//     if (Date.now() > entry.expiresAt) { store.delete(key); return null; }
//     return entry.data;
// };

// const cacheSet = (store, key, data, ttl) =>
//     store.set(key, { data, expiresAt: Date.now() + ttl });

// /**
//  * Flattens { category: [server, ...] } into a single array with category injected.
//  * Works with any category names — not limited to sub/dub/raw.
//  */
// const flattenServers = (serversMap) => {
//     const flat = [];

//     for (const [category, entries] of Object.entries(serversMap)) {

//         // Only keep sub and dub
//         // if (!["sub", "dub"].includes(category.toLowerCase())) {
//         //     continue;
//         // }

//         if (!Array.isArray(entries)) continue;

//         for (const entry of entries) {
//             flat.push({
//                 category,
//                 serverName: entry.serverName ?? null,
//                 linkId: entry.linkId ?? null,
//                 serverId: entry.serverId ?? null,
//                 epId: entry.meta?.epId ?? null,
//                 cmId: entry.meta?.cmId ?? null,
//                 svId: entry.meta?.svId ?? null,
//             });
//         }
//     }

//     return flat;
// };

// // ─────────────────────────────────────────────────────────────────────────────
// // CDN detection & headers
// // ─────────────────────────────────────────────────────────────────────────────

// const getCdnFamily = (streamUrl) => {
//     const host = new URL(streamUrl).hostname;
//     if (host.includes("vidwish") || host.includes("vidcloud")) return "vidwish";
//     if (host.includes("megaplay")) return "megaplay";
//     return "generic";
// };

// const embedPageHeaders = (streamPageUrl) => {
//     if (getCdnFamily(streamPageUrl) === "vidwish") {
//         return {
//             "User-Agent": randomUA(),
//             "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
//             "Accept-Language": "en-US,en;q=0.9",
//             "Cache-Control": "max-age=0",
//             "Referer": `${streamPageUrl}?autostart=true`,
//             "Sec-Fetch-Dest": "iframe",
//             "Sec-Fetch-Mode": "navigate",
//             "Sec-Fetch-Site": "same-origin",
//             "Sec-Fetch-Storage-Access": "active",
//             "Upgrade-Insecure-Requests": "1",
//         };
//     }
//     return {
//         "User-Agent": randomUA(),
//         "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
//         "Referer": `${MIRROR_POOL[activeMirrorIndex]}/`,
//     };
// };

// const sourcesApiHeaders = (streamPageUrl) => {
//     const url = new URL(streamPageUrl);

//     return {
//         "User-Agent": randomUA(),
//         "Accept": "application/json, text/plain, */*",
//         "X-Requested-With": "XMLHttpRequest",
//         "Referer": `${streamPageUrl}?autostart=true`,
//         "Origin": url.origin,
//         "Host": url.host,
//     };
// };

// // ─────────────────────────────────────────────────────────────────────────────
// // HTTP
// // ─────────────────────────────────────────────────────────────────────────────

// const httpGet = (url, headers = {}, timeout = 12000) =>
//     axios.get(url, { headers, timeout, maxRedirects: 5 });

// /**
//  * Tries every mirror until one succeeds.
//  * Promotes the successful mirror as active for future requests.
//  */
// const fetchWithMirrorFallback = async (urlBuilder, headersBuilder, label, timeout = 20000) => {
//     const errors = [];
//     const total = MIRROR_POOL.length;

//     for (let i = 0; i < total; i++) {
//         const idx = (activeMirrorIndex + i) % total;
//         const mirror = MIRROR_POOL[idx];
//         const url = urlBuilder(mirror);
//         const hdrs = headersBuilder(mirror);

//         try {
//             console.log(`[mirror:${idx}] ${label} → ${url}`);
//             const res = await httpGet(url, hdrs, timeout);

//             if (activeMirrorIndex !== idx) {
//                 console.log(`[mirror] promoted ${mirror} (idx ${idx}) as active`);
//                 activeMirrorIndex = idx;
//             }
//             return { res, mirror };
//         } catch (err) {
//             const status = err?.response?.status ?? err.code ?? "timeout";
//             console.warn(`[mirror:${idx}] ${status} — ${url}`);
//             errors.push(`[${idx}] ${status}`);
//         }
//     }

//     throw new Error(`All ${total} mirrors failed for "${label}": ${errors.join(", ")}`);
// };

// // ─────────────────────────────────────────────────────────────────────────────
// // Step 1 — Fetch all servers via local endpoint
// // ─────────────────────────────────────────────────────────────────────────────

// // const fetchAllServers = async (animeEpisodeId) => {
// //     const cacheKey = `servers:${animeEpisodeId}`;
// //     const cached = cacheGet(cache.servers, cacheKey);
// //     if (cached) { console.log("[cache] servers hit:", cacheKey); return cached; }

// //     const url = `http://localhost:${LOCAL_PORT}/api/episode/servers?animeEpisodeId=${encodeURIComponent(animeEpisodeId)}`;
// //     console.log("[fetchAllServers]", url);

// //     let data;
// //     try {
// //         ({ data } = await httpGet(url, {}, 15000));
// //     } catch (err) {
// //         throw new Error(`Local servers endpoint unreachable: ${err.message}`);
// //     }

// //     console.log("[fetchAllServers] response:", JSON.stringify(data).slice(0, 300));

// //     const serversMap = data?.data?.servers;
// //     if (!serversMap || typeof serversMap !== "object" || Array.isArray(serversMap))
// //         throw new Error(`Unexpected servers response: ${JSON.stringify(data).slice(0, 200)}`);

// //     cacheSet(cache.servers, cacheKey, serversMap, TTL.SERVERS);
// //     return serversMap;
// // };


// const getEpisodeServers = require("../episodeServers/episodeServers");

// const fetchAllServers = async (animeEpisodeId) => {
//     const cacheKey = `servers:${animeEpisodeId}`;
//     const cached = cacheGet(cache.servers, cacheKey);
//     if (cached) { console.log("[cache] servers hit:", cacheKey); return cached; }

//     console.log("[fetchAllServers] calling getEpisodeServers directly:", animeEpisodeId);

//     const data = await getEpisodeServers(animeEpisodeId);

//     const serversMap = data?.data?.servers;
//     if (!serversMap || typeof serversMap !== "object" || Array.isArray(serversMap))
//         throw new Error(`Unexpected servers response: ${JSON.stringify(data).slice(0, 200)}`);

//     cacheSet(cache.servers, cacheKey, serversMap, TTL.SERVERS);
//     return serversMap;
// };

// // ─────────────────────────────────────────────────────────────────────────────
// // Step 2 — Resolve linkId → embed page URL via mirror fallback
// //
// // Hits /ajax/server?get={linkId} directly on each mirror with full browser
// // headers to pass Cloudflare. Uses a longer timeout since CF can be slow.
// // ─────────────────────────────────────────────────────────────────────────────

// const resolveLinkId = async (linkId, animeEpisodeId) => {
//     const { res } = await fetchWithMirrorFallback(
//         (mirror) => `${mirror}/ajax/server?get=${linkId}`,
//         (mirror) => ({
//             "User-Agent": randomUA(),
//             "Accept": "application/json, text/javascript, */*; q=0.01",
//             "X-Requested-With": "XMLHttpRequest",
//             "Referer": `${mirror}/watch/${animeEpisodeId}`,
//             "Origin": mirror,
//             "Sec-Fetch-Site": "same-origin",
//             "Sec-Fetch-Mode": "cors",
//             "Sec-Fetch-Dest": "empty",
//         }),
//         "resolveLinkId",
//         20000,
//     );

//     const result = res.data?.result ?? res.data;
//     if (!result?.url) throw new Error(`No URL in resolve response: ${JSON.stringify(res.data).slice(0, 200)}`);
//     return result;
// };

// // ─────────────────────────────────────────────────────────────────────────────
// // Step 3 — Fetch embed page and extract player metadata
// // ─────────────────────────────────────────────────────────────────────────────

// const fetchEmbedMeta = async (streamPageUrl) => {
//     try {
//         const headers = embedPageHeaders(streamPageUrl);

//         const { data: html } = await httpGet(
//             `${streamPageUrl}?autostart=true`,
//             headers,
//             15000
//         );

//         const meta = {
//             fileId: html.match(/data-id="(\d+)"/)?.[1] ?? null,
//             realId: html.match(/data-realid="(\d+)"/)?.[1] ?? null,
//             mediaId: html.match(/data-mediaid="(\d+)"/)?.[1] ?? null,
//             cid: html.match(/cid:\s*'([^']+)'/)?.[1] ?? null,
//             domain2:
//                 html.match(/domain2_url:\s*'([^']+)'/)?.[1] ??
//                 "https://fxpy7.watching.onl/",
//         };

//         console.log("[fetchEmbedMeta]", meta);

//         return {
//             success: true,
//             meta,
//         };
//     } catch (err) {
//         console.warn(
//             `[fetchEmbedMeta] failed: ${err.message}`
//         );

//         return {
//             success: false,
//             meta: {
//                 fileId: null,
//                 realId: null,
//                 mediaId: null,
//                 cid: null,
//                 domain2: null,
//             },
//             error: err.message,
//         };
//     }
// };

// // ─────────────────────────────────────────────────────────────────────────────
// // Step 4 — Fetch stream sources from CDN (cached by realId)
// // ─────────────────────────────────────────────────────────────────────────────

// const fetchStreamSources = async (
//     streamPageUrl,
//     realId
// ) => {
//     if (!realId) {
//         return {
//             success: false,
//             error: "realId missing",
//             data: null,
//         };
//     }

//     try {
//         const cacheKey = `sources:${realId}`;
//         const cached = cacheGet(
//             cache.sources,
//             cacheKey
//         );

//         if (cached) {
//             return {
//                 success: true,
//                 data: cached,
//             };
//         }

//         const url =
//             `${new URL(streamPageUrl).origin}` +
//             `/stream/getSources?id=${realId}`;

//         const headers =
//             sourcesApiHeaders(streamPageUrl);

//         const { data } = await httpGet(
//             url,
//             headers,
//             15000
//         );

//         cacheSet(
//             cache.sources,
//             cacheKey,
//             data,
//             TTL.SOURCES
//         );

//         return {
//             success: true,
//             data,
//         };
//     } catch (err) {
//         console.warn(
//             `[fetchStreamSources] failed: ${err.message}`
//         );

//         return {
//             success: false,
//             error: err.message,
//             data: null,
//         };
//     }
// };

// // ─────────────────────────────────────────────────────────────────────────────
// // Main Export
// // ─────────────────────────────────────────────────────────────────────────────

// /**
//  * @param {string}      animeEpisodeId  "anime-slug/ep-N"
//  * @param {string|null} server          Server name e.g. "VidCloud-1" (null = first available)
//  */
// // const getEpisodeSources = async (animeEpisodeId, server = null) => {
// //     try {
// //         // 1. Fetch all servers across all categories
// //         const serversMap = await fetchAllServers(animeEpisodeId);
// //         const allServers = flattenServers(serversMap);

// //         if (!allServers.length)
// //             return { success: false, message: "No servers available for this episode" };

// //         // 2. Select target server by name (case-insensitive, searches all categories)
// //         let targetServer;
// //         if (server) {
// //             targetServer = allServers.find(
// //                 s => s.serverName?.toLowerCase() === server.toLowerCase()
// //             );
// //             if (!targetServer) {
// //                 console.warn(`[getEpisodeSources] server "${server}" not found — using first available`);
// //                 targetServer = allServers[0];
// //             }
// //         } else {
// //             targetServer = allServers[0];
// //         }


// // Change the function signature to accept category
// const getEpisodeSources = async (animeEpisodeId, server = null, category = null) => {
//     try {
//         const serversMap = await fetchAllServers(animeEpisodeId);
//         const allServers = flattenServers(serversMap);

//         if (!allServers.length)
//             return { success: false, message: "No servers available for this episode" };

//         // ✅ Match on BOTH serverName AND category
//         let targetServer;
//         if (server) {
//             targetServer = allServers.find(
//                 s => s.serverName?.toLowerCase() === server.toLowerCase()
//                   && (!category || s.category?.toLowerCase() === category.toLowerCase())
//             );
//             // fallback: name only if category match fails
//             if (!targetServer) {
//                 targetServer = allServers.find(
//                     s => s.serverName?.toLowerCase() === server.toLowerCase()
//                 );
//             }
//             if (!targetServer) {
//                 console.warn(`[getEpisodeSources] server "${server}" not found — using first available`);
//                 targetServer = allServers[0];
//             }
//         } else {
//             // No server specified — pick first server of the requested category
//             targetServer = category
//                 ? (allServers.find(s => s.category?.toLowerCase() === category.toLowerCase()) ?? allServers[0])
//                 : allServers[0];
//         }
//         // rest stays the same...




//         if (!targetServer?.linkId)
//             return { success: false, message: `Server "${targetServer?.serverName}" has no linkId` };

//         console.log(`[getEpisodeSources] server="${targetServer.serverName}" category="${targetServer.category}" linkId=${targetServer.linkId}`);

//         // 3. Resolve linkId → CDN embed page URL
//         const resolveResult = await resolveLinkId(targetServer.linkId, animeEpisodeId);
//         const streamPageUrl = resolveResult?.url;

//         if (!streamPageUrl)
//             return { success: false, message: "Could not resolve embed URL for selected server" };

//         console.log(`[getEpisodeSources] embed URL: ${streamPageUrl}`);

//         // 4. Extract player metadata from embed page
//         const metaResult =
//             await fetchEmbedMeta(streamPageUrl);

//         const meta = metaResult.meta;

//         let sourcesData = null;
//         let sourcesError = null;

//         if (meta.realId) {
//             const sourcesResult =
//                 await fetchStreamSources(
//                     streamPageUrl,
//                     meta.realId
//                 );

//             sourcesData = sourcesResult.data;
//             sourcesError = sourcesResult.error;
//         } else {
//             sourcesError =
//                 "realId could not be extracted";
//         }

//         return {
//             success: true,
//             data: {
//                 embedUrl: `${streamPageUrl}?autostart=true`,

//                 sources: sourcesData,

//                 fileId: meta.fileId,
//                 realId: meta.realId,
//                 mediaId: meta.mediaId,
//                 cid: meta.cid,
//                 domain2: meta.domain2,

//                 skipData:
//                     resolveResult?.skip_data ?? null,

//                 activeServer:
//                     targetServer.serverName,

//                 activeCategory:
//                     targetServer.category,

//                 servers: allServers,

//                 warnings: {
//                     embedMetaFailed:
//                         !metaResult.success,

//                     embedMetaError:
//                         metaResult.error ?? null,

//                     sourcesError,
//                 },
//             },
//         };

//     } catch (err) {
//         console.error("[getEpisodeSources] fatal:", err.message);
//         return { success: false, message: err.message };
//     }
// };

// module.exports = getEpisodeSources;


"use strict";

/**
 * episodeSources.js
 *
 * Resolves stream sources for any anime episode server.
 * - Fetches all servers via getEpisodeServers()
 * - Resolves linkId → embed URL by hitting mirrors directly (with fallback)
 * - Supports unlimited dynamic categories (sub, dub, raw, hsub, a-dub, etc.)
 * - Supports "direct" servers whose real file URL was already decoded from a
 *   download-data attribute upstream (no linkId to resolve, no embed page to
 *   scrape — the URL is used as-is)
 * - Returns ALL servers so the frontend can display every available option
 */

const axios = require("axios");
const getEpisodeServers = require("../episodeServers/episodeServers");

// ─────────────────────────────────────────────────────────────────────────────
// Configuration
// ─────────────────────────────────────────────────────────────────────────────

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
 * Flattens the servers structure into a single array with category injected.
 *
 * Accepts EITHER shape:
 *   1) Object form:  { sub: [...], dub: [...], "h-sub": [...] }
 *      NOTE: object keys can't hold duplicate category names — if two
 *      logically distinct categories (e.g. two label-differentiated
 *      data-type="sub" blocks — one really "SUB", one really "H-SUB") both
 *      map to the same key, one silently overwrites the other before this
 *      function ever sees it. Use the array-of-pairs form below to avoid that.
 *   2) Array-of-pairs form: [{ category: "SUB", servers: [...] }, { category: "H-SUB", servers: [...] }, ...]
 *      Safe for duplicate/near-duplicate category names since each entry is
 *      independent. This is the shape produced by an episodeServers.js that
 *      disambiguates same-data-type blocks by their <label> text.
 *
 * Each flattened server entry may include:
 *   - linkId    : present for servers that need mirror resolution (Step 2+)
 *   - directUrl : present for "download" servers whose real file URL was
 *                 already decoded (e.g. from a base64 download-data attribute
 *                 upstream) — no linkId, no resolution needed, used as-is
 */
const flattenServers = (serversMap) => {
    const flat = [];

    const pushEntries = (category, entries) => {
        if (!Array.isArray(entries)) return;
        for (const entry of entries) {
            flat.push({
                category,
                serverName: entry.serverName ?? null,
                linkId: entry.linkId ?? null,
                directUrl: entry.directUrl ?? null, // pre-resolved file URL, if any
                serverId: entry.serverId ?? null,
                epId: entry.meta?.epId ?? null,
                cmId: entry.meta?.cmId ?? null,
                svId: entry.meta?.svId ?? null,
            });
        }
    };

    if (Array.isArray(serversMap)) {
        for (const group of serversMap) {
            if (!group || typeof group !== "object") continue;
            pushEntries(group.category, group.servers);
        }
    } else if (serversMap && typeof serversMap === "object") {
        for (const [category, entries] of Object.entries(serversMap)) {
            pushEntries(category, entries);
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
// Step 1 — Fetch all servers
// ─────────────────────────────────────────────────────────────────────────────

const fetchAllServers = async (animeEpisodeId) => {
    const cacheKey = `servers:${animeEpisodeId}`;
    const cached = cacheGet(cache.servers, cacheKey);
    if (cached) { console.log("[cache] servers hit:", cacheKey); return cached; }

    console.log("[fetchAllServers] calling getEpisodeServers:", animeEpisodeId);

    const data = await getEpisodeServers(animeEpisodeId);
    const serversMap = data?.data?.servers;
    const nextEpisodeSchedule = data?.data?.nextEpisodeSchedule ?? null;

    const isValidObject = serversMap && typeof serversMap === "object" && !Array.isArray(serversMap);
    const isValidArray = Array.isArray(serversMap);

    if (!isValidObject && !isValidArray)
        throw new Error(`Unexpected servers response: ${JSON.stringify(data).slice(0, 200)}`);

    const result = { serversMap, nextEpisodeSchedule };
    cacheSet(cache.servers, cacheKey, result, TTL.SERVERS);
    return result;
};

// ─────────────────────────────────────────────────────────────────────────────
// Step 2 — Resolve linkId → embed page URL via mirror fallback
//
// Hits /ajax/server?get={linkId} directly on each mirror with full browser
// headers to pass Cloudflare. Uses a longer timeout since CF can be slow.
// Only used for servers that have a linkId (i.e. NOT directUrl servers).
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

        console.log("===== EMBED HTML =====");
        console.log(html);
        console.log("======================");

        const meta = {
            fileId: html.match(/data-id="(\d+)"/)?.[1] ?? null,
            realId: html.match(/data-realid="(.*?)"/)?.[1] ?? null,
            mediaId: html.match(/data-mediaid="(\d+)"/)?.[1] ?? null,
            cid: html.match(/cid:\s*'([^']+)'/)?.[1] ?? null,
            domain2:
                html.match(/domain2_url:\s*'([^']+)'/)?.[1] ??
                "https://fxpy7.watching.onl/",
        };

        console.log("[fetchEmbedMeta]", meta);

        return { success: true, meta };
    } catch (err) {
        console.warn(`[fetchEmbedMeta] failed: ${err.message}`);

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

const fetchStreamSources = async (streamPageUrl, realId) => {
    if (!realId) {
        return { success: false, error: "realId missing", data: null };
    }

    try {
        const cacheKey = `sources:${realId}`;
        const cached = cacheGet(cache.sources, cacheKey);

        if (cached) {
            return { success: true, data: cached };
        }

        const url = `${new URL(streamPageUrl).origin}/stream/getSources?id=${realId}`;
        const headers = sourcesApiHeaders(streamPageUrl);

        const { data } = await httpGet(url, headers, 15000);

        cacheSet(cache.sources, cacheKey, data, TTL.SOURCES);

        return { success: true, data };
    } catch (err) {
        console.warn(`[fetchStreamSources] failed: ${err.message}`);
        return { success: false, error: err.message, data: null };
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// Main Export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {string}      animeEpisodeId  "anime-slug/ep-N"
 * @param {string|null} server          Server name e.g. "VidPlay-1" (null = first available)
 * @param {string|null} category        Category e.g. "SUB" | "DUB" | "H-SUB" (null = any)
 */
const getEpisodeSources = async (animeEpisodeId, server = null, category = null) => {
    try {
        // 1. Fetch all servers across all categories
        const { serversMap, nextEpisodeSchedule } = await fetchAllServers(animeEpisodeId);
        const allServers = flattenServers(serversMap);

        if (!allServers.length)
            return { success: false, message: "No servers available for this episode" };

        // 2. Select target server — match on BOTH serverName AND category when possible
        let targetServer;
        if (server) {
            targetServer = allServers.find(
                s => s.serverName?.toLowerCase() === server.toLowerCase()
                    && (!category || s.category?.toLowerCase() === category.toLowerCase())
            );
            // Fallback: name only, ignoring category, if the exact pair wasn't found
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
            // No server specified — pick first server of the requested category, else first overall
            targetServer = category
                ? (allServers.find(s => s.category?.toLowerCase() === category.toLowerCase()) ?? allServers[0])
                : allServers[0];
        }

        if (!targetServer)
            return { success: false, message: "No matching server found" };

        // ─────────────────────────────────────────────────────────────
        // Branch A — "direct" server: URL was already decoded upstream
        // (e.g. from a base64 download-data attribute). No linkId to
        // resolve, no embed page to scrape, no CDN sources call needed.
        // ─────────────────────────────────────────────────────────────
        if (targetServer.directUrl) {
            console.log(`[getEpisodeSources] direct server="${targetServer.serverName}" category="${targetServer.category}" url=${targetServer.directUrl}`);

            return {
                success: true,
                data: {
                    embedUrl: null,                     // not an embeddable iframe page
                    directUrl: targetServer.directUrl,   // raw playable/downloadable file URL
                    isDirect: true,
                    nextEpisodeSchedule,

                    sources: null,
                    fileId: null,
                    realId: null,
                    mediaId: null,
                    cid: null,
                    domain2: null,
                    skipData: null,

                    activeServer: targetServer.serverName,
                    activeCategory: targetServer.category,

                    servers: allServers,

                    warnings: {
                        embedMetaFailed: false,
                        embedMetaError: null,
                        sourcesError: null,
                    },
                },
            };
        }

        // ─────────────────────────────────────────────────────────────
        // Branch B — normal server: resolve linkId → embed page → sources
        // ─────────────────────────────────────────────────────────────
        if (!targetServer.linkId)
            return { success: false, message: `Server "${targetServer.serverName}" has no linkId or directUrl` };

        console.log(`[getEpisodeSources] server="${targetServer.serverName}" category="${targetServer.category}" linkId=${targetServer.linkId}`);

        // 3. Resolve linkId → CDN embed page URL
        const resolveResult = await resolveLinkId(targetServer.linkId, animeEpisodeId);
        const streamPageUrl = resolveResult?.url;
        console.log("STREAM PAGE URL:");
        console.log(streamPageUrl);

        console.log("FULL RESOLVE RESULT:");
        console.log(resolveResult);

        const encoded = streamPageUrl.split("#")[1]?.replace(/#$/, "");

        if (encoded) {
            const decoded = Buffer.from(encoded, "base64").toString("utf8");

            console.log("=================================");
            console.log("Decoded stream URL:");
            console.log(decoded);
            console.log("=================================");
        }

        if (!streamPageUrl)
            return { success: false, message: "Could not resolve embed URL for selected server" };

        console.log(`[getEpisodeSources] embed URL: ${streamPageUrl}`);

        // 4. Extract player metadata from embed page
        // Kiwi / AnimePahe mapper servers don't expose realId.
        // The embed URL itself is enough.
        let meta = {
            fileId: null,
            realId: null,
            mediaId: null,
            cid: null,
            domain2: null,
        };

        let metaResult = {
            success: true,
            error: null,
        };

        let sourcesData = null;
        let sourcesError = null;

        const isKiwi =
            targetServer.serverName?.toLowerCase().includes("kiwi");

        if (!isKiwi) {

            metaResult = await fetchEmbedMeta(streamPageUrl);
            meta = metaResult.meta;

            if (meta.realId) {
                const sourcesResult = await fetchStreamSources(streamPageUrl, meta.realId);
                sourcesData = sourcesResult.data;
                sourcesError = sourcesResult.error;
            } else {
                sourcesError = "realId could not be extracted";
            }

        }

        const embedUrl = targetServer.serverName?.toLowerCase().includes("kiwi")
            ? streamPageUrl
            : `${streamPageUrl}?autostart=true`;

        return {
            success: true,
            data: {
                embedUrl: embedUrl,
                directUrl: null,
                isDirect: false,
                nextEpisodeSchedule,

                sources: sourcesData,

                fileId: meta.fileId,
                realId: meta.realId,
                mediaId: meta.mediaId,
                cid: meta.cid,
                domain2: meta.domain2,

                skipData: resolveResult?.skip_data ?? null,

                activeServer: targetServer.serverName,
                activeCategory: targetServer.category,

                servers: allServers,

                warnings: {
                    embedMetaFailed: !metaResult.success,
                    embedMetaError: metaResult.error ?? null,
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