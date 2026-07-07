const axios = require("axios");
const cheerio = require("cheerio");

const BASE_URL = "https://anikototv.to";

const HEADERS = {
    "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
};

const getNextEpisodeSchedule = async (animeId) => {
    try {
        const { data: html } = await axios.get(
            `${BASE_URL}/watch/${animeId}`,
            {
                headers: HEADERS,
                timeout: 15000,
            }
        );

        const $ = cheerio.load(html);

        const countdown = $(".alert.next-episode .count-down");

        if (!countdown.length) {
            return {
                success: true,
                data: {
                    airingISOTimestamp: null,
                    airingTimestamp: null,
                    secondsUntilAiring: null,
                },
            };
        }

        const airingTimestamp = Number(
            countdown.attr("data-target")
        );

        if (!airingTimestamp) {
            return {
                success: true,
                data: {
                    airingISOTimestamp: null,
                    airingTimestamp: null,
                    secondsUntilAiring: null,
                },
            };
        }

        const now = Math.floor(Date.now() / 1000);

        return {
            success: true,
            data: {
                airingISOTimestamp: new Date(
                    airingTimestamp * 1000
                ).toISOString(),

                airingTimestamp,

                secondsUntilAiring: Math.max(
                    airingTimestamp - now,
                    0
                ),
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

module.exports = getNextEpisodeSchedule;