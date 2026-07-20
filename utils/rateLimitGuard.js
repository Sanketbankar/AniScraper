"use strict";

/**
 * Creates a simple circuit breaker + detector for a service whose rate
 * limit comes back as a normal 200 OK with an error-shaped JSON body,
 * not a thrown HTTP error — confirmed directly against animex.one:
 * {"error":"too_many_requests","retry_after":1163} (~19 minutes).
 * Axios never throws on this shape, so code that only checks for an
 * expected field (e.g. `data.sources`) would silently treat a rate-limit
 * block as "this provider just has no data," with zero diagnostic trace
 * — that silent failure is what made animex's Mex servers vanish with
 * nothing in the logs to explain why.
 *
 * Each service gets its OWN independent breaker (call this once per
 * service, keep the returned object) — a lockout on animex.one has
 * nothing to do with whether anikuro.ru or anilight.live are also
 * currently limited.
 */
function createRateLimitGuard(serviceName) {
    let limitedUntil = 0;
    let lastStillLimitedLogAt = 0;

    function isLimited() {
        return Date.now() < limitedUntil;
    }

    function remainingSeconds() {
        return Math.max(0, Math.ceil((limitedUntil - Date.now()) / 1000));
    }

    // Every request that arrives during an active lockout was logging
    // its own "still rate limited" line — for a lockout as long as
    // animex's confirmed ~19 minutes, under real traffic that's easily
    // dozens of identical lines saying nothing new. This throttles
    // those repeats to at most once every 2 minutes; the ORIGINAL
    // detection in checkResponse below (the moment a lockout starts)
    // always logs immediately regardless — that's the actual new
    // information, this is just the "yes, still true" restating.
    function shouldLogStillLimited() {
        const now = Date.now();
        if (now - lastStillLimitedLogAt < 2 * 60 * 1000) return false;
        lastStillLimitedLogAt = now;
        return true;
    }

    // Returns true (and records the lockout) if `data` looks like a
    // too-many-requests response; false otherwise. Recognizes a couple
    // of common shapes rather than just animex's exact one — different
    // services don't necessarily phrase this identically, and erring
    // toward recognizing MORE things as a rate limit costs one skipped
    // request cycle, while failing to recognize one costs silent,
    // untraceable empty results (as already happened once).
    function checkResponse(data, context) {
        const errorField = data?.error || data?.message || "";
        const looksLikeRateLimit =
            /too_many_requests|too many requests|rate.?limit/i.test(String(errorField)) ||
            data?.retry_after !== undefined;

        if (!looksLikeRateLimit) return false;

        const retryAfterSec = Number(data?.retry_after) || 300; // 5 min fallback if a service signals a limit without saying how long
        limitedUntil = Date.now() + retryAfterSec * 1000;
        console.warn(`[${serviceName}] rate limited (${context}) — backing off for ${retryAfterSec}s (until ${new Date(limitedUntil).toISOString()})`);
        return true;
    }

    return { isLimited, remainingSeconds, checkResponse, shouldLogStillLimited };
}

module.exports = { createRateLimitGuard };
