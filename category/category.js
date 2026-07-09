const axios   = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const categoryCache = new SimpleCache(600000);
const cheerio = require("cheerio");

const {
    extractAnimeId,
    parseTop10Animes,
} = require("../homePage/helpers");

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

// --- Category → URL map ---

const TYPE_CATEGORIES  = new Set(["movie", "special", "ova", "ona", "tv"]);

const CATEGORY_URL_MAP = {
    "most-popular":     `${BASE_URL}/most-viewed`,
    "most-favourite":   `${BASE_URL}/filter?keyword=&type=&sort=most-viewed`,
    "recently-updated": `${BASE_URL}/latest-updated`,
    "recently-added":   `${BASE_URL}/new-release`,
    "top-upcoming":     `${BASE_URL}/status/not-yet-aired`,
    "top-airing":       `${BASE_URL}/status/currently-airing`,
    "subbed-anime":     `${BASE_URL}/filter?keyword=&type=&language%5B%5D=sub&sort=default`,
    "dubbed-anime":     `${BASE_URL}/filter?keyword=&type=&language%5B%5D=dub&sort=default`,
    "completed":        `${BASE_URL}/status/finished-airing`,
};

const buildCategoryUrl = (name, page) => {
    let base;

    if (CATEGORY_URL_MAP[name]) {
        base = CATEGORY_URL_MAP[name];
    } else if (TYPE_CATEGORIES.has(name)) {
        base = `${BASE_URL}/type/${name}`;
    } else {
        // fallback: direct path e.g. /most-viewed
        base = `${BASE_URL}/${name}`;
    }

    // Append page — filter URLs already have query params so use & otherwise ?
    if (Number(page) > 1) {
        base += base.includes("?") ? `&page=${page}` : `?page=${page}`;
    }

    return base;
};

// --- Helpers ---

const parseEpCount = ($, el, cls) =>
    parseInt($(el).find(`.ep-status.${cls} span`).text().replace(/\D/g, "")) || 0;

// --- Main ---

const _getCategoryAnimes = async (name, page = 1) => {
    try {
        const pageNum = Number(page) || 1;
        const url     = buildCategoryUrl(name, pageNum);

        // Fetch category page + home page (for top10) in parallel
        const [{ data: html }, homeRes] = await Promise.all([
            get(url),
            get(`${BASE_URL}/home`),
        ]);

        const $     = cheerio.load(html);
        const $home = cheerio.load(homeRes.data);

        // ── Category name ──────────────────────────────────────────────────
        const category =
            $(".head-title").text().trim() ||
            $("h1").first().text().trim()  ||
            name;

        // ── Anime list ─────────────────────────────────────────────────────
        // Covers both #list-items (filter/type/status pages) and .ani.items (home-style pages)
        const cardSelector = $("#list-items .item").length
            ? "#list-items .item"
            : ".ani.items .item";

        const animes = $(cardSelector).map((_, el) => {
            const item    = $(el);
            const posterA = item.find(".ani.poster a").first();
            const href    = posterA.attr("href") || "";
            const nameEl  = item.find("a.name.d-title");

            return {
                id:       extractAnimeId(href),
                name:     nameEl.text().trim(),
                jname:    nameEl.attr("data-jp") || "",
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

        // ── Genres list — from nav menu ────────────────────────────────────
        const genres = $("a[href*='/genre/']")
            .map((_, el) => $(el).find("h3").text().trim() || $(el).text().trim())
            .get()
            .filter(Boolean)
            .filter((v, i, arr) => arr.indexOf(v) === i); // deduplicate

        // ── Top 10 — always from home page ────────────────────────────────
        const top10Animes = { today: [], week: [], month: [] };

        $home("#top-anime .tab-content").each((_, el) => {
            const section   = $home(el);
            const rawPeriod = section.attr("data-name")?.trim();
            if (!rawPeriod) return;

            const period = rawPeriod === "day" ? "today" : rawPeriod;
            if (period in top10Animes) {
                top10Animes[period] = parseTop10Animes($home, section, ".scaff.side.items a");
            }
        });

        // ── Pagination ─────────────────────────────────────────────────────
        // Covers both ul.pagination (filter pages) and .navigation (az-list style)
        let currentPage = pageNum;
        let totalPages  = 1;

        $("ul.pagination .page-item, .navigation .page-item").each((_, el) => {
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
                category,
                animes,
                genres,
                top10Animes,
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

const getCategoryAnimes = (name, page = 1) => {
    const cacheKey = `${name}:${page}`;
    return categoryCache.getOrSet(cacheKey, () => _getCategoryAnimes(name, page = 1));
};

module.exports = getCategoryAnimes;