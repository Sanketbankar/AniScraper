"use strict";

const axios = require("axios");
const { filterPlayable } = require("../utils/validateStream");
const { createRateLimitGuard } = require("../utils/rateLimitGuard");
const { httpAgent, httpsAgent } = require("../utils/httpAgents");

const ANIKURO_BASE = "https://anikuro.ru";

// See utils/rateLimitGuard.js and animexServers.js — a service can
// return a normal 200 OK with an error-shaped body instead of throwing,
// which would otherwise look identical to "this provider/response just
// has no data" to code that only checks for an expected field. anikuro.ru
// hosts three of these endpoints below PLUS Senshi (senshiServers.js,
// which does NOT share this guard instance — a lockout triggered by
// AniKuro's 3-requests-per-episode fan-out has nothing to do with
// whether Senshi's single request is also currently limited, so each
// gets tracked independently even though they hit the same domain).
const anikuroGuard = createRateLimitGuard("anikuro");

// Used when AniKuro's own response doesn't specify any upstream headers
// at all (confirmed happens on the animepower endpoint — see
// fetchAnimePower below). anikuro.ru is the safest default referer/origin
// since these streams are being resolved through AniKuro's own API in
// the first place, not scraped independently.
const FALLBACK_REFERER = `${ANIKURO_BASE}/`;

// Three separate AniKuro endpoints, all folded into ONE "Kuro" group —
// same displayed serverName regardless of which of the three actually
// resolved (Kuro-Sub / Kuro-Dub), matching how the Direct tab already
// treats Senshi as a single source rather than exposing anikuro.ru's own
// internal provider split.
const kuroName = (category) => (category === "dub" ? "Kuro-Dub" : "Kuro-Sub");

const mapSubtitles = (subs) =>
    Array.isArray(subs)
        ? subs
            .filter((s) => s?.url || s?.file)
            .map((s) => ({
                file: s.url || s.file,
                label: s.label || s.lang || s.language || "English",
                kind: "captions",
                default: !!s.default,
            }))
        : [];

// Both AniKuro endpoints can return MULTIPLE entries in `sources[]` per
// variant — sometimes genuinely different quality renditions (e.g.
// animepower's 1080p/720p), sometimes just the same url repeated (seen
// in confirmed anikoto/animix responses). Previously only `sources[0]`
// was ever used, silently dropping every other rendition. This expands
// ALL of them, deduped by url so true repeats collapse to one entry —
// only genuinely distinct streams survive.
//
// Quality only gets appended to the display name when there's more than
// one DISTINCT quality among the survivors — a single source, or several
// that all happen to report the same quality string, would otherwise
// get a redundant "(default)" suffix that doesn't disambiguate anything.
const expandSources = (sources) => {
    if (!Array.isArray(sources)) return [];
    const seenUrls = new Set();
    const deduped = [];
    for (const s of sources) {
        if (!s?.url || seenUrls.has(s.url)) continue;
        seenUrls.add(s.url);
        deduped.push(s);
    }
    const distinctQualities = new Set(deduped.map((s) => s.quality).filter((q) => q && q !== "default"));
    const shouldLabelQuality = distinctQualities.size > 1;
    return deduped.map((s) => ({ url: s.url, qualityLabel: shouldLabelQuality ? s.quality : null }));
};

// `/api/v1/sources/{provider}/{anilistId}:{episode}` — used for both
// "anikoto" and "animix" (same response shape, just a different
// `provider` in the path). Both resolve through AniKuro's own
// proxy.anikuro.ru domain, which bakes the correct upstream referer
// into the URL itself (base64-encoded alongside the real target, e.g.
// "<upstream-m3u8>|<upstream-referer>") — same idea as Senshi's own
// proxy, so these are preProxied and play directly with no extra
// client-side header handling.
const fetchSourcesProvider = async (provider, anilistId, episodeNumber) => {
    const servers = [];
    try {
        const { data } = await axios.get(
            `${ANIKURO_BASE}/api/v1/sources/${provider}/${anilistId}:${episodeNumber}`,
            { timeout: 12000, httpAgent, httpsAgent }
        );

        if (anikuroGuard.checkResponse(data, `sources/${provider}, anilistId=${anilistId}`)) return servers;
        if (!data?.ok) return servers;
        const normalized = Array.isArray(data?.data?.normalized) ? data.data.normalized : [];

        for (const entry of normalized) {
            const category = entry?.variant === "dub" ? "dub" : "sub";
            const subtitles = mapSubtitles(entry.subtitles);

            for (const { url, qualityLabel } of expandSources(entry?.sources)) {
                servers.push({
                    category,
                    serverName: qualityLabel ? `${kuroName(category)} ${qualityLabel}` : kuroName(category),
                    url,
                    preProxied: true, // proxy.anikuro.ru bakes the upstream referer into the URL itself — do NOT re-wrap in buildProxiedHlsUrl
                    subtitles,
                });
            }
        }
    } catch (err) {
        console.warn(`[anikuro:${provider}] anilistId=${anilistId} ep=${episodeNumber} failed:`, err?.response?.status ?? err.code ?? err.message);
    }
    return servers;
};

// `/api/v1/animepower/video/{anilistId}/{episode}` — a different path
// shape from sources/{provider} above (slash-joined, not colon-joined),
// but the same `data.data.normalized` response shape underneath.
//
// UNLIKE anikoto/animix above, this one's `sources[].url` is a RAW
// upstream CDN url (e.g. freevideoupload.xyz), not one of AniKuro's own
// proxy.anikuro.ru urls — confirmed by direct testing the response
// includes no proxy.anikuro.ru wrapping here at all. So this needs
// preProxied: false, which makes the frontend route it through its own
// HLS proxy (buildProxiedHlsUrl) with a referer instead of playing the
// url directly.
const fetchAnimePower = async (anilistId, episodeNumber) => {
    const servers = [];
    try {
        const { data } = await axios.get(
            `${ANIKURO_BASE}/api/v1/animepower/video/${anilistId}/${episodeNumber}`,
            { timeout: 12000, httpAgent, httpsAgent }
        );

        if (anikuroGuard.checkResponse(data, `animepower, anilistId=${anilistId}`)) return servers;
        if (!data?.ok) return servers;
        const normalized = Array.isArray(data?.data?.normalized) ? data.data.normalized : [];

        for (const entry of normalized) {
            const category = entry?.variant === "dub" ? "dub" : "sub";
            const subtitles = mapSubtitles(entry.subtitles);
            // entry.headers is `{}` in every confirmed animepower response
            // so far, meaning FALLBACK_REFERER always applies today — but
            // kept as separate origin/referer fields (not collapsed into
            // one) for the same reason as animexServers.js, in case a
            // future response ever does supply an Origin instead.
            const referer = entry?.headers?.Referer || (!entry?.headers?.Origin ? FALLBACK_REFERER : undefined);
            const origin = entry?.headers?.Origin || undefined;

            for (const { url, qualityLabel } of expandSources(entry?.sources)) {
                servers.push({
                    category,
                    serverName: qualityLabel ? `${kuroName(category)} ${qualityLabel}` : kuroName(category),
                    url,
                    referer,
                    origin,
                    preProxied: false,
                    subtitles,
                });
            }
        }
    } catch (err) {
        console.warn(`[anikuro:animepower] anilistId=${anilistId} ep=${episodeNumber} failed:`, err?.response?.status ?? err.code ?? err.message);
    }
    return servers;
};

// Bulk resolve — all three AniKuro endpoints in parallel, merged into
// one list. Same pattern as getSenshiServers: no separate per-click
// resolve step, everything comes back ready-to-play. filterPlayable then
// drops any candidate whose url doesn't actually serve a real m3u8 (a
// provider reporting "ok" only means ITS OWN API call worked, not that
// the resulting stream is still live).
const getAnikuroServers = async (anilistId, episodeNumber) => {
    if (!anilistId) return [];

    if (anikuroGuard.isLimited()) {
        if (anikuroGuard.shouldLogStillLimited()) console.warn(`[anikuro] still rate limited (${anikuroGuard.remainingSeconds()}s remaining) — skipping anikuro.ru entirely for anilistId=${anilistId}`);
        return [];
    }

    const [anikotoServers, animixServers, animePowerServers] = await Promise.all([
        fetchSourcesProvider("anikoto", anilistId, episodeNumber),
        fetchSourcesProvider("animix", anilistId, episodeNumber),
        fetchAnimePower(anilistId, episodeNumber),
    ]);

    const servers = [...anikotoServers, ...animixServers, ...animePowerServers];

    // Same cross-provider dedup as animexServers.js — anikoto/animix/
    // animepower are three separate upstream services, but if any two
    // of them ever resolve to the exact same underlying url, this stops
    // both surviving as separate-looking entries that are actually
    // identical (which would otherwise both show as selected together,
    // since the frontend's active-server check compares by url).
    const seen = new Set();
    const deduped = servers.filter((s) => {
        const key = `${s.category}:${s.url}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });

    return filterPlayable(deduped);
};

module.exports = { getAnikuroServers };
