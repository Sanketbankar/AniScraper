const axios = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const episodeServersCache = new SimpleCache(900000);
const cheerio = require("cheerio");
const crypto = require("crypto");

const BASE_URL = "https://anikototv.to";

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${BASE_URL}/`,
};

const AJAX_HEADERS = {
    ...HEADERS,
    Accept: "application/json, text/javascript, */*; q=0.01",
    "X-Requested-With": "XMLHttpRequest",
};

const { mirrorGet } = require("../utils/mirrorFetch");

const get = (url, headers = HEADERS) => mirrorGet(url, headers);

// ─── helpers ─────────────────────────────────────────────

const getCfg = (html) => {
    const m = html.match(/window\.__cfg\s*=\s*"([^"]+)"/);
    return m ? m[1] : null;
};

const extractNextEpisodeSchedule = ($) => {
    const alertEl = $("div.alert.next-episode");
    if (!alertEl.length) return null;

    const countdownEl = alertEl.find("span.count-down");
    const targetRaw = countdownEl.attr("data-target"); // unix seconds
    if (!targetRaw) return null;

    const fullText = alertEl
        .clone()
        .find("button, i")
        .remove()
        .end()
        .text()
        .replace(/\s+/g, " ")
        .trim();

    const dateLabelMatch = fullText.match(/arrive on ([\d/]+\s+\d{1,2}:\d{2}\s*[AP]M\s*GMT)/i);

    return {
        targetTimestamp: parseInt(targetRaw, 10),
        label: dateLabelMatch ? dateLabelMatch[1] : null,
    };
};

const vrfEncrypt = (cfg, plaintext) => {
    const raw = Buffer.from(cfg, "base64");
    const key = raw.slice(0, 32);
    const iv = raw.slice(32, 48);

    const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
    return Buffer.concat([
        cipher.update(plaintext, "utf8"),
        cipher.final(),
    ]).toString("base64");
};

const formatServers = (servers) => servers;

// ─── main ────────────────────────────────────────────────

const _getEpisodeServers = async (animeEpisodeId) => {
    try {
        if (!animeEpisodeId || typeof animeEpisodeId !== "string") {
            return { success: false, message: "animeEpisodeId is required" };
        }

        const match = animeEpisodeId.match(/^(.+)\/ep-(\d+)$/);
        if (!match) {
            return { success: false, message: "Invalid format. Expected: anime-slug/ep-{number}" };
        }

        const [, animeId, episodeNumber] = match;

        // ── Step 1: watch page ─────────────────────────────
        const { data: pageHtml } = await get(
            `${BASE_URL}/watch/${animeId}/ep-${episodeNumber}`
        );

        const $page = cheerio.load(pageHtml);
        const animeNumericId = $page("#watch-main").attr("data-id");
        const cfg = getCfg(pageHtml);
        const nextEpisodeSchedule = extractNextEpisodeSchedule($page);

        if (!animeNumericId) throw new Error("animeNumericId not found");
        if (!cfg) throw new Error("__cfg not found");

        // ── Step 2: episode list ───────────────────────────
        const vrf = encodeURIComponent(vrfEncrypt(cfg, animeNumericId));

        const { data: epRes } = await get(
            `${BASE_URL}/ajax/episode/list/${animeNumericId}?vrf=${vrf}`,
            { ...AJAX_HEADERS, Referer: `${BASE_URL}/watch/${animeId}` }
        );

        const epHtml = epRes?.result || epRes?.html || "";
        const $ep = cheerio.load(epHtml);
        const epEl = $ep(`a[data-num="${episodeNumber}"]`).first();
        // console.log(epEl.attr("data-mal"));
        // console.log(epEl.attr("data-slug"));
        // console.log(epEl.attr("data-timestamp"));
        const malId = epEl.attr("data-mal");
        const slug = epEl.attr("data-slug");
        const timestamp = epEl.attr("data-timestamp");

        if (!epEl.length) throw new Error(`Episode ${episodeNumber} not found`);

        const dataIds = epEl.attr("data-ids");
        if (!dataIds) throw new Error("data-ids missing");

        // ── Step 3: server list ────────────────────────────
        const { data: srvRes } = await get(
            `${BASE_URL}/ajax/server/list?servers=${encodeURIComponent(dataIds)}`,
            { ...AJAX_HEADERS, Referer: `${BASE_URL}/watch/${animeId}` }
        );

        const srvHtml = srvRes?.result || srvRes?.html || "";

        // console.log("===== SERVER HTML =====");
        // console.log(srvHtml);
        // console.log("=======================");
        if (!srvHtml) throw new Error("Empty server response");

        // ── Step 4: parse servers ──────────────────────────
        // ── Step 4: parse servers ──────────────────────────

        const $srv = cheerio.load(srvHtml);
        // console.log(
        //     "Groups found:",
        //     $srv(".servers > .type").length
        // );

        // Use array instead of object so duplicate data-types don't overwrite
        const result = [];

        // $srv(".servers > .type").each((i, el) => {

        //     const section = $srv(el);

        //     console.log(
        //         i,
        //         "TYPE =", section.attr("data-type"),
        //         "LABEL =", section.find("label").text().trim()
        //     );

        // });

        $srv(".servers > .type").each((groupIndex, group) => {

            const section = $srv(group);

            // Use the visible label instead of data-type
            const category =
                section.find("label").clone().children().remove().end().text().trim() ||
                section.attr("data-type") ||
                `group-${groupIndex}`;

            // console.log("Found category:", category);

            const servers = [];

            section.find("li").each((serverIndex, li) => {

                const el = $srv(li);

                const serverName = el.text().trim();

                //
                // Normal streaming server
                //
                if (el.attr("data-link-id")) {

                    servers.push({
                        serverId: serverIndex + 1,
                        serverName,
                        linkId: el.attr("data-link-id"),

                        meta: {
                            epId: el.attr("data-ep-id") || "",
                            cmId: el.attr("data-cmid") || "",
                            svId: el.attr("data-sv-id") || "",
                        },

                        directUrl: null,
                    });

                    return;
                }

                //
                // Download server
                //
                if (el.hasClass("download-icon")) {

                    let directUrl = null;

                    try {

                        const encoded = el.attr("download-data");

                        if (encoded) {

                            const decoded = JSON.parse(
                                Buffer.from(encoded, "base64").toString("utf8")
                            );

                            const provider = Object.values(decoded)[0];

                            if (provider) {
                                directUrl = Object.values(provider)[0];
                            }
                        }

                    } catch (e) {
                        // console.error("Download decode failed:", e.message);
                    }

                    servers.push({
                        serverId: serverIndex + 1,
                        serverName,
                        linkId: null,
                        directUrl,

                        meta: {}
                    });

                }

            });

            result.push({
                category,
                servers
            });

        });

        // ─────────────────────────────────────────────
        // Step 5 - Fetch Mapper Servers
        // ─────────────────────────────────────────────

        if (malId && slug && timestamp) {

            try {

                const mapperUrl =
                    `https://mapper.nekostream.site/api/mal/${malId}/${slug}/${timestamp}`;

                // console.log("Mapper:", mapperUrl);

                const { data: mapperData } = await axios.get(mapperUrl, {
                    headers: HEADERS,
                    timeout: 15000
                });

                if (mapperData && typeof mapperData === "object") {

                    //
                    // Find existing groups
                    //
                    let hsubGroup =
                        result.find(g => g.category === "H-SUB");

                    let adubGroup =
                        result.find(g => g.category === "A-DUB");

                    if (!hsubGroup) {

                        hsubGroup = {
                            category: "H-SUB",
                            servers: []
                        };

                        result.push(hsubGroup);

                    }

                    if (!adubGroup) {

                        adubGroup = {
                            category: "A-DUB",
                            servers: []
                        };

                        result.push(adubGroup);

                    }

                    //
                    // Loop providers
                    //
                    Object.entries(mapperData).forEach(([provider, value]) => {

                        if (provider === "status")
                            return;

                        const serverName =
                            provider === "animepahe"
                                ? "Kiwi-Stream"
                                : provider.replace(/-+$/, "");

                        // console.log("Provider:", provider);
                        // console.log("Sub URL:", value.sub?.url);
                        // console.log("Dub URL:", value.dub?.url);
                        // console.log("Sub Download:", value.sub?.download);
                        // console.log("Dub Download:", value.dub?.download);

                        //
                        // H-SUB
                        //
                        if (value.sub?.url) {

                            hsubGroup.servers.push({

                                serverId: hsubGroup.servers.length + 1,

                                serverName,

                                linkId: value.sub.url,

                                directUrl: null,

                                meta: {
                                    epId: epEl.attr("data-ep-id") || "",
                                    cmId: epEl.attr("data-cmid") || "",
                                    svId: provider
                                }

                            });

                        }

                        //
                        // Download
                        //
                        if (value.sub?.download) {

                            const downloadUrl =
                                typeof value.sub.download === "object"
                                    ? Object.values(value.sub.download)[0]
                                    : value.sub.download;

                            hsubGroup.servers.push({

                                serverId: hsubGroup.servers.length + 1,

                                serverName: "Download",

                                linkId: null,

                                directUrl: downloadUrl,

                                meta: {}

                            });

                        }

                        //
                        // A-DUB
                        //
                        if (value.dub?.url) {

                            adubGroup.servers.push({

                                serverId: adubGroup.servers.length + 1,

                                serverName,

                                linkId: value.dub.url,

                                directUrl: null,

                                meta: {
                                    epId: epEl.attr("data-ep-id") || "",
                                    cmId: epEl.attr("data-cmid") || "",
                                    svId: provider
                                }

                            });

                        }

                    });

                }

            } catch (err) {

                // console.log("Mapper failed:", err.message);

            }

        }

        // ── Final response ─────────────────────────────────
        // NOTE: flixServers/kittyServers (Flixcloud/AniKitty "Direct"
        // servers) are intentionally NOT resolved here anymore — that
        // used to mean every embed-servers response (and therefore the
        // whole watch page) sat waiting on reanime.to + AniKitty (each
        // with a 12s timeout) before the embed server list — which was
        // ready long before that — could even be returned. They're now
        // resolved independently by directServers/resolveDirectServers.js,
        // exposed via its own /api/episode/direct-servers endpoint, fetched
        // by the frontend in parallel instead of nested inside this call.
        // `malId` is exposed here so that function can reuse THIS cached
        // scrape (animeNumericId/episode-list/server-list) instead of
        // re-doing it.
        return {
            success: true,
            data: {
                episode: {
                    animeId,
                    episode: Number(episodeNumber),
                },
                malId: malId || null,
                nextEpisodeSchedule,
                servers: result.map(group => ({
                    category: group.category,
                    servers: group.servers.map(server => ({
                        serverId: server.serverId,
                        serverName: server.serverName,
                        linkId: server.linkId,
                        directUrl: server.directUrl,

                        meta: server.meta,
                    }))
                })),
            },
        };
    } catch (err) {
        // console.error("SCRAPER ERROR:", err.message);
        return { success: false, message: err.message };
    }
};

const getEpisodeServers = (animeEpisodeId) => {
    const cacheKey = animeEpisodeId;
    return episodeServersCache.getOrSet(
        cacheKey,
        () => _getEpisodeServers(animeEpisodeId),
        (value) => (value?.data?.malId ? 900000 : 20000)
    );
};

module.exports = getEpisodeServers;