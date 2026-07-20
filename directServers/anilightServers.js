"use strict";

const axios = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const { filterPlayable } = require("../utils/validateStream");
const { createRateLimitGuard } = require("../utils/rateLimitGuard");
const { httpAgent, httpsAgent } = require("../utils/httpAgents");

const ANILIGHT_BASE = "https://api.anilight.live";
const ANILIGHT_REFERER = "https://anilight.live/";
const ANILIGHT_TTL_MS = 6 * 60 * 1000; // matches resolveDirectServers.js's outer cache — see that file for why
const anilightCache = new SimpleCache(ANILIGHT_TTL_MS);

// One guard shared across all three anilight providers (misa/misora/
// light) — they're all the same upstream service (anilight.live), just
// different provider ids, so a rate limit from one almost certainly
// applies to all three, not just the one that happened to trip it.
const anilightGuard = createRateLimitGuard("anilight");

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept: "application/json, text/plain, */*",
    Referer: ANILIGHT_REFERER,
};

// anilight.live has its own dedicated proxy — NOT nekowatch's. Confirmed by
// direct testing that this differs per provider:
//   - misa   → /api/lb/misa/proxy?url=...   (its own load-balanced path)
//   - misora → /api/proxy?url=...           (generic path)
//   - light  → /api/proxy?url=...           (generic path)
// Anything not explicitly "misa" falls through to the generic path.
const buildProxyUrl = (providerId, rawUrl) => {
    const encoded = encodeURIComponent(rawUrl);
    if (providerId === "misa") {
        return `${ANILIGHT_BASE}/api/lb/misa/proxy?url=${encoded}`;
    }
    return `${ANILIGHT_BASE}/api/proxy?url=${encoded}`;
};

const ANILIGHT_PROVIDERS = ["misa", "misora", "light"];

const fetchAnilightProvider = async (providerId, anilistId, episodeNumber, category) => {
    const url = `${ANILIGHT_BASE}/api/sources?id=${anilistId}&epNum=${episodeNumber}&type=${category}&providerId=${providerId}`;
    try {
        const { data } = await axios.get(url, { headers: HEADERS, timeout: 12000, httpAgent, httpsAgent });

        if (anilightGuard.checkResponse(data, `${providerId} (${category}), anilistId=${anilistId}`)) return [];
        if (!Array.isArray(data?.sources) || !data.sources.length) return [];

        // Track shape varies by provider — misa uses `url`, misora uses
        // `file`, light returns no tracks at all. Normalize to one field.
        const subtitles = (data.tracks || [])
            .map((t) => ({
                file: t.url || t.file || null,
                label: t.label || t.lang || "Subtitle",
                kind: "captions",
                default: !!t.default,
            }))
            .filter((t) => t.file);

        const introChapter = (data.chapters || []).find((c) => /intro|opening/i.test(c.title || ""));
        const outroChapter = (data.chapters || []).find((c) => /outro|ending/i.test(c.title || ""));

        return data.sources.map((src) => ({
            category,
            serverName: category === "dub" ? "Anilight-Dub" : "Anilight-Sub",
            url: buildProxyUrl(providerId, src.url),
            // Dedup key only — stripped before this object is returned to
            // the frontend. Needed because misa's proxy path
            // (/api/lb/misa/proxy) differs from misora/light's
            // (/api/proxy), so two providers resolving the exact same
            // underlying stream would otherwise produce two DIFFERENTLY
            // WRAPPED urls that look distinct even though the content
            // is identical — comparing the raw url instead catches that.
            _rawUrl: src.url,
            subtitles,
            intro: introChapter ? { start: introChapter.start, end: introChapter.end } : null,
            outro: outroChapter ? { start: outroChapter.start, end: outroChapter.end } : null,
            // Already anilight's own proxy — the frontend must NOT wrap
            // this again in our own HLS proxy (proxy/hlsProxy.js).
            preProxied: true,
        }));
    } catch (err) {
        return { error: String(err?.response?.status ?? err.code ?? err.message) };
    }
};

const _getAnilightServers = async (anilistId, episode) => {
    if (!anilistId) return [];
    return anilightCache.getOrSet(`anilight:${anilistId}:${episode}`, () => fetchAnilightServers(anilistId, episode));
};

// TEMPORARILY DISABLED — confirmed 404 on EVERY provider (misa/misora/
// light), EVERY category (sub/dub), across many different anime, every
// single time. That's not a rate limit or transient noise — something
// about this endpoint/request shape is genuinely wrong (a changed API,
// a wrong path, or a wrong id scheme), and every page load was wasting
// 6 requests and real time on guaranteed failures. Flip back to `false`
// once there's a fresh confirmed-working example from anilight.live's
// own site (DevTools → Copy as cURL on a real request while something
// is actually playing there) to fix the real cause against, rather than
// guessing at another endpoint shape blind.
// RE-ENABLED — confirmed via a real working request (id=2357, providerId=
// "light") that our endpoint/param shape was already correct: same path,
// same param names, "light" already matches our own provider list. The
// 100% failure rate seen earlier was for Naruto Shippuden/One Piece/
// Bleach/Solo Leveling specifically — all very long-running, mainstream
// titles anilight.live very plausibly just doesn't carry. A 404 for
// "not in this catalog" looks identical to a 404 for "wrong url" from
// the outside; this wasn't the latter.
const ANILIGHT_DISABLED = false;

const fetchAnilightServers = async (anilistId, episode) => {
    if (ANILIGHT_DISABLED) return [];

    if (anilightGuard.isLimited()) {
        if (anilightGuard.shouldLogStillLimited()) console.warn(`[anilight] still rate limited (${anilightGuard.remainingSeconds()}s remaining) — skipping anilight.live entirely for anilistId=${anilistId}`);
        return [];
    }

    const jobs = [];
    for (const providerId of ANILIGHT_PROVIDERS) {
        jobs.push(fetchAnilightProvider(providerId, anilistId, episode, "sub"));
        jobs.push(fetchAnilightProvider(providerId, anilistId, episode, "dub"));
    }

    const settled = await Promise.allSettled(jobs);
    const servers = settled
        .filter((r) => r.status === "fulfilled" && Array.isArray(r.value))
        .flatMap((r) => r.value);

    // One aggregated line instead of one console.warn per failed
    // provider/category combo (up to 6 for anilight) — see kittyServers.js
    // for the same reasoning: observability events are billed per line,
    // and per-provider logging was the actual volume driver.
    const failureCounts = {};
    for (const r of settled) {
        if (r.status === "fulfilled" && r.value?.error) {
            failureCounts[r.value.error] = (failureCounts[r.value.error] || 0) + 1;
        } else if (r.status === "rejected") {
            failureCounts["unhandled"] = (failureCounts["unhandled"] || 0) + 1;
        }
    }
    const failureSummary = Object.entries(failureCounts).map(([reason, count]) => `${reason}x${count}`).join(", ");
    if (failureSummary) console.warn(`[anilight] anilistId=${anilistId} ep=${episode}: failures — ${failureSummary}`);

    // Same cross-provider dedup as animexServers.js/anikuroServers.js —
    // misa/misora/light are three separate providers, but if any two
    // resolve to the exact same underlying stream, this stops both
    // surviving as separate-looking entries that are actually identical.
    // Keyed on the RAW url (_rawUrl), not the wrapped proxy url — misa's
    // proxy path differs from misora/light's, so two providers sharing
    // the same underlying stream would otherwise produce two differently-
    // wrapped urls that look distinct even though the content is the same.
    const seen = new Set();
    const deduped = servers
        .filter((s) => {
            const key = `${s.category}:${s._rawUrl}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .map(({ _rawUrl, ...rest }) => rest); // internal-only field, never sent to the frontend

    // Same validation every other HLS provider group already gets — a
    // provider being listed here only means fetchAnilightProvider's OWN
    // API call succeeded, not that the resulting stream is actually live.
    return filterPlayable(deduped);
};

module.exports = { getAnilightServers: _getAnilightServers };
