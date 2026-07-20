"use strict";

const axios = require("axios");
const { SimpleCache } = require("../utils/simpleCache");
const { filterPlayable } = require("../utils/validateStream");
const { createRateLimitGuard } = require("../utils/rateLimitGuard");
const { httpAgent, httpsAgent } = require("../utils/httpAgents");

// Extended from 2 to 6 minutes — matches resolveDirectServers.js's own
// outer cache, still safely below AniKitty's ~10min signed URL expiry
// with real margin. See resolveDirectServers.js for why: cuts external
// API call volume (the billed unit), not just re-fetch frequency for
// its own sake.
const kittyCache = new SimpleCache(6 * 60 * 1000);

// Defensive coverage, same reasoning as every other provider group —
// see utils/rateLimitGuard.js. Not yet confirmed AniKitty actually
// rate-limits like this, but there's no cost to checking, and it's the
// difference between a clear log line and another silent mystery if it
// ever does.
const kittyGuard = createRateLimitGuard("kitty");

const KITTY_BASE = "https://anikitty.moe";
const KITTY_ORIGIN = "https://anikitty.moe";

const HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
    Accept: "application/json, text/plain, */*",
    Referer: `${KITTY_BASE}/`,
};

// Every provider below was confirmed working by direct testing against
// AniKitty's live API (anilistId 21 = One Piece, episode 1) — MKissa and
// AniBD were already known-good; Anikoto and MegaPlay were re-tested and
// now return real signed streams too. Kiss (MKissa), Anitaku, and AniNeko
// were removed — confirmed to not actually serve a playable video.
//
// `displayName` is what's shown in the UI; `name` is the value AniKitty's
// own API actually expects in its `provider` query param. Keeping these
// separate means renaming the display never risks sending the wrong
// value in the request.
const KITTY_PROVIDERS = [
    { name: "AniBD", displayName: "Byte", extraParams: {} },
    { name: "Anikoto", displayName: "Anikoto", extraParams: {} },
    { name: "MegaPlay", displayName: "MegaPlay", extraParams: {} },
];

// AniKitty's own load-balancer node — every confirmed-working example
// used either "primary" or a specific alternate ("fifth-choice"); without
// clearer documentation on what each node actually means/how available
// they are, "primary" (the common case in the confirmed examples) is
// used for all of our own requests.
const KITTY_NODE = "primary";

const PROVIDER_BY_NAME = Object.fromEntries(KITTY_PROVIDERS.map((p) => [p.name, p]));

const absolutizeTrack = (trackFile) => {
    if (!trackFile) return null;
    if (/^https?:\/\//i.test(trackFile)) return trackFile;
    return `${KITTY_ORIGIN}${trackFile.startsWith("/") ? "" : "/"}${trackFile}`;
};

// ── STATIC list — no network. Both audios × every provider. Cheap, instant,
//    never expires. This is what episodeServers embeds at page load. ──────
const listKittyServers = () => {
    const servers = [];
    for (const provider of KITTY_PROVIDERS) {
        for (const audio of ["sub", "dub"]) {
            servers.push({
                category: audio,
                serverName: provider.displayName || provider.name,
                provider: provider.name,   // used by the resolver endpoint — the real API value, never the display name
                providerGroup: "anikitty",
                needsResolve: true,        // frontend: fetch real url on click
            });
        }
    }
    return servers;
};

// ── RESOLVE one provider on demand — hits AniKitty, returns fresh signed url ──
const _resolveKitty = async (anilistId, episode, audio, providerName, title) => {
    const provider = PROVIDER_BY_NAME[providerName];
    if (!provider) return { success: false, message: `Unknown provider: ${providerName}` };

    const params = new URLSearchParams({
        anilistId: String(anilistId),
        episode: String(episode),
        audio,
        provider: provider.name,
        kittyNode: KITTY_NODE,
        title: title || "",
        ...provider.extraParams,
    });

    const url = `${KITTY_BASE}/api/kitty/stream?${params.toString()}`;

    try {
        const { data } = await axios.get(url, { headers: HEADERS, timeout: 12000, httpAgent, httpsAgent });
        if (kittyGuard.checkResponse(data, `${providerName} (${audio})`)) return { success: false, message: "Rate limited" };
        if (!data?.file) {
            return { success: false, message: "no file in response" };
        }

        const subtitles = Array.isArray(data.tracks)
            ? data.tracks
                .filter((t) => t.file && (t.kind === "subtitles" || t.kind === "captions"))
                .map((t) => ({
                    file: absolutizeTrack(t.file),
                    label: t.label || "English",
                    kind: "captions",
                    default: !!t.default,
                }))
            : [];

        // `data.file` is only AniKitty's INNER proxy (kittyapi.*.sslip.io) —
        // confirmed by direct testing that the browser needs the further
        // OUTER proxy AniKitty itself exposes (/api/kitty/hls), which takes
        // that inner-proxied url plus the real referer/origin and applies
        // them server-side. Using `data.file` directly was the old
        // (incomplete) behavior here.
        const hlsParams = new URLSearchParams({ url: data.file });
        if (data.headers?.Referer) hlsParams.set("referer", data.headers.Referer);
        if (data.headers?.Origin) hlsParams.set("origin", data.headers.Origin);
        const playableUrl = `${KITTY_BASE}/api/kitty/hls?${hlsParams.toString()}`;

        return {
            success: true,
            data: {
                url: playableUrl,
                referer: data.headers?.Referer || null,
                subtitles,
                category: (data.servedAudio || audio) === "dub" ? "dub" : "sub",
                serverName: provider.displayName || provider.name,
                preProxied: true,      // frontend: do NOT re-wrap in buildProxiedHlsUrl
            },
        };
    } catch (err) {
        return { success: false, message: String(err?.response?.status ?? err.code ?? err.message) };
    }
};

// ── Bulk resolve — every provider x both categories, in parallel. Used
//    to deliver ready-to-play Kitty servers alongside Flixcloud in the
//    same episodeServers response, rather than requiring the frontend to
//    resolve each one on click (signed URLs are short-lived, but so are
//    Nekowatch's — this matches how every other Direct source here
//    already works: resolved once server-side, handed over ready to play).
const resolveAllKittyServers = async (anilistId, episode, title) => {
    if (!anilistId) return [];

    if (kittyGuard.isLimited()) {
        if (kittyGuard.shouldLogStillLimited()) console.warn(`[kitty] still rate limited (${kittyGuard.remainingSeconds()}s remaining) — skipping anikitty.moe entirely for anilistId=${anilistId}`);
        return [];
    }

    const jobs = [];
    for (const provider of KITTY_PROVIDERS) {
        jobs.push(resolveKittyServer(anilistId, episode, "sub", provider.name, title));
        jobs.push(resolveKittyServer(anilistId, episode, "dub", provider.name, title));
    }

    const settled = await Promise.allSettled(jobs);
    const candidates = settled
        .filter((r) => r.status === "fulfilled" && r.value?.success)
        .map((r) => r.value.data);

    // AniKitty reporting "success" only means ITS OWN API call worked —
    // the resulting URL can still be dead/expired/blocked once actually
    // fetched. Validated concurrently, not one at a time, so checking N
    // candidates costs about the same as checking one.
    const results = await filterPlayable(candidates);

    // One aggregated line instead of one console.warn per failed
    // provider — with up to 12 provider/category combos, that was up to
    // 12 log lines for a single episode load, and observability events
    // are billed per line. Counting occurrences keeps this genuinely
    // diagnostic (still shows exactly what's failing and how often)
    // without the per-request volume.
    const failureCounts = {};
    for (const r of settled) {
        if (r.status === "fulfilled" && !r.value?.success) {
            const reason = r.value?.message || "unknown";
            failureCounts[reason] = (failureCounts[reason] || 0) + 1;
        } else if (r.status === "rejected") {
            failureCounts["unhandled"] = (failureCounts["unhandled"] || 0) + 1;
        }
    }
    const failureSummary = Object.entries(failureCounts).map(([reason, count]) => `${reason}x${count}`).join(", ");

    console.log(`[kitty] anilistId=${anilistId} ep=${episode}: ${results.length}/${jobs.length} playable (${candidates.length} reported success)${failureSummary ? ` — failures: ${failureSummary}` : ""}`);
    return results;
};

const resolveKittyServer = (anilistId, episode, audio, providerName, title) => {
    const cacheKey = `${anilistId}:${episode}:${audio}:${providerName}:${title || ""}`;
    return kittyCache.getOrSet(cacheKey, () => _resolveKitty(anilistId, episode, audio, providerName, title));
};

module.exports = { listKittyServers, resolveKittyServer, resolveAllKittyServers, KITTY_PROVIDERS };
