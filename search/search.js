const axios = require("axios");
const cheerio = require("cheerio");
const { URL } = require("url");
const { SimpleCache } = require("../utils/simpleCache");

const BASE_URL = "https://anikototv.to";
const SEARCH_TTL_MS = 2 * 60 * 1000;
const searchCache = new SimpleCache(SEARCH_TTL_MS);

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
    // href is /watch/{id}/ep-{n} — strip the /ep-N suffix
    const match = url.match(/\/watch\/([^/]+)/);
    return match ? match[1] : "";
};

const parseEpCount = ($, el, cls) =>
    parseInt($(el).find(`.ep-status.${cls} span`).text().replace(/\D/g, "")) || 0;

// Maps API query param names → filter key names in the response
// Maps site query param keys → API param names (for extractSearchFilters)
const FILTER_PARAM_MAP = {
    keyword: "q",
    "genre[]": "genres",
    "term_type[]": "type",
    "status[]": "status",
    "rating[]": "rated",
    sort: "sort",
    "season[]": "season",
    "language[]": "language",
    "year[]": "year",
    start_date: "start_date",
    end_date: "end_date",
    score: "score",
    page: "page",
    "source[]": "source",
    ep_min: "ep_min",
    ep_max: "ep_max",
};

/**
 * Builds the filter URL matching the site exact format:
 * ?keyword=a&genre%5B%5D=1&type=&season%5B%5D=fall&year%5B%5D=2005
 *  &term_type%5B%5D=TV&status%5B%5D=finished-airing&language%5B%5D=sub
 *  &rating%5B%5D=G&sort=release-date
 *
 * - keyword, type (plain empty), sort always present
 * - genre, season, year, term_type, status, language, rating use bracket [] append
 * - genres API param is comma-separated → split into repeated genre[]
 * - page only appended when > 1
 */
const buildFilterUrl = (params = {}) => {
    const url = new URL(`${BASE_URL}/filter`);

    // Always present (empty string = "all")
    url.searchParams.set("keyword", params.q || "");
    url.searchParams.set("type", "");               // plain type= (non-bracket)
    url.searchParams.set("sort", params.sort || "default");

    if (params.score) url.searchParams.set("score", params.score);
    if (params.start_date) url.searchParams.set("start_date", params.start_date);
    if (params.end_date) url.searchParams.set("end_date", params.end_date);
    if (params.page && Number(params.page) > 1)
        url.searchParams.set("page", params.page);

    // Bracket params — accepts string, comma-separated string, or array
    // Each value is appended separately so the site receives year[]=2017&year[]=2014 (not year[]=2017,2014)
    const appendEach = (key, val) => {
        if (!val || (Array.isArray(val) && !val.length)) return;
        [].concat(val)                          // normalise string/array → array
            .flatMap(v => v.split(","))           // handle any residual comma-separation
            .map(v => v.trim())
            .filter(Boolean)
            .forEach(v => url.searchParams.append(key, v));
    };

    appendEach("genre[]", params.genres);
    appendEach("season[]", params.season);
    appendEach("year[]", params.year);
    appendEach("term_type[]", params.type);
    appendEach("status[]", params.status);
    appendEach("language[]", params.language);
    appendEach("rating[]", params.rated);
    if (params.ep_min) url.searchParams.set("ep_min", params.ep_min);
    if (params.ep_max) url.searchParams.set("ep_max", params.ep_max);
    appendEach("source[]", params.source);

    return url.toString();
};

/**
 * Extracts active filters from the final request URL for the response.
 * Returns { filterName: value } — multi-value params become arrays.
 */
const extractSearchFilters = (requestUrl) => {
    const u = new URL(requestUrl);
    const filters = {};

    for (const [raw, key] of Object.entries(FILTER_PARAM_MAP)) {
        if (key === "q" || key === "page") continue; // returned separately

        const values = u.searchParams.getAll(raw).filter(Boolean);
        if (!values.length) continue;

        filters[key] = values.length === 1 ? values[0] : values;
    }

    return filters;
};

// --- Main ---

const getSearchResults = async (params = {}) => {
    const requestUrl = buildFilterUrl(params);
    return searchCache.getOrSet(`search:${requestUrl}`, () => fetchSearchResults(params, requestUrl));
};

const fetchSearchResults = async (params, requestUrl) => {
    try {
        const { data: html } = await get(requestUrl);
        const $ = cheerio.load(html);

        // ── Anime list ─────────────────────────────────────────────────────
        // #list-items .item → poster/id from .ani.poster a, episodes from .left spans

        const animes = $("#list-items .item").map((_, el) => {
            const item = $(el);
            const posterA = item.find(".ani.poster a").first();
            const href = posterA.attr("href") || "";
            const nameEl = item.find("a.name.d-title");
            const ratingEl = item.find(".m-item.rated span").first();

            return {
                id: extractAnimeId(href),
                name: nameEl.text().trim(),
                jname: nameEl.attr("data-jp") || "",
                poster: posterA.find("img").attr("src") || "",
                duration: "",          // not present in filter card HTML
                type: item.find(".ani.poster .right").text().trim(),
                rating: ratingEl.text().trim(),
                episodes: {
                    sub: parseEpCount($, el, "sub"),
                    dub: parseEpCount($, el, "dub"),
                },
            };
        }).get();

        // ── Most popular (sidebar) ─────────────────────────────────────────
        // aside.sidebar .scaff.side.items.md a.item
        // dots: [0]=score  [1]=type  [2]=duration

        const mostPopularAnimes = $("aside.sidebar .scaff.side.items.md a.item")
            .map((_, el) => {
                const item = $(el);
                const nameEl = item.find(".name.d-title");
                const dots = item.find(".meta .dot");

                return {
                    id: extractAnimeId(item.attr("href") || ""),
                    name: nameEl.text().trim(),
                    jname: nameEl.attr("data-jp") || "",
                    poster: item.find(".poster img").attr("src") || "",
                    type: dots.eq(1).text().trim(),
                    episodes: { sub: null, dub: null },
                };
            }).get();

        // ── Pagination ─────────────────────────────────────────────────────
        // ul.pagination li.page-item — skip non-numeric items (…, ›, »)

        let currentPage = Number(params.page) || 1;
        let totalPages = 1;

        $("ul.pagination .page-item").each((_, el) => {
            const li = $(el);
            const text = li.find("a").text().trim();
            if (!/^\d+$/.test(text)) return;

            const num = parseInt(text);
            totalPages = Math.max(totalPages, num);

            if (li.hasClass("active")) currentPage = num;
        });

        // ── Search query & filters ─────────────────────────────────────────

        const searchQuery = params.q || "";
        const searchFilters = extractSearchFilters(requestUrl);

        return {
            success: true,
            data: {
                animes,
                mostPopularAnimes,
                currentPage,
                totalPages,
                hasNextPage: currentPage < totalPages,
                searchQuery,
                searchFilters,
            },
        };
    } catch (error) {
        // console.error(error);
        return { success: false, message: error.message };
    }
};

module.exports = getSearchResults;