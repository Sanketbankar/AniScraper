"use strict";

const axios = require("axios");
const { URL } = require("url");
const { sign, verify } = require("../utils/proxySignature");
const { httpAgent, httpsAgent } = require("../utils/httpAgents");

// This is deliberately an OPEN proxy (any http(s) url) — same shape as
// nekowatch.xyz's own /proxy/hls, which every non-preProxied source in
// this codebase already relied on. It's PUBLIC on purpose: the browser's
// own <video>/hls.js needs a real, directly-fetchable URL for every
// segment of every quality level, all day, for every viewer — there's no
// way to gate that behind the same shared-secret check the rest of this
// API uses (see server.js's bypass for this path). Origin-restriction
// (also in server.js) is the real access control here, same as it is for
// nekowatch's equivalent.

// Without connection reuse, axios opens a BRAND NEW TCP connection and
// — since every upstream here is https — a brand new TLS handshake for
// EVERY SINGLE outgoing request, including every individual video
// segment. A single episode can easily be 100+ segments; that's 100+
// full handshakes from scratch instead of one handshake per host,
// reused. See utils/httpAgents.js for the shared agents this now uses
// (same ones extended to every other resolver in the codebase).

const HEADERS_BASE = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/137.0.0.0 Safari/537.36",
};

// Basic SSRF guard — an open proxy that fetches "whatever url you give
// it" is exactly the shape that can be abused to reach internal/private
// network addresses if left unchecked. Blocks localhost and the private
// IPv4 ranges outright; everything else (real upstream CDNs) passes
// through untouched.
const PRIVATE_HOST_PATTERN = /^(localhost|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|0\.0\.0\.0|::1)/i;

function isBlockedTarget(parsed) {
    if (!["http:", "https:"].includes(parsed.protocol)) return true;
    if (PRIVATE_HOST_PATTERN.test(parsed.hostname)) return true;
    return false;
}

// Domains that run their OWN already-correctly-functioning proxy — they
// already apply the right upstream Referer/Origin internally, and the
// ONLY reason a url from one of these ever reaches our proxy at all is
// to fix a missing CORS header on THEIR response (see senshiServers.js —
// anikuro.ru's /api/v1/proxy/senshi endpoint doesn't set the CORS header
// a browser needs to read it, unlike proxy.anikuro.ru or Kitty/just4anime's
// own proxies). Manifest URIs that resolve to one of these are left as
// plain absolute urls instead of being wrapped in ANOTHER layer of our
// own proxy — wrapping them would mean every single segment takes a
// double hop (our proxy -> their proxy -> real CDN -> their proxy -> our
// proxy -> browser) instead of one, which is exactly what turned "fixes
// a CORS error" into segments taking 30+ seconds each. If a bare
// hostname (no path) is only proxying manifests but NOT segments/CORS,
// this list is the first thing to revisit.
const KNOWN_SELF_PROXYING_HOSTS = ["anikuro.ru"];

function isKnownSelfProxyingUrl(absoluteUrl) {
    try {
        const { hostname } = new URL(absoluteUrl);
        return KNOWN_SELF_PROXYING_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`));
    } catch {
        return false;
    }
}

// Resolves a possibly-relative URI found inside a manifest against the
// manifest's OWN url, then wraps it back through this same proxy with
// the same referer/origin context AND A FRESH SIGNATURE — this is what
// makes every segment/key/nested-playlist request also get the right
// headers (and pass verification), not just the top-level manifest
// fetch. Minting a new signature here is safe: this code only runs
// after the CURRENT request's own signature has already been verified
// (see handleHlsProxy below), so this is an already-authorized context
// signing sub-resources it just discovered, not an attacker forging
// anything. EXCEPT for known self-proxying hosts (see above) — those
// are left as a plain absolute url, not re-wrapped (and so need no
// signature — they never hit our own verify() check at all).
function rewriteToProxy(uri, baseUrl, referer, origin, selfBase) {
    let absolute;
    try {
        absolute = new URL(uri, baseUrl).toString();
    } catch {
        return uri; // malformed URI in the manifest — leave it as-is rather than crash the whole rewrite
    }

    if (isKnownSelfProxyingUrl(absolute)) return absolute;

    const { signature, expires } = sign(absolute, referer, origin);
    const params = new URLSearchParams({ url: absolute, signature, expires: String(expires) });
    if (referer) params.set("referer", referer);
    if (origin) params.set("origin", origin);
    return `${selfBase}?${params.toString()}`;
}

// Rewrites every URI-bearing line in an m3u8 — plain segment/playlist
// lines, plus the URI="..." attribute on #EXT-X-KEY (encryption key) and
// #EXT-X-MAP (fMP4 init segment) tags. Anything else (metadata tags,
// blank lines) passes through untouched.
function rewriteManifest(text, baseUrl, referer, origin, selfBase) {
    const KEY_OR_MAP_URI = /URI="([^"]+)"/;

    return text
        .split("\n")
        .map((rawLine) => {
            const line = rawLine.replace(/\r$/, "");

            if (line.startsWith("#EXT-X-KEY") || line.startsWith("#EXT-X-MAP")) {
                const match = KEY_OR_MAP_URI.exec(line);
                if (!match) return line;
                const rewritten = rewriteToProxy(match[1], baseUrl, referer, origin, selfBase);
                return line.replace(KEY_OR_MAP_URI, `URI="${rewritten}"`);
            }

            if (line.startsWith("#") || line.trim() === "") return line;

            // A plain URI line — either a media segment or, for a master
            // playlist, a nested variant playlist. Either way it needs
            // the same rewrite so hls.js's next request also comes back
            // through this proxy.
            return rewriteToProxy(line.trim(), baseUrl, referer, origin, selfBase);
        })
        .join("\n");
}

function looksLikeManifest(url, contentType) {
    if (contentType && /mpegurl|x-mpegurl/i.test(contentType)) return true;
    return /\.m3u8(\?|$)/i.test(url);
}

async function handleHlsProxy(req, res) {
    const targetUrl = req.query.url;
    const referer = req.query.referer || undefined;
    const origin = req.query.origin || referer || undefined;

    if (!targetUrl || typeof targetUrl !== "string") {
        return res.status(400).json({ success: false, message: "url is required" });
    }

    // This is the actual fix for the open-proxy issue: without a valid
    // signature for THIS EXACT url/referer/origin, minted by our own
    // code (either at resolution time or by rewriteToProxy above during
    // an already-verified request), the request is rejected before any
    // network call happens. An attacker can supply any url they like in
    // the query string, but without PROXY_SIGNING_SECRET they cannot
    // produce a signature that verify() will accept for it.
    if (!verify(targetUrl, referer, origin, req.query.signature, req.query.expires)) {
        return res.status(403).json({ success: false, message: "Invalid or expired signature" });
    }

    let parsed;
    try {
        parsed = new URL(targetUrl);
    } catch {
        return res.status(400).json({ success: false, message: "url is not a valid URL" });
    }
    if (isBlockedTarget(parsed)) {
        return res.status(400).json({ success: false, message: "url is not allowed" });
    }

    const upstreamHeaders = { ...HEADERS_BASE };
    if (referer) upstreamHeaders.Referer = referer;
    if (origin) upstreamHeaders.Origin = origin;
    // Forwards the CLIENT's own Range header (hls.js/the browser's own
    // request) rather than always requesting the full body — needed for
    // byte-range media segments and for hls.js's occasional partial
    // fetches, and lets the upstream CDN skip sending bytes that were
    // already received.
    if (req.headers.range) upstreamHeaders.Range = req.headers.range;

    // Manifests need to be read fully (as text, so the rewrite above can
    // run) — they're a few KB at most. Segments/keys/fMP4 init chunks can
    // be genuinely large, so those are streamed straight through without
    // ever buffering the whole thing in this function's memory.
    const isProbablyManifest = looksLikeManifest(targetUrl, null);

    // axios's own `timeout` option is effectively an IDLE timeout in
    // Node (it resets on any socket activity) — a segment that's
    // trickling in slowly, even a few bytes at a time, never actually
    // triggers it, which is very likely why a slow segment could take
    // 20-30+ seconds instead of failing fast. This is a genuine
    // wall-clock deadline via AbortController that fires regardless of
    // whether data is still arriving. Manifests get a tight deadline —
    // they're always small text files, so if one is taking this long
    // something is already wrong upstream. Segments get more headroom
    // (some legitimately large HLS segments exist), but still a real
    // ceiling — failing fast here matters because the frontend's
    // stall-detection and auto-switch-to-Flix logic can only kick in
    // once THIS request actually resolves, one way or the other.
    const HARD_DEADLINE_MS = isProbablyManifest ? 6000 : 12000;
    const controller = new AbortController();

    // The client (hls.js/the browser) abandons in-flight requests
    // CONSTANTLY during normal playback — every seek, every quality
    // switch, every server switch cancels whatever segment/manifest
    // fetch was still in progress. Without this, our server had no idea
    // the client was gone and kept consuming + piping the abandoned
    // upstream response all the way to completion regardless, holding
    // the connection and tying up this function's execution time for
    // work nobody was waiting on anymore. 'close' fires on the response
    // in both cases: the client disconnecting, AND the request finishing
    // normally — the isFinished check keeps a normal completion from
    // spuriously aborting a controller that's already done its job.
    let isFinished = false;
    res.on("close", () => {
        if (!isFinished) controller.abort();
    });
    const deadlineTimer = setTimeout(() => controller.abort(), HARD_DEADLINE_MS);
    const startedAt = Date.now();

    try {
        const upstream = await axios.get(targetUrl, {
            headers: upstreamHeaders,
            timeout: 15000,
            signal: controller.signal,
            responseType: isProbablyManifest ? "text" : "stream",
            validateStatus: (status) => status < 500, // pass upstream 4xx through rather than throwing
            maxRedirects: 5,
            httpAgent,
            httpsAgent,
        });
        clearTimeout(deadlineTimer);

        const elapsedMs = Date.now() - startedAt;
        // Timing visibility — with this, the NEXT slow request shows up
        // in AniScraper's own console with real numbers (how long the
        // upstream itself took to respond) instead of only being
        // visible as "the video buffered for a while" from the browser
        // side, with no way to tell whether OUR code or the upstream
        // CDN was the actual bottleneck.
        if (elapsedMs > 3000) {
            console.warn(`[hlsProxy] slow upstream response (${elapsedMs}ms) for ${isProbablyManifest ? "manifest" : "segment"}: ${targetUrl}`);
        }

        const contentType = upstream.headers["content-type"] || "";

        if (isProbablyManifest || looksLikeManifest(targetUrl, contentType)) {
            const body = typeof upstream.data === "string" ? upstream.data : "";
            const selfBase = `${req.protocol}://${req.get("host")}${req.baseUrl}${req.path}`;
            const rewritten = rewriteManifest(body, targetUrl, referer, origin, selfBase);

            res.set("Content-Type", "application/vnd.apple.mpegurl");
            // Manifests can change (a new segment appended to a live-ish
            // VOD listing, or the signed urls inside refreshing) — no
            // caching, always fetch fresh.
            res.set("Cache-Control", "no-store");
            isFinished = true;
            return res.status(upstream.status).send(rewritten);
        }

        // Segment/key/init-chunk — relay status, headers, and body
        // as-is. Piping the upstream stream directly to the response
        // instead of buffering it means this function's memory use stays
        // flat regardless of segment size, and bytes start reaching the
        // browser as soon as they arrive rather than after the whole
        // segment has been fully downloaded server-side first.
        res.status(upstream.status);
        if (contentType) res.set("Content-Type", contentType);
        if (upstream.headers["content-length"]) res.set("Content-Length", upstream.headers["content-length"]);
        if (upstream.headers["content-range"]) res.set("Content-Range", upstream.headers["content-range"]);
        res.set("Accept-Ranges", upstream.headers["accept-ranges"] || "bytes");
        // Segments are effectively immutable once published (a given
        // segment url's bytes never change) — safe to let the browser
        // and any CDN in front of this cache them for a while, unlike
        // the manifest itself.
        res.set("Cache-Control", "public, max-age=3600");

        upstream.data.on("end", () => { isFinished = true; });
        upstream.data.pipe(res);
    } catch (err) {
        isFinished = true;
        clearTimeout(deadlineTimer);
        const elapsedMs = Date.now() - startedAt;
        const wasOurOwnDeadline = err.code === "ERR_CANCELED" || err.name === "CanceledError";
        // A client disconnect ALSO surfaces here as a canceled request
        // (same AbortController, same error shape as our own deadline) —
        // but it's an entirely normal, constant occurrence during
        // playback (every seek/quality-switch/server-switch causes one),
        // not a failure worth a console warning every time. Only log
        // when the response is still actually open — that's the
        // meaningful signal this was OUR deadline firing on a request
        // someone was still waiting on, not routine cleanup.
        if (wasOurOwnDeadline && (res.writableEnded || res.destroyed)) {
            // client gone — nothing to log, nothing to send
        } else {
            console.warn(
                `[hlsProxy] failed after ${elapsedMs}ms for ${targetUrl}:`,
                wasOurOwnDeadline ? `exceeded our own ${HARD_DEADLINE_MS}ms deadline` : (err?.response?.status ?? err.code ?? err.message)
            );
        }

        // Defensive: writing to a socket the client already closed can
        // itself throw — this must never let that become an unhandled
        // exception in the request handler.
        try {
            if (!res.headersSent && !res.writableEnded && !res.destroyed) {
                res.status(502).json({ success: false, message: "Could not reach upstream source" });
            }
        } catch {
            // client is gone — nothing left to do
        }
    }
}

module.exports = { handleHlsProxy };
