const axios = require("axios");
const cheerio = require("cheerio");
const { SimpleCache } = require("../utils/simpleCache");

const BASE_URL = "https://anikototv.to";

// Tooltip data barely changes for a given anime, so a 20 minute in-memory
// cache eliminates the vast majority of repeat scrapes without risking
// stale data for long.
const QTIP_CACHE_TTL_MS = 20 * 60 * 1000;
const qtipCache = new SimpleCache(QTIP_CACHE_TTL_MS);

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

const cleanText = (el) =>
    el.text().replace(/\s+/g, " ").trim();

const fieldText = ($, el, selector) =>
    $(el).find(selector).text().trim();

// Maps label keywords → meta object keys
const META_FIELD_MAP = {
    Type: "type",
    Aired: "aired",
    Status: "status",
    MAL: "malscore",
    Duration: "duration",
};

// Parses one layout pass — `.item` uses .label/.value, plain `div` uses text prefix + span/a
const parseMetaPass = ($, selector, meta, genres) => {
    $(selector).each((_, el) => {
        const item = $(el);

        const label =
            item.find(".label").text().trim() ||
            item.clone().children().remove().end().text().trim().replace(/:$/, "");

        const getValue = () =>
            item.find(".value").text().trim() ||
            item.find("span").last().text().trim();

        const matched = Object.keys(META_FIELD_MAP).find((key) =>
            label.includes(key)
        );

        if (matched && !meta[META_FIELD_MAP[matched]]) {
            meta[META_FIELD_MAP[matched]] = getValue();
        }

        if (label.includes("Genres") && genres.length === 0) {
            item.find("a").each((_, a) => {
                const g = $(a).text().trim();
                if (g) genres.push(g);
            });
        }
    });
};

const parseMeta = ($) => {
    const meta = { type: "", aired: "", status: "", malscore: "", duration: "" };
    const genres = [];

    parseMetaPass($, "#w-info .bmeta .meta .item", meta, genres);
    parseMetaPass($, "#w-info .bmeta .meta div", meta, genres);

    return { ...meta, genres };
};

// Fetches episode list via AJAX and returns last data-num from last ul.ep-range
const fetchTotalEpisodes = async (animeNumericId) => {
    try {
        const { data: episodeRes } = await get(
            `${BASE_URL}/ajax/episode/list/${animeNumericId}?vrf=`,
            AJAX_HEADERS
        );
        const episodeHtml = episodeRes?.result || episodeRes?.html || episodeRes;
        const $ = cheerio.load(episodeHtml);
        return parseInt(
            $("ul.ep-range").last().find("li").last().find("a").attr("data-num")
        ) || 0;
    } catch {
        return 0;
    }
};

// --- Main ---

const scrapeAnimeQtip = async (animeId) => {
    try {
        const { data: html } = await get(`${BASE_URL}/watch/${animeId}`);
        const $ = cheerio.load(html);

        // Main info
        const info = $("#w-info .binfo .info");
        const titleEl = info.find("h1.title.d-title").first();
        const metaIcons = info.find(".meta.icons.mb-3");

        const name = titleEl.text().trim();
        const jname = titleEl.attr("data-jp")?.trim() || "";
        const rating = metaIcons.find("i.rating").text().trim();
        const quality = metaIcons.find("i.quality").text().trim();
        const description = cleanText(info.find(".synopsis.mb-3 .content"));

        // Synonyms — deduplicated
        const synonyms = [
            ...new Set(
                cleanText(info.find(".names.font-italic.mb-2"))
                    .split(/[;,]/)
                    .map((s) => s.trim())
                    .filter(Boolean)
            ),
        ];

        // Meta details
        const { type, aired, status, malscore, duration, genres } = parseMeta($);

        // Numeric ID needed for AJAX episode list
        const animeNumericId = $("#watch-main").attr("data-id");
        const totalEpisodes = animeNumericId
            ? await fetchTotalEpisodes(animeNumericId)
            : 0;

        return {
            success: true,
            data: {
                anime: {
                    id: animeId,
                    name,
                    jname,
                    rating,
                    malscore,
                    quality,
                    episodes: { sub: totalEpisodes, dub: totalEpisodes },
                    type,
                    description,
                    synonyms,
                    aired,
                    status,
                    duration,
                    genres,
                },
            },
        };
    } catch (error) {
        // console.error(error);
        return { success: false, message: error.message };
    }
};

// Public entry point: serves from the TTL cache when possible, otherwise
// scrapes and (only on success) populates the cache for subsequent hovers.
const getAnimeQtip = (animeId) =>
    qtipCache.getOrSet(animeId, () => scrapeAnimeQtip(animeId));

module.exports = getAnimeQtip;