"use strict";

const crypto = require("crypto");

// Closes the real vulnerability behind the Vercel usage alert: /api/proxy/hls
// was a fully open url-fetcher (any http(s) url, SSRF-guarded only against
// private IPs) — reachable directly by anyone, since the browser's own
// hls.js needs to hit it without our internal secret header. That
// combination (public + accepts any url) is exactly the shape of an open
// proxy, and is the most likely explanation for "an automated client made
// a burst of successful requests to fetch anime data" — using OUR server
// to fetch arbitrary content, not necessarily video segments at all.
//
// The fix: every url this proxy is asked to fetch must carry a valid
// HMAC signature proving WE generated it (at resolution time, or — for
// segments/keys discovered while rewriting a manifest — freshly minted
// by this same proxy during an already-verified request). An attacker
// without PROXY_SIGNING_SECRET cannot forge a valid signature for a url
// of their choosing, no matter how they construct the request.

const SECRET = process.env.PROXY_SIGNING_SECRET || process.env.INTERNAL_API_SECRET;

if (!SECRET) {
    // Fail loud, not silent — same philosophy as server.js's own
    // INTERNAL_API_SECRET check. A misconfigured deployment should be
    // obviously broken, not quietly wide open.
    console.error("PROXY_SIGNING_SECRET (or INTERNAL_API_SECRET as a fallback) is not set — the HLS proxy cannot sign or verify urls.");
}

const DEFAULT_TTL_SECONDS = 6 * 60 * 60; // 6h — comfortably covers a full binge session without needing to re-sign

function canonicalPayload(url, referer, origin, expires) {
    // Order matters and must be identical between sign() and verify() —
    // this is just a fixed, unambiguous string to HMAC over.
    return `${url}\n${referer || ""}\n${origin || ""}\n${expires}`;
}

/**
 * Signs a url (plus its referer/origin context) with an expiry. Returns
 * {signature, expires} — both must be forwarded as query params on the
 * proxy request; verify() below recomputes and compares.
 */
function sign(url, referer, origin, ttlSeconds = DEFAULT_TTL_SECONDS) {
    const expires = Date.now() + ttlSeconds * 1000;
    const signature = crypto
        .createHmac("sha256", SECRET || "")
        .update(canonicalPayload(url, referer, origin, expires))
        .digest("hex");
    return { signature, expires };
}

/**
 * Verifies a (url, referer, origin, signature, expires) tuple. Returns
 * false if the secret isn't configured, the signature doesn't match, or
 * the expiry has passed — any of which should result in the caller
 * rejecting the request outright.
 */
function verify(url, referer, origin, signature, expires) {
    if (!SECRET || !signature || !expires) return false;

    const expiresNum = Number(expires);
    if (!Number.isFinite(expiresNum) || Date.now() > expiresNum) return false;

    const expected = crypto
        .createHmac("sha256", SECRET)
        .update(canonicalPayload(url, referer, origin, expiresNum))
        .digest("hex");

    // Constant-time comparison — avoids leaking how many leading bytes
    // matched via response-timing, standard practice for any signature
    // check even though the practical risk here is fairly low.
    const a = Buffer.from(signature, "hex");
    const b = Buffer.from(expected, "hex");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

module.exports = { sign, verify };
