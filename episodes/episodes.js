const axios = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const episodesCache = new SimpleCache(900000); // 15 min — episode lists change infrequently
const cheerio = require("cheerio");

const BASE_URL = "https://anikototv.to";

const BASE_HEADERS = {
    "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${BASE_URL}/`,
};

const AJAX_HEADERS = {
    ...BASE_HEADERS,
    "X-Requested-With": "XMLHttpRequest",
};

const { mirrorGet } = require("../utils/mirrorFetch");
const get = (url, headers = BASE_HEADERS) => mirrorGet(url, headers);

// --- Helpers ---

const extractEpisodeId = (url = "") =>
    (url.match(/\/watch\/(.+)/) || [])[1] || "";

const GENERIC_TITLE_RE = /^Episode\s+\d+$/i;

const normalizeTitle = (li, a) => {
    const title =
        li.attr("title")?.trim() ||
        a.attr("title")?.trim() ||
        "";
    return GENERIC_TITLE_RE.test(title) ? "" : title;
};

// --- Main ---

const _getAnimeEpisodes = async (animeId) => {
    try {
        const { data: pageHtml } = await get(`${BASE_URL}/watch/${animeId}`);
        const $page = cheerio.load(pageHtml);

        const animeNumericId = $page("#watch-main").attr("data-id");
        if (!animeNumericId) throw new Error("Could not find anime numeric ID");

        const { data: episodeRes } = await get(
            `${BASE_URL}/ajax/episode/list/${animeNumericId}?vrf=`,
            AJAX_HEADERS
        );

        const episodeHtml =
            episodeRes?.result || episodeRes?.html || episodeRes;

        const $ = cheerio.load(episodeHtml);

        const episodes = $("ul.ep-range li")
            .map((_, el) => {
                const li = $(el);
                const a = li.find("a");
                if (!a.length) return null;

                const href = a.attr("href") || "";
                const number = parseInt(a.attr("data-num")) || 0;
                const titleEl = a.find(".d-title");

                return {
                    number,
                    title: normalizeTitle(li, a),
                    jname: titleEl.attr("data-jp") || "",
                    episodeId: extractEpisodeId(href) || `${animeId}/ep-${number}`,
                    isFiller: a.hasClass("filler"),
                };
            })
            .get()
            .filter(Boolean)
            .sort((a, b) => a.number - b.number);

        const totalEpisodes = episodes.at(-1)?.number ?? 0;

        return {
            success: true,
            data: { totalEpisodes, episodes },
        };
    } catch (error) {
        // console.error(error);
        return { success: false, message: error.message };
    }
};

const getAnimeEpisodes = (animeId) => {
    return episodesCache.getOrSet(animeId, () => _getAnimeEpisodes(animeId));
};

module.exports = getAnimeEpisodes;