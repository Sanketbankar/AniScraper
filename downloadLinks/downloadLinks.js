"use strict";

const axios = require("axios");
const cheerio = require("cheerio");
const { SimpleCache } = require("../utils/simpleCache");

const BASE_URL = "https://anineko.to";

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    Referer: `${BASE_URL}/`,
};

// Download-mirror links (otakuhg.site, playmogo.com, etc.) don't carry the
// same tight signed-URL expiry the Direct/HLS providers do, but they're
// still third-party and can change — keep this short enough that a dead
// link doesn't linger for long, without re-scraping the page on every
// single click either.
const downloadLinksCache = new SimpleCache(10 * 60 * 1000);

// anineko.to renders EVERY tab's download links into the page at once —
// `.nv-download-group[data-nv-download-group="X"]` exists for every tab
// regardless of which one currently has `is-active`; that class only
// controls which panel is visible client-side. So there's no "how do we
// get the inactive tabs' links" problem: one page fetch already has all
// of them, we just read every group instead of only the active one.
// Strips a trailing short alphanumeric disambiguation suffix our own
// scraper's slugs carry (e.g. "one-piece-odmau" -> "one-piece") — used
// only as a fallback. Confirmed by direct testing: anineko.to doesn't
// always use the same suffix our own site does for the same anime (its
// One Piece page is plain "one-piece", no suffix at all), so the exact
// animeEpisodeId that works on our own site can still 404 on theirs.
const stripDisambiguationSuffix = (animeId) => animeId.replace(/-[a-z0-9]{3,8}$/i, "");

const fetchDownloadPage = async (path) => {
    const { data: html } = await axios.get(`${BASE_URL}/download/${path}`, {
        headers: HEADERS,
        timeout: 12000,
    });
    return html;
};

// These mirror links (otakuhg.site, playmogo.com, and whatever else
// anineko.to happens to list) are third-party pages that go dead, get
// rate-limited, or start showing a "Downloads disabled" page independent
// of anineko.to's own listing still showing them — the scraped page
// being correct doesn't mean the LINK still is. This confirms each one
// actually opens to a real page before it's ever shown on the frontend.
//
// A HEAD request first (cheap — no body), falling back to a small
// ranged GET for any mirror that rejects HEAD outright (some of these
// sites do). Deliberately shallow: this confirms the page loads (a real
// 2xx/3xx, not a dead link), not that the specific wording on the page
// says "ready to download" — mirror sites all phrase that differently,
// and trying to content-sniff every possible variant would be far more
// fragile than just confirming the link itself still resolves.
async function isLinkReachable(url) {
    try {
        const res = await axios.head(url, {
            headers: HEADERS,
            timeout: 5000,
            validateStatus: (status) => status >= 200 && status < 400,
        });
        return res.status >= 200 && res.status < 400;
    } catch {
        try {
            const res = await axios.get(url, {
                headers: { ...HEADERS, Range: "bytes=0-500" },
                timeout: 5000,
                validateStatus: (status) => (status >= 200 && status < 400) || status === 206,
            });
            return res.status < 400;
        } catch {
            return false;
        }
    }
}

// Checks every link across every category CONCURRENTLY (not category by
// category, not link by link) — validating, say, 20 links total costs
// roughly the same wall-clock time as validating one. Categories that
// end up with zero surviving links are dropped entirely rather than
// shown as an empty tab.
async function filterReachableCategories(categories) {
    const allLinks = categories.flatMap((cat) => cat.links);
    if (allLinks.length === 0) return categories;

    const results = await Promise.all(allLinks.map((link) => isLinkReachable(link.url)));
    const reachableByUrl = new Map(allLinks.map((link, i) => [link.url, results[i]]));

    return categories
        .map((cat) => ({ ...cat, links: cat.links.filter((link) => reachableByUrl.get(link.url)) }))
        .filter((cat) => cat.links.length > 0);
}

// anineko.to renders EVERY tab's download links into the page at once —
// `.nv-download-group[data-nv-download-group="X"]` exists for every tab
// regardless of which one currently has `is-active`; that class only
// controls which panel is visible client-side. So there's no "how do we
// get the inactive tabs' links" problem: one page fetch already has all
// of them, we just read every group instead of only the active one.
const _getDownloadLinks = async (animeEpisodeId) => {
    try {
        const match = animeEpisodeId.match(/^(.+)\/(ep-\d+)$/);
        if (!match) {
            return { success: false, message: "Invalid format. Expected: anime-slug/ep-{number}" };
        }
        const [, animeId, epPart] = match;

        const parseCategories = (html) => {
            const $ = cheerio.load(html);
            const card = $("#download-links .nv-download-card").first();
            if (card.length === 0) return [];

            const categories = [];
            card.find(".nv-download-tabs > .nv-download-tab").each((_, tabEl) => {
                const $tab = $(tabEl);
                const key = $tab.attr("data-nv-download-tab");
                let label = $tab.text().trim().replace(/\s+/g, " ");
                // anineko.to's own site has a typo here — "Sort Sub" is
                // clearly meant to say "Soft Sub" (the counterpart to
                // "Hard Sub"), not some other actual category.
                if (/^sort\s*sub$/i.test(label)) label = "Soft Sub";
                if (!key) return;

                const group = card.find(`.nv-download-group[data-nv-download-group="${key}"]`).first();
                const links = [];
                group.find("article.nv-download-server").each((__, articleEl) => {
                    const $article = $(articleEl);
                    const name = $article.find(".nv-download-provider strong").first().text().trim();
                    const url = $article.find("a.nv-download-link").first().attr("href");
                    if (name && url) links.push({ name, url });
                });

                categories.push({ key, label, links });
            });
            return categories;
        };

        let categories = [];
        try {
            const html = await fetchDownloadPage(`${animeId}/${epPart}`);
            categories = parseCategories(html);
        } catch (err) {
            if (err.response?.status && err.response.status !== 404) {
                console.warn(`[downloadLinks] ${animeEpisodeId} failed with HTTP ${err.response.status}:`, err.message);
            }
            // Any failure here (404 or otherwise) is worth trying the
            // suffix-stripped fallback for — fall through below rather
            // than only doing so for a literal 404.
        }

        // Retry with our disambiguation suffix stripped if the first
        // attempt either failed outright OR came back with zero
        // categories — anineko.to doesn't always use the same suffix our
        // own site does for the same anime (confirmed: One Piece is
        // "one-piece" on theirs, "one-piece-odmau" on ours), and some
        // sites return 200 OK with a "not found"-style page instead of a
        // real 404 status, which would otherwise skip this fallback
        // entirely and just report "no downloads" for the wrong reason.
        if (categories.length === 0) {
            const strippedId = stripDisambiguationSuffix(animeId);
            if (strippedId !== animeId) {
                try {
                    const html = await fetchDownloadPage(`${strippedId}/${epPart}`);
                    categories = parseCategories(html);
                } catch (err) {
                    console.warn(`[downloadLinks] ${animeEpisodeId} fallback (${strippedId}/${epPart}) also failed:`, err?.response?.status ?? err.message);
                }
            }
        }

        if (categories.length === 0) {
            console.info(`[downloadLinks] ${animeEpisodeId}: no download categories found (anineko.to may not have this anime/episode)`);
        }

        // Validate every link is actually reachable AFTER all scraping/
        // fallback attempts above are done — no point spending time
        // checking links from an attempt we're about to discard anyway.
        //
        // Capped at a hard deadline — without this, even ONE slow or
        // hanging mirror link (up to 10s: 5s HEAD + 5s GET fallback) held
        // up the entire response, stacked on top of the scrape's own 12s
        // timeout above. That's a genuinely long, unbounded wait that can
        // feel stuck on "Loading download links..." with no feedback.
        // Falling back to the unvalidated categories if this doesn't
        // finish in time — showing links that might include one dead one
        // is a better outcome than showing nothing at all.
        const reachableCategories = await Promise.race([
            filterReachableCategories(categories),
            new Promise((resolve) => setTimeout(() => resolve(categories), 6000)),
        ]);
        if (reachableCategories.length < categories.length) {
            const droppedCount = categories.reduce((sum, c) => sum + c.links.length, 0)
                - reachableCategories.reduce((sum, c) => sum + c.links.length, 0);
            console.info(`[downloadLinks] ${animeEpisodeId}: dropped ${droppedCount} dead/unreachable link(s)`);
        }

        return { success: true, data: { categories: reachableCategories } };
    } catch (err) {
        console.warn(`[downloadLinks] ${animeEpisodeId} unexpected failure:`, err.message);
        return { success: false, message: err.message };
    }
};

const getDownloadLinks = (animeEpisodeId) => {
    return downloadLinksCache.getOrSet(animeEpisodeId, () => _getDownloadLinks(animeEpisodeId));
};

module.exports = getDownloadLinks;
