"use strict";

const axios = require("axios");
const { filterPlayable } = require("../utils/validateStream");
const { createRateLimitGuard } = require("../utils/rateLimitGuard");
const { sign } = require("../utils/proxySignature");
const { httpAgent, httpsAgent } = require("../utils/httpAgents");

const SENSHI_BASE = "https://anikuro.ru";

// Own guard instance, tracked separately from anikuroServers.js's — see
// that file's comment for why these aren't shared even though both hit
// anikuro.ru. Senshi is currently the one group on this domain that's
// been confirmed working, but a single request per episode is a much
// lighter footprint than AniKuro's 3-per-episode fan-out, so it may
// simply not have tripped anything yet — this is here so a future
// lockout shows up as a clear log line instead of silent empty results,
// exactly like what happened with animex before this was added.
const senshiGuard = createRateLimitGuard("senshi");

// Senshi (anikuro.ru) — keyed by AniList ID (confirmed: a sample id like
// 208044 resolves to a real AniList anime, not a MAL id), episode number
// joined with a colon: `{anilistId}:{episodeNumber}`.
//
// The `url` field in the response is a RELATIVE path
// (`/api/v1/proxy/senshi?url=...`) — anikuro.ru's own proxy, which
// already applies the correct upstream referer/origin server-side, same
// idea as AniKitty's own `/api/kitty/hls` proxy. Just needs the base
// URL prefixed to become directly playable — preProxied, same as Kitty.
const getSenshiServers = async (anilistId, episodeNumber) => {
    const servers = [];
    if (!anilistId) return servers;

    if (senshiGuard.isLimited()) {
        if (senshiGuard.shouldLogStillLimited()) console.warn(`[senshi] still rate limited (${senshiGuard.remainingSeconds()}s remaining) — skipping anikuro.ru entirely for anilistId=${anilistId}`);
        return servers;
    }

    try {
        const { data } = await axios.get(
            `${SENSHI_BASE}/api/v1/sources/senshi/${anilistId}:${episodeNumber}`,
            { timeout: 12000, httpAgent, httpsAgent }
        );

        if (senshiGuard.checkResponse(data, `sources/senshi, anilistId=${anilistId}`)) return servers;
        if (!data?.ok) return servers;
        const raw = data?.data?.raw;

        for (const category of ["sub", "dub"]) {
            const entry = raw?.[category];
            const source = entry?.sources?.[0];
            if (!source?.url) continue;

            // Subtitles come back in the SAME response as the stream
            // itself (entry.subtitles, alongside entry.sources) — no
            // separate request needed to get these.
            const subtitles = Array.isArray(entry?.subtitles)
                ? entry.subtitles
                    .filter((s) => s.url || s.file)
                    .map((s) => ({
                        file: s.url || s.file,
                        label: s.lang || s.language || "English",
                        kind: "captions",
                        default: !!s.default,
                    }))
                : [];

            const finalUrl = source.url.startsWith("http") ? source.url : `${SENSHI_BASE}${source.url}`;
            const { signature, expires } = sign(finalUrl, undefined, undefined);

            servers.push({
                category,
                serverName: "Senshi",
                // Relative path from the API -> absolute url.
                url: finalUrl,
                // NOT preProxied, despite this already being anikuro.ru's
                // own proxy URL (which does correctly apply the right
                // upstream referer/origin server-side) — confirmed by
                // direct testing that anikuro.ru's /api/v1/proxy/senshi
                // endpoint doesn't set the CORS headers a browser needs
                // to actually read the response, unlike proxy.anikuro.ru
                // (used by AniKuro's anikoto/animix legs) or AniKitty/
                // just4anime's own proxies. Routing this through our own
                // proxy instead works around that: our proxy fetches
                // server-side (not subject to CORS at all) and relays the
                // bytes back with our own permissive CORS headers. No
                // referer/origin needed on our end — anikuro.ru's proxy
                // already has that covered internally.
                //
                // signature/expires: required by our proxy's verify()
                // check (see proxy/hlsProxy.js and utils/proxySignature.js)
                // — without these the request is rejected outright, since
                // that endpoint no longer accepts an arbitrary unsigned url.
                signature,
                expires,
                preProxied: false,
                subtitles,
            });
        }
    } catch (err) {
        console.warn(`[senshi] anilistId=${anilistId} ep=${episodeNumber} failed:`, err?.response?.status ?? err.code ?? err.message);
    }

    return filterPlayable(servers);
};

module.exports = { getSenshiServers };
