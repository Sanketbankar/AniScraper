const axios   = require("axios");
const cheerio = require("cheerio");
const { SimpleCache } = require("../utils/simpleCache");

const BASE_URL = "https://anikototv.to";

// Autocomplete fires on every keystroke from the frontend — previously
// uncached, so typing the same few letters (very common — most people
// pause mid-word) re-scraped anikototv.to every single time. A short TTL
// is enough to absorb that without showing stale results for long.
const SUGGESTION_TTL_MS = 60 * 1000;
const suggestionCache = new SimpleCache(SUGGESTION_TTL_MS);

const BASE_HEADERS = {
    "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${BASE_URL}/`,
};

const { mirrorGet } = require("../utils/mirrorFetch");
const get = (url) => mirrorGet(url, BASE_HEADERS);

// --- Helpers ---

const extractAnimeId = (url = "") => {
    const match = url.match(/\/watch\/([^/]+)/);
    return match ? match[1] : "";
};

// --- Main ---

const getSearchSuggestion = async (query = "") => {
    const trimmed = query.trim();
    if (!trimmed) {
        return { success: true, data: { suggestions: [] } };
    }

    const cacheKey = `suggest:${trimmed.toLowerCase()}`;
    return suggestionCache.getOrSet(cacheKey, () => fetchSuggestions(trimmed));
};

const fetchSuggestions = async (query) => {
    try {
        // Use the filter page — /ajax/search requires a CSRF session the scraper can't provide
        const url = `${BASE_URL}/filter?keyword=${encodeURIComponent(query)}&type=&sort=default`;
        const { data: html } = await get(url);
        const $ = cheerio.load(html);

        // Same card structure as getSearchResults — #list-items .item
        const suggestions = $("#list-items .item")
            .slice(0, 5)
            .map((_, el) => {
                const item    = $(el);
                const posterA = item.find(".ani.poster a").first();
                const href    = posterA.attr("href") || "";
                const nameEl  = item.find("a.name.d-title");

                // moreInfo: [aired/date, type, duration] from .m-item spans
                // m-item[0] = sub/dub count, m-item[1] = eps + type label, m-item[2] = rating
                // The .meta .m-item structure: span (value) + label (text)
                const moreInfo = [];
                item.find(".meta .m-item").each((_, mi) => {
                    const label = $(mi).find("label").text().replace(/\s+/g, " ").trim();
                    const val   = $(mi).find("span").text().trim();
                    if (label && val) moreInfo.push(`${val} ${label}`.trim());
                });

                return {
                    id:       extractAnimeId(href),
                    name:     nameEl.text().trim(),
                    jname:    nameEl.attr("data-jp") || "",
                    poster:   posterA.find("img").attr("src") || "",
                    moreInfo,
                };
            })
            .get()
            .filter((s) => s.id);

        return {
            success: true,
            data: { suggestions },
        };
    } catch (error) {
        // console.error(error);
        return { success: false, message: error.message };
    }
};

module.exports = getSearchSuggestion;