const axios = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const animeInfoCache = new SimpleCache(1800000);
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

const extractAnimeId = (url = "") => {
    const parts = url.split("/").filter(Boolean);
    return parts[parts.length - 1] || "";
};

const extractBackgroundImage = (style = "") =>
    style.match(/url\(["']?(.*?)["']?\)/i)?.[1] || "";

/**
 * Parses sidebar anime cards.
 * Two dot layouts:
 *   withScore=true  → dot[0]=score  dot[1]=type  dot[2]=eps        (Trending)
 *   withScore=false → dot[0]=type   dot[1]=eps   dot[2]=date       (Recommended / Related)
 */
const parseSidebarItems = ($, container, withScore = false) =>
    container.find("a.item").map((_, el) => {
        const item = $(el);
        const nameEl = item.find(".name.d-title");
        const dots = item.find(".meta .dot");

        const typeIdx = withScore ? 1 : 0;
        const epsIdx = withScore ? 2 : 1;
        const dateIdx = withScore ? null : 2;

        const rawEps = dots.eq(epsIdx).text().trim();
        const totalEpisodes = rawEps.replace(/\s*eps\s*/i, "").trim();

        return {
            id: extractAnimeId(item.attr("href") || ""),
            poster: item.find(".poster img").attr("src") || "",
            name: nameEl.text().trim(),
            jname: nameEl.attr("data-jp") || "",
            type: dots.eq(typeIdx).text().trim(),
            episodes: {
                sub: totalEpisodes || "",
                dub: totalEpisodes || "",
            },
            totalEpisodes,
            ...(dateIdx !== null && { date: dots.eq(dateIdx).text().trim() }),
        };
    }).get();

// Fetch seasons from API — injected into #ani-seasons via api/seasons/{id}
// Structure: .seasons.swiper-wrapper > a[href][style="background-image: url(...)"] > .name
const fetchSeasons = async (animeNumericId) => {
    try {
        const { data } = await get(
            `${BASE_URL}/api/seasons/${animeNumericId}`,
            AJAX_HEADERS
        );
        if (data?.status !== 200 || !data?.result) return [];

        const $ = cheerio.load(data.result);

        return $(".seasons.swiper-wrapper a").map((_, el) => {
            const a = $(el);
            return {
                id: extractAnimeId(a.attr("href") || ""),
                poster: extractBackgroundImage(a.attr("style") || ""),
                name: a.find(".name").text().trim(),
                title: a.find(".name").text().trim(),
                isCurrent: a.closest(".swiper-slide").hasClass("active") || a.closest(".swiper-slide").hasClass("swiper-slide-active"),
            };
        }).get().filter((s) => s.id);
    } catch {
        return [];
    }
};

// Fetch total episodes from AJAX episode list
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

// Fetch related animes from the watch-order API (injects #w-related dynamically)
// Cards use .flexserieslist class; dots: dot[0]=type  dot[1]=eps  dot[2]=date
const fetchRelatedAnimes = async (animeNumericId) => {
    try {
        const { data } = await get(
            `${BASE_URL}/api/watch-order/${animeNumericId}`,
            AJAX_HEADERS
        );
        if (data?.status !== 200 || !data?.result) return [];

        const $ = cheerio.load(data.result);

        return $("#w-related a.item, .flexserieslist").map((_, el) => {
            const item = $(el);
            const nameEl = item.find(".name.d-title");
            const dots = item.find(".meta .dot");
            const href = item.find("a").first().attr("href") || item.attr("href") || "";

            const rawEps = dots.eq(1).text().trim();

            const totalEpisodes = rawEps
                .replace(/\s*eps\s*/i, "")
                .split("-")[0]
                .trim();

            return {
                id: extractAnimeId(href),
                poster: item.find(".poster img").attr("src") || "",
                name: nameEl.text().trim(),
                jname: nameEl.attr("data-jp") || "",
                type: dots.eq(0).text().trim(),
                episodes: {
                    sub: totalEpisodes || "",
                    dub: totalEpisodes || "",
                },
                totalEpisodes,
                date: dots.eq(2).text().trim(),
            };
        }).get().filter((a) => a.id);
    } catch {
        return [];
    }
};

// --- Main ---

const _getAnimeInfo = async (animeId) => {
    try {
        const { data: html } = await get(`${BASE_URL}/watch/${animeId}`);
        const $ = cheerio.load(html);

        // ── Main Info ──────────────────────────────────────────────────────

        const binfo = $(".binfo");
        const info = binfo.find(".info");
        const metaIcons = info.find(".meta.icons.mb-3");

        const titleEl = info.find("h1.title.d-title").first();

        const name = titleEl.text().trim();
        const jname = titleEl.attr("data-jp") || "";
        const poster = binfo.find(".poster img").attr("src") || "";
        const description = info.find(".synopsis.mb-3 .content").text().replace(/\s+/g, " ").trim();
        const rating = metaIcons.find("i.rating").text().trim();
        const quality = metaIcons.find("i.quality").text().trim();

        // ── Meta details ───────────────────────────────────────────────────

        let type = "", aired = "", status = "", malscore = "", duration = "";
        const genres = [], studios = [], producers = [];

        $(".binfo .bmeta .meta div").each((_, el) => {
            const div = $(el);
            const label = div.clone().children().remove().end().text().trim().replace(/:$/, "").toLowerCase();
            const value = div.find("span").first().text().trim();

            if (!type && label === "type") type = value;
            if (!aired && label === "aired") aired = value;
            if (!status && label === "status") status = value;
            if (!malscore && label === "mal") malscore = value;
            if (!duration && label === "duration") duration = value;

            if (label === "genres" && genres.length === 0) {
                div.find("a").each((_, a) => {
                    const g = $(a).text().trim();
                    if (g) genres.push(g);
                });
            }

            if (label === "studios") {
                div.find('a[itemprop="director"]').each((_, a) => {
                    const name =
                        $(a).find("span").text().trim() ||
                        $(a).text().trim();

                    if (name) studios.push(name);
                });
            }

            if (label === "producers") {
                div.find('a[itemprop="director"]').each((_, a) => {
                    const name =
                        $(a).find("span").text().trim() ||
                        $(a).text().trim();

                    if (name) producers.push(name);
                });
            }
        });

        // ── Numeric ID (needed for all AJAX calls) ─────────────────────────

        const animeNumericId = $("#watch-main").attr("data-id");

        // ── Parallel async fetches ─────────────────────────────────────────

        const [totalEpisodes, relatedAnimes, seasons] = await Promise.all([
            animeNumericId ? fetchTotalEpisodes(animeNumericId) : Promise.resolve(0),
            animeNumericId ? fetchRelatedAnimes(animeNumericId) : Promise.resolve([]),
            animeNumericId ? fetchSeasons(animeNumericId) : Promise.resolve([]),
        ]);

        // ── mostPopularAnimes — Trending section (static, in #watch-order) ─

        let mostPopularAnimes = [];
        $("#watch-order .w-side-section").each((_, section) => {
            if ($(section).find(".head .title").text().trim().toLowerCase() === "trending") {
                mostPopularAnimes = parseSidebarItems($, $(section).find(".body"), true);
            }
        });

        // ── recommendedAnimes — #watch-second sidebar ──────────────────────

        let recommendedAnimes = [];
        $("#watch-second .sidebar .w-side-section").each((_, section) => {
            if ($(section).find(".head .title").text().trim().toLowerCase() === "recommended") {
                recommendedAnimes = parseSidebarItems($, $(section).find(".body"), false);
            }
        });


        return {
            success: true,
            data: {
                anime: {
                    info: {
                        id: animeId,
                        name,
                        jname,
                        poster,
                        description,
                        stats: {
                            rating,
                            quality,
                            episodes: { sub: totalEpisodes, dub: totalEpisodes },
                            type,
                            duration,
                        },
                    },
                    moreInfo: {
                        aired,
                        genres,
                        status,
                        malscore,
                        studios: studios.join(", "),
                        producers,
                        duration,
                    },
                },
                mostPopularAnimes,
                recommendedAnimes,
                relatedAnimes,
                seasons,
            },
        };
    } catch (error) {
        // console.error(error);
        return { success: false, message: error.message };
    }
};

const getAnimeInfo = (animeId) => {
    const cacheKey = animeId;
    return animeInfoCache.getOrSet(cacheKey, () => _getAnimeInfo(animeId));
};

module.exports = getAnimeInfo;