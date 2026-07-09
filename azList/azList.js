const axios = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const azListCache = new SimpleCache(1800000);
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

const { mirrorGet } = require("../utils/mirrorFetch");
const get = (url) => mirrorGet(url, BASE_HEADERS);

// --- Helpers ---

const extractAnimeId = (url = "") =>
    (url.match(/\/watch\/([^/]+)/) || [])[1] || "";

const getImgSrc = (el) =>
    el.attr("src") || el.attr("data-src") || el.attr("data-lazy-src") || "";

const parseEpCount = (el) =>
    parseInt(el.text().replace(/\D/g, "")) || 0;

const buildPath = (sortOption = "ALL") => {
    const s = sortOption.trim().toUpperCase();
    if (!s || s === "ALL") return "/az-list/";
    if (s === "#" || s === "OTHER") return "/az-list/other";
    return `/az-list/${s}`;
};

// --- Main ---

const _getAzList = async (sortOption = "ALL", page = 1) => {
    try {
        const path = buildPath(sortOption);
        const pageNum = Number(page);
        const url = pageNum > 1
            ? `${BASE_URL}${path}?page=${pageNum}`
            : `${BASE_URL}${path}`;

        const { data: html } = await get(url);
        const $ = cheerio.load(html);

        const animes = $(".ani.items .item").map((_, el) => {
            const item = $(el);
            const animeLink = item.find('a[href*="/watch/"]').first();
            const href = animeLink.attr("href") || "";
            const nameEl = item.find(".name.d-title");

            return {
                id: extractAnimeId(href),
                name: nameEl.text().trim(),
                jname: nameEl.attr("data-jp") || "",
                poster: getImgSrc(animeLink.find("img")),
                duration: "",
                type: item.find(".right").first().text().trim() || "",
                rating:
                    item.find(".m-item.rated span").text().trim() ||
                    item.find(".m-item.rated").text().trim() ||
                    "",
                totalEpisodes: parseEpCount(item.find(".ep-status.total")),
                episodes: {
                    sub: parseEpCount(item.find(".ep-status.sub")),
                    dub: parseEpCount(item.find(".ep-status.dub")),
                },
            };
        }).get();

        // Pagination
        let totalPages = 1;
        $(".navigation .page-item").each((_, el) => {
            const text = $(el).text().trim();
            if (/^\d+$/.test(text)) totalPages = Math.max(totalPages, parseInt(text));
        });

        const activePage = $(".navigation .page-item.active").text().trim();
        const currentPage = /^\d+$/.test(activePage) ? parseInt(activePage) : pageNum;

        return {
            success: true,
            data: {
                sortOption,
                animes,
                totalPages,
                currentPage,
                hasNextPage: currentPage < totalPages,
            },
        };
    } catch (error) {
        // console.error(error);
        return { success: false, message: error.message };
    }
};

const getAzList = (sortOption = "ALL", page = 1) => {
    const cacheKey = `${sortOption}:${page}`;
    return azListCache.getOrSet(cacheKey, () => _getAzList(sortOption = "ALL", page = 1));
};

module.exports = getAzList;