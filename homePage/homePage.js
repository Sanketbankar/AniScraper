const axios = require("axios");
const { HttpsProxyAgent } = require("https-proxy-agent");
const { SimpleCache } = require("../utils/simpleCache");
const homePageCache = new SimpleCache(600000);
const cheerio = require("cheerio");

const {
    extractAnimeId,
    extractPosterFromStyle,
    parseAnimeItems,
    parseTop10Animes,
    parseTopAnimeLists,
    parseEpStatusAnimes,
} = require("./helpers");

const BASE_URL = "https://anikototv.to";


/**
 * 🔥 PUT YOUR PROXY HERE
 * Format examples:
 * http://user:pass@ip:port
 * http://ip:port
 */
const PROXY = process.env.PROXY || ""; // recommended via env

const proxyAgent = PROXY ? new HttpsProxyAgent(PROXY) : null;

const BASE_HEADERS = {
    "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: `${BASE_URL}/`,
    "Accept-Encoding": "gzip, deflate, br",
    Connection: "keep-alive",
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
};

const AJAX_HEADERS = {
    ...BASE_HEADERS,
    Referer: `${BASE_URL}/home`,
    "X-Requested-With": "XMLHttpRequest",
};

// ─── Axios wrapper with proxy + timeout ───────────────────────────────

const { mirrorGet } = require("../utils/mirrorFetch");
// Manual retry loop replaced — mirrorGet already retries across all 5
// mirrors internally. proxyAgent (only active if PROXY env var is set)
// is still passed through for whichever mirror ends up being tried.
const get = (url, headers = BASE_HEADERS) =>
    mirrorGet(url, headers, { timeout: 20000, httpAgent: proxyAgent, httpsAgent: proxyAgent });

// ─── MAIN ─────────────────────────────────────────────────────────────

const _getHomePage = async () => {
    try {
        const [
            homeRes,
            mostViewedRes,
            trendingRes,
            topAiringRes,
            newUpcomingRes,
            mostFavoriteRes,
            newUpdatedRes,
        ] = await Promise.all([
            get(`${BASE_URL}/home`),
            get(`${BASE_URL}/most-viewed`),
            get(`${BASE_URL}/ajax/home/widget/trending?page=1`, AJAX_HEADERS),
            get(`${BASE_URL}/filter?keyword=&type=&status%5B%5D=currently-airing&sort=score`),
            get(`${BASE_URL}/status/not-yet-aired`),
            get(`${BASE_URL}/filter?keyword=&type=&year%5B%5D=2026&term_type%5B%5D=TV&sort=most-viewed`),
            get(`${BASE_URL}/filter?keyword=&type=&sort=latest-updated`),
        ]);

        const $ = cheerio.load(homeRes.data);
        const $trending = cheerio.load(trendingRes.data.result);
        const $mostViewed = cheerio.load(mostViewedRes.data);
        const $topAiring = cheerio.load(topAiringRes.data);
        const $newUpcoming = cheerio.load(newUpcomingRes.data);
        const $mostFavorite = cheerio.load(mostFavoriteRes.data);
        const $newUpdated = cheerio.load(newUpdatedRes.data);

        // ── Spotlight ────────────────────────────────────────────────

        const spotlightAnimes = [];

        $(".swiper-slide.item").each((index, el) => {
            const info = $(el).find(".info");
            const titleEl = info.find("h2.title.d-title");

            spotlightAnimes.push({
                rank: index + 1,
                id: extractAnimeId(info.find(".actions a").attr("href")),
                name: titleEl.text().trim(),
                jname: titleEl.attr("data-jp")?.trim() || "",
                type: info.find(".meta.icons i.type").text().trim(),
                description: info.find(".synopsis").text().trim(),
                poster: extractPosterFromStyle(
                    $(el).find(".image div").attr("style") || ""
                ),
                episodes: { sub: null, dub: null },
                otherInfo: [
                    info.find(".meta.icons i.rating").text().trim(),
                    info.find(".meta.icons i.date").text().trim(),
                    info.find(".meta.icons i.quality").text().trim(),
                ].filter(Boolean),
            });
        });

        // ── Trending ────────────────────────────────────────────────
        const trendingAnimes = parseAnimeItems($trending, ".item");

        // ── Episodes ────────────────────────────────────────────────
        const allEpisodeAnimes = parseAnimeItems($, ".ani.items .item");

        const latestEpisodeAnimes = allEpisodeAnimes
            .slice(0, 12)
            .map((a, i) => ({ ...a, rank: i + 1 }));

        const topUpcomingAnimes = allEpisodeAnimes
            .slice(12)
            .map((a, i) => ({ ...a, rank: i + 1 }));

        // ── Top 10 ──────────────────────────────────────────────────

        const top10Animes = { today: [], week: [], month: [] };

        $("#top-anime .tab-content").each((_, el) => {
            const section = $(el);
            const raw = section.attr("data-name")?.trim();
            if (!raw) return;

            const period = raw === "day" ? "today" : raw;
            if (period in top10Animes) {
                top10Animes[period] = parseTop10Animes(
                    $,
                    section,
                    ".scaff.side.items a"
                );
            }
        });

        // ── Lists ───────────────────────────────────────────────────

        const SECTION_MAP = {
            "new-release": "newRelease",
            "new-added": "newAdded",
            "completed": "latestCompletedAnimes",
        };

        const topAnimeLists = {
            newRelease: [],
            newAdded: [],
            latestCompletedAnimes: [],
        };

        $(".top-table").each((_, el) => {
            const section = $(el);
            const key = SECTION_MAP[section.attr("data-name")?.trim()];
            if (key) {
                topAnimeLists[key] = parseTopAnimeLists(
                    $,
                    section,
                    ".scaff.items a"
                );
            }
        });

        // ── Status Lists ────────────────────────────────────────────

        const mostPopularAnimes = parseEpStatusAnimes(
            $mostViewed,
            ".ani.items .item",
            5
        );

        const topAiringAnimes = parseEpStatusAnimes(
            $topAiring,
            ".ani.items .item",
            5
        );

        const newUpcoming = parseAnimeItems($newUpcoming, ".ani.items .item").slice(0, 5);
        const mostFavoriteAnimes = parseAnimeItems($mostFavorite, ".ani.items .item").slice(0, 5);
        const newUpdated = parseAnimeItems($newUpdated, ".ani.items .item").slice(0, 5);

        return {
            success: true,
            data: {
                spotlightAnimes,
                trendingAnimes,
                latestEpisodeAnimes,
                topUpcomingAnimes,
                top10Animes,
                ...topAnimeLists,
                mostPopularAnimes,
                topAiringAnimes,
                newUpcoming,
                mostFavoriteAnimes,
                newUpdated,
            },
        };
    } catch (error) {
        // console.error("ERROR:", error.message);
        return {
            success: false,
            message: error.message,
        };
    }
};

const getHomePage = () => {
    const cacheKey = 'home';
    return homePageCache.getOrSet(cacheKey, () => _getHomePage());
};

module.exports = getHomePage;