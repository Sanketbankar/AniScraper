const axios = require("axios");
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

const get = (url, headers = HEADERS) =>
    axios.get(url, { headers, timeout: 15000 });

// ─── helpers ─────────────────────────────────────────────

const getCfg = (html) => {
    const m = html.match(/window\.__cfg\s*=\s*"([^"]+)"/);
    return m ? m[1] : null;
};

const vrfEncrypt = (cfg, plaintext) => {
    const raw = Buffer.from(cfg, "base64");
    const key = raw.slice(0, 32);
    const iv  = raw.slice(32, 48);

    const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
    return Buffer.concat([
        cipher.update(plaintext, "utf8"),
        cipher.final(),
    ]).toString("base64");
};

const formatServers = (list) =>
    list.map((s) => ({
        serverId:   s.serverId,
        serverName: s.serverName,
        linkId:     s.linkId,
        meta: {
            epId: s.epId,
            cmId: s.cmId,
            svId: s.svId,
        },
    }));

// ─── main ────────────────────────────────────────────────

const getEpisodeServers = async (animeEpisodeId) => {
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

        if (!animeNumericId) throw new Error("animeNumericId not found");
        if (!cfg)            throw new Error("__cfg not found");

        // ── Step 2: episode list ───────────────────────────
        const vrf = encodeURIComponent(vrfEncrypt(cfg, animeNumericId));

        const { data: epRes } = await get(
            `${BASE_URL}/ajax/episode/list/${animeNumericId}?vrf=${vrf}`,
            { ...AJAX_HEADERS, Referer: `${BASE_URL}/watch/${animeId}` }
        );

        const epHtml = epRes?.result || epRes?.html || "";
        const $ep    = cheerio.load(epHtml);
        const epEl   = $ep(`a[data-num="${episodeNumber}"]`).first();

        if (!epEl.length) throw new Error(`Episode ${episodeNumber} not found`);

        const dataIds = epEl.attr("data-ids");
        if (!dataIds) throw new Error("data-ids missing");

        // ── Step 3: server list ────────────────────────────
        const { data: srvRes } = await get(
            `${BASE_URL}/ajax/server/list?servers=${encodeURIComponent(dataIds)}`,
            { ...AJAX_HEADERS, Referer: `${BASE_URL}/watch/${animeId}` }
        );

        const srvHtml = srvRes?.result || srvRes?.html || "";
        if (!srvHtml) throw new Error("Empty server response");

        // ── Step 4: parse servers ──────────────────────────
        const $srv = cheerio.load(srvHtml);

        // Start with known types, unknown types will be added dynamically
        const result = { sub: [], dub: [], raw: [] };

        $srv(".servers .type").each((_, typeEl) => {
            const rawType = ($srv(typeEl).attr("data-type") || "").toLowerCase().trim();
            const type    = rawType || "sub"; // fallback to sub if empty

            console.log("Found server type:", type);

            // Dynamically create array if unknown type
            if (!result[type]) result[type] = [];

            $srv(typeEl).find("li[data-link-id]").each((i, li) => {
                const el         = $srv(li);
                const serverName = el.text().trim();
                const linkId     = el.attr("data-link-id");

                if (!serverName || !linkId) return;

                result[type].push({
                    serverId:   i + 1,
                    serverName,
                    epId:   el.attr("data-ep-id")  || "",
                    cmId:   el.attr("data-cmid")   || "",
                    svId:   el.attr("data-sv-id")  || "",
                    linkId,
                });
            });
        });

        // ── Final response ─────────────────────────────────
        return {
            success: true,
            data: {
                episode: {
                    animeId,
                    episode: Number(episodeNumber),
                },
                servers: {
                    sub: formatServers(result.sub || []),
                    dub: formatServers(result.dub || []),
                    raw: formatServers(result.raw || []),
                    // spread any extra types that were dynamically found
                    ...Object.fromEntries(
                        Object.entries(result)
                            .filter(([key]) => !["sub", "dub", "raw"].includes(key))
                            .map(([key, val]) => [key, formatServers(val)])
                    ),
                },
            },
        };
    } catch (err) {
        console.error("SCRAPER ERROR:", err.message);
        return { success: false, message: err.message };
    }
};

module.exports = getEpisodeServers;