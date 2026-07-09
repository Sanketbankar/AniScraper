const axios   = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const genreCache = new SimpleCache(1800000);
const cheerio = require("cheerio");

const { extractAnimeId } = require("../homePage/helpers");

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

const parseEpCount = ($, el, cls) =>
    parseInt($(el).find(`.ep-status.${cls} span`).text().replace(/\D/g, "")) || 0;

// --- Main ---

const _getGenreAnimes = async (name, page = 1) => {
    try {
        const pageNum = Number(page) || 1;
        const url = pageNum > 1
            ? `${BASE_URL}/genre/${name}?page=${pageNum}`
            : `${BASE_URL}/genre/${name}`;

        // Fetch genre page + top airing (for ep data) in parallel
        const [{ data: html }, topAiringRes] = await Promise.all([
            get(url),
            get(`${BASE_URL}/filter?keyword=&type=&status%5B%5D=currently-airing&sort=score`),
        ]);

        const $         = cheerio.load(html);
        const $topAiring = cheerio.load(topAiringRes.data);

        // ── Genre name ─────────────────────────────────────────────────────
        const genreName =
            $(".head-title").text().trim() ||
            $("h1").first().text().trim()  ||
            name;

        // ── Anime list — same card structure as filter/producer pages ──────
        const animes = $("#list-items .item").map((_, el) => {
            const item    = $(el);
            const posterA = item.find(".ani.poster a").first();
            const href    = posterA.attr("href") || "";
            const nameEl  = item.find("a.name.d-title");

            return {
                id:       extractAnimeId(href),
                name:     nameEl.text().trim(),
                poster:   posterA.find("img").attr("src") || "",
                duration: "",
                type:     item.find(".ani.poster .right").text().trim(),
                rating:   item.find(".m-item.rated span").first().text().trim(),
                episodes: {
                    sub: parseEpCount($, el, "sub"),
                    dub: parseEpCount($, el, "dub"),
                },
            };
        }).get();

        // ── Genres list — from nav menu (present on every page) ────────────
        const genres = $("#menu a[href*='/genre/']")
            .map((_, el) => $(el).text().trim())
            .get()
            .filter(Boolean);

        // ── topAiringAnimes — from currently-airing filter (has ep data) ───
        const topAiringAnimes = $topAiring("#list-items .item").slice(0, 5).map((i, el) => {
            const item    = $topAiring(el);
            const posterA = item.find(".ani.poster a").first();
            const href    = posterA.attr("href") || "";
            const nameEl  = item.find("a.name.d-title");

            return {
                rank:   i + 1,
                id:     extractAnimeId(href),
                name:   nameEl.text().trim(),
                jname:  nameEl.attr("data-jp") || "",
                poster: posterA.find("img").attr("src") || "",
                type:   item.find(".ani.poster .right").text().trim(),
                episodes: {
                    sub: parseInt(item.find(".ep-status.sub span").text().replace(/\D/g, "")) || 0,
                    dub: parseInt(item.find(".ep-status.dub span").text().replace(/\D/g, "")) || 0,
                },
                totalEpisodes: parseInt(item.find(".ep-status.total span").text().replace(/\D/g, "")) || 0,
            };
        }).get();

        // ── Pagination ─────────────────────────────────────────────────────
        let currentPage = pageNum;
        let totalPages  = 1;

        $("ul.pagination .page-item").each((_, el) => {
            const li   = $(el);
            const text = li.find("a").text().trim();
            if (!/^\d+$/.test(text)) return;

            const num = parseInt(text);
            totalPages = Math.max(totalPages, num);
            if (li.hasClass("active")) currentPage = num;
        });

        return {
            success: true,
            data: {
                genreName,
                animes,
                genres,
                topAiringAnimes,
                currentPage,
                totalPages,
                hasNextPage: currentPage < totalPages,
            },
        };
    } catch (error) {
        // console.error(error);
        return { success: false, message: error.message };
    }
};

const getGenreAnimes = (name, page = 1) => {
    const cacheKey = `${name}:${page}`;
    return genreCache.getOrSet(cacheKey, () => _getGenreAnimes(name, page = 1));
};

module.exports = getGenreAnimes;