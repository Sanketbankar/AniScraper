const axios = require("axios");

/**
 * Shared mirror-fallback + User-Agent rotation for every scraper file.
 *
 * Every existing file already builds full URLs against the primary domain
 * (e.g. `${BASE_URL}/watch/${id}`) via its own local BASE_URL constant —
 * that constant and every call site is left completely untouched.
 *
 * The only thing that changes is what each file's local `get()` function
 * does internally: instead of a single axios.get() against one fixed
 * domain, it now retries the SAME url (path + query preserved) against
 * each mirror in turn, only swapping the origin/domain, until one
 * succeeds or all mirrors are exhausted.
 */

const MIRROR_POOL = [
    "https://anikototv.to",
    "https://anikoto.cz",
    "https://anikoto.me",
    "https://anikoto.net",
    "https://anikototv.se",
];

const USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0",
];

// Persists across requests handled by the same warm serverless instance —
// resets on cold start. Soft optimization only, not a hard guarantee.
let activeMirrorIndex = 0;

function randomUA() {
    return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

// Swaps just the protocol+host of a URL for a different mirror's,
// preserving the original path and query string exactly.
function swapOrigin(url, newOrigin) {
    try {
        const u = new URL(url);
        const base = new URL(newOrigin);
        u.protocol = base.protocol;
        u.host = base.host;
        return u.toString();
    } catch {
        return url;
    }
}

/**
 * Drop-in replacement for `axios.get(url, { headers, ...opts })`.
 * Tries every mirror (starting from whichever one last succeeded) until
 * one responds successfully; only throws once every mirror has failed.
 *
 * @param {string} url - full URL built against the primary BASE_URL, e.g. `${BASE_URL}/watch/${id}`
 * @param {object} headers - request headers (Referer inside will also get its origin swapped per-mirror)
 * @param {object} opts - any extra axios options (timeout, httpAgent, httpsAgent, etc.)
 */
async function mirrorGet(url, headers = {}, opts = {}) {
    const total = MIRROR_POOL.length;
    let lastErr;

    for (let i = 0; i < total; i++) {
        const idx = (activeMirrorIndex + i) % total;
        const mirror = MIRROR_POOL[idx];
        const targetUrl = swapOrigin(url, mirror);

        const finalHeaders = {
            ...headers,
            "User-Agent": randomUA(),
            ...(headers.Referer ? { Referer: swapOrigin(headers.Referer, mirror) } : {}),
        };

        try {
            const res = await axios.get(targetUrl, {
                headers: finalHeaders,
                timeout: 15000,
                ...opts,
            });
            if (activeMirrorIndex !== idx) {
                activeMirrorIndex = idx;
            }
            return res;
        } catch (err) {
            lastErr = err;
        }
    }

    throw lastErr || new Error(`All ${total} mirrors failed for ${url}`);
}

module.exports = { MIRROR_POOL, USER_AGENTS, randomUA, swapOrigin, mirrorGet };
