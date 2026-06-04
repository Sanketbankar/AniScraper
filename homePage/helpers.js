// ─── Utilities ───────────────────────────────────────────────────────────────

function extractAnimeId(url = "") {
    const match = url.match(/\/watch\/([^/]+)/);
    return match ? match[1] : "";
}

function extractPosterFromStyle(style = "") {
    return style.match(/url\(['"]?(.*?)['"]?\)/)?.[1] || "";
}

// ─── Parsers ──────────────────────────────────────────────────────────────────

function parseAnimeItems($, selector) {
    const animes = [];

    $(selector).each((index, el) => {
        const posterDiv = $(el).find(".ani.poster");
        const info = $(el).find(".info");
        const nameEl = info.find(".name.d-title");
        const spans = posterDiv.find(".left span");

        animes.push({
            rank: index + 1,
            id: extractAnimeId(posterDiv.find("a").attr("href") || ""),
            name: nameEl.text().trim(),
            jname: nameEl.attr("data-jp")?.trim() || "",
            poster: posterDiv.find("img").attr("src") || posterDiv.find("img").attr("data-src") || "",
            episodes: {
                sub: spans.eq(0).text().trim() || null,
                dub: spans.eq(1).text().trim() || null,
            },
            totalEpisodes: spans.eq(2).text().trim() || null,
            type: posterDiv.find(".right").text().trim() || null,
        });
    });

    return animes;
}

function parseTop10Animes($, container, cardSelector) {
    const animes = [];

    container.find(cardSelector).each((_, el) => {
        const item = $(el);
        const info = item.find(".info");
        const nameEl = info.find(".name.d-title");
        const rankMatch = (item.attr("class") || "").match(/rank(\d+)/);

        animes.push({
            rank: rankMatch ? Number(rankMatch[1]) : null,
            id: extractAnimeId(item.attr("href") || ""),
            name: nameEl.text().trim(),
            jname: nameEl.attr("data-jp")?.trim() || "",
            poster: item.find(".poster img").attr("src") || "",
            episodes: {
                sub: info.find(".ep-status.sub").text().trim() || null,
                dub: info.find(".ep-status.dub").text().trim() || null,
            },
            type: info.find(".meta").clone().find(".ep-wrap").remove().end().text().trim() || null,
        });
    });

    return animes;
}

function parseTopAnimeLists($, container, cardSelector) {
    const animes = [];

    container.find(cardSelector).each((index, el) => {
        const item = $(el);
        const info = item.find(".info");
        const nameEl = info.find(".name.d-title");
        const meta = info.find(".meta.one-line");

        animes.push({
            rank: index + 1,
            id: extractAnimeId(item.attr("href") || ""),
            name: nameEl.text().trim(),
            jname: nameEl.attr("data-jp")?.trim() || "",
            poster:
                item.find(".poster img").attr("src") ||
                item.find(".poster img").attr("data-src") ||
                "",
            episodes: {
                sub: meta.find(".ep-status.sub").text().trim() || null,
                dub: meta.find(".ep-status.dub").text().trim() || null,
            },
            type: meta.children("span").not(".ep-wrap").eq(0).text().trim() || null,
        });
    });

    return animes;
}

/**
 * Parses a flat list of anime card elements that use the `.ani.poster` + `.info`
 * structure but expose sub/dub/total via `.ep-status.*` classes instead of
 * positional `<span>` elements (used by mostPopular and topAiring sections).
 *
 * @param {import("cheerio").CheerioAPI} $ - Cheerio instance loaded with the page
 * @param {string} selector - CSS selector for individual card elements
 * @param {number} [limit] - Optional max number of items to return
 */
function parseEpStatusAnimes($, selector, limit) {
    const animes = [];

    const items = limit ? $(selector).slice(0, limit) : $(selector);

    items.each((index, el) => {
        const posterDiv = $(el).find(".ani.poster");
        const info = $(el).find(".info");
        const nameEl = info.find(".name.d-title");

        animes.push({
            rank: index + 1,
            id: extractAnimeId(posterDiv.find("a").attr("href") || ""),
            name: nameEl.text().trim(),
            jname: nameEl.attr("data-jp")?.trim() || "",
            poster: posterDiv.find("img").attr("src") || "",
            episodes: {
                sub: posterDiv.find(".ep-status.sub").text().trim() || null,
                dub: posterDiv.find(".ep-status.dub").text().trim() || null,
            },
            totalEpisodes: posterDiv.find(".ep-status.total").text().trim() || null,
            type: posterDiv.find(".right").text().trim() || null,
        });
    });

    return animes;
}

// ─── Exports ──────────────────────────────────────────────────────────────────

module.exports = {
    extractAnimeId,
    extractPosterFromStyle,
    parseAnimeItems,
    parseTop10Animes,
    parseTopAnimeLists,
    parseEpStatusAnimes,
};