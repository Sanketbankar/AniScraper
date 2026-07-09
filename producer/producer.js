const axios   = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const producerCache = new SimpleCache(1800000);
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
const get = (url, headers = BASE_HEADERS) => mirrorGet(url, headers);

// --- Helpers ---

const parseEpCount = ($, el, cls) =>
    parseInt($(el).find(`.ep-status.${cls} span`).text().replace(/\D/g, "")) || 0;


// --- Main ---

const _getProducerAnimes = async (name, page = 1) => {
    try {
        const pageNum = Number(page) || 1;
        const url = pageNum > 1
            ? `${BASE_URL}/producer/${name}?page=${pageNum}`
            : `${BASE_URL}/producer/${name}`;

        // Fetch producer page + home page (for top10) + top airing (for ep data) in parallel
        const [{ data: html }, homeRes, topAiringRes] = await Promise.all([
            get(url),
            get(`${BASE_URL}/home`),
            get(`${BASE_URL}/filter?keyword=&type=&status%5B%5D=currently-airing&sort=score`),
        ]);

        const $         = cheerio.load(html);
        const $home     = cheerio.load(homeRes.data);
        const $topAiring = cheerio.load(topAiringRes.data);

        // ── Producer name ──────────────────────────────────────────────────
        const producerName =
            $(".head-title").text().trim() ||
            $("h1").first().text().trim()  ||
            name;

        // ── Anime list ─────────────────────────────────────────────────────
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

        // ── Top 10 — from home page (producer page has no #top-anime) ─────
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

        // ── topAiringAnimes — from filter page (has full ep-status card structure) ──
        // Using currently-airing filter so ep data (sub/dub/total) is available
        const topAiringAnimes = $topAiring("#list-items .item").slice(0, 5).map((i, el) => {
            const item    = $topAiring(el);
            const posterA = item.find(".ani.poster a").first();
            const href    = posterA.attr("href") || "";
            const nameEl  = item.find("a.name.d-title");
            const sub     = parseInt(item.find(".ep-status.sub span").text().replace(/\D/g, "")) || 0;
            const dub     = parseInt(item.find(".ep-status.dub span").text().replace(/\D/g, "")) || 0;
            const total   = parseInt(item.find(".ep-status.total span").text().replace(/\D/g, "")) || 0;
            return {
                rank:          i + 1,
                id:            extractAnimeId(href),
                name:          nameEl.text().trim(),
                jname:         nameEl.attr("data-jp") || "",
                poster:        posterA.find("img").attr("src") || "",
                type:          item.find(".ani.poster .right").text().trim(),
                episodes:      { sub, dub },
                totalEpisodes: total,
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
                producerName,
                animes,
                top10Animes,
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

const getProducerAnimes = (name, page = 1) => {
    const cacheKey = `${name}:${page}`;
    return producerCache.getOrSet(cacheKey, () => _getProducerAnimes(name, page = 1));
};

module.exports = getProducerAnimes;