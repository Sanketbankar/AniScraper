const axios = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const scheduleCache = new SimpleCache(1200000);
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
    Accept: "application/json, text/javascript, */*; q=0.01",
    "X-Requested-With": "XMLHttpRequest",
    Referer: `${BASE_URL}/home`,
};

const { mirrorGet } = require("../utils/mirrorFetch");
const get = (url, headers = BASE_HEADERS) => mirrorGet(url, headers, { timeout: 30000 });

const extractAnimeId = (href = "") => {
    const match = href.match(/\/watch\/([^/?#]+)/);
    return match ? match[1] : "";
};

const timestampToTime = (timestamp) => {
    if (!timestamp) return "";

    return new Date(timestamp * 1000).toLocaleTimeString(
        "en-GB",
        {
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
            timeZone: "UTC",
        }
    );
};

const _getSchedule = async (date) => {
    try {
        if (!date) {
            return {
                success: false,
                message: "date query parameter is required",
            };
        }

        // Get available schedule dates
        const { data } = await get(
            `${BASE_URL}/ajax/schedule?tz=5.5`,
            AJAX_HEADERS
        );

        const $ = cheerio.load(data.result || "");

        let targetTimestamp = null;

        $(".day .inner").each((_, el) => {
            const timestamp = Number(
                $(el).attr("data-time")
            );

            const dayDate = new Date(
                timestamp * 1000
            )
                .toISOString()
                .split("T")[0];

            if (dayDate === date) {
                targetTimestamp = timestamp;
            }
        });

        if (!targetTimestamp) {
            return {
                success: false,
                message: `No schedule found for ${date}`,
            };
        }

        // Get anime schedule for that day
        const { data: scheduleData } = await get(
            `${BASE_URL}/ajax/schedule/date?tz=5.5&time=${targetTimestamp}`,
            AJAX_HEADERS
        );

        const html =
            scheduleData.result ||
            scheduleData.html ||
            "";

        const $$ = cheerio.load(html);

        const now = Math.floor(Date.now() / 1000);

        const scheduledAnimes = [];

        $$("a.item").each((_, el) => {
            const item = $$(el);

            const href =
                item.attr("href") || "";

            const id = extractAnimeId(href);

            const title =
                item.find(".d-title").first();

            const name = title.text().trim();

            const jname =
                title.attr("data-jp") || "";

            const epNumber =
                item.find(".ep-status span").first().text().trim() ||
                item.find(".ep span").first().text().trim() ||
                item.find(".ep-status").first().text().trim() ||
                item.find(".ep").first().text().trim() ||
                "";

            const episode = epNumber
                ? epNumber.replace(/Episode/i, "").trim()
                : "";

            // Try all possible timestamp locations
            const airingTimestamp = Number(
                item.attr("data-timestamp") ||
                item.attr("data-time") ||
                item.find("[data-timestamp]").attr("data-timestamp") ||
                item.find("[data-time]").attr("data-time") ||
                0
            );

            const time =
                airingTimestamp > 0
                    ? timestampToTime(
                        airingTimestamp
                    )
                    : (
                        item.find(".time")
                            .text()
                            .trim() ||
                        item.find(".airing-time")
                            .text()
                            .trim() ||
                        ""
                    );

            const secondsUntilAiring =
                airingTimestamp > 0
                    ? Math.max(
                        0,
                        airingTimestamp - now
                    )
                    : 0;

            scheduledAnimes.push({
                id,
                time,
                episode,
                name,
                jname,
                airingTimestamp,
                secondsUntilAiring,
            });
        });

        return {
            success: true,
            data: {
                scheduledAnimes,
            },
        };
    } catch (error) {
        // console.error(error);

        return {
            success: false,
            message: error.message,
        };
    }
};

const getSchedule = (date) => {
    const cacheKey = date || 'all';
    return scheduleCache.getOrSet(cacheKey, () => _getSchedule(date));
};

module.exports = getSchedule;