"use strict";

const axios = require("axios");

/**
 * Quick sanity check that a resolved stream URL actually serves a valid
 * m3u8 playlist — some providers return a URL that looks fine in their
 * own API response but is actually dead, expired, or blocked once you
 * try to fetch it for real. This is what was letting broken servers
 * show up in the Direct tab even though clicking them never played
 * anything.
 *
 * Deliberately cheap: a byte-range request for just the first ~500
 * bytes (an m3u8's `#EXTM3U` header is always right at the start), a
 * short timeout, and no attempt to validate individual segments — this
 * needs to stay fast enough to run for every candidate server in
 * parallel without meaningfully slowing down the Direct tab.
 */
async function isPlayableHls(url, extraHeaders = {}) {
    try {
        const res = await axios.get(url, {
            headers: { ...extraHeaders, Range: "bytes=0-500" },
            timeout: 4000,
            responseType: "text",
            validateStatus: (status) => status === 200 || status === 206,
        });
        return typeof res.data === "string" && res.data.trim().startsWith("#EXTM3U");
    } catch {
        return false;
    }
}

/**
 * Filters a list of resolved server entries down to only the ones that
 * actually pass isPlayableHls, checked concurrently (not one at a time)
 * so validating N candidates costs roughly the same as validating one.
 * Each entry needs a `url` field; `referer` (if present) is forwarded
 * as the Referer header, matching what these CDNs already expect from
 * real playback requests.
 */
async function filterPlayable(servers) {
    if (servers.length === 0) return servers;

    const results = await Promise.all(
        servers.map((s) => isPlayableHls(s.url, s.referer ? { Referer: s.referer } : {}))
    );
    return servers.filter((_, i) => results[i]);
}

module.exports = { isPlayableHls, filterPlayable };
