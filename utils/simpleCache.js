/**
 * Minimal in-memory TTL cache.
 *
 * Vercel serverless functions can stay "warm" for a while and serve many
 * invocations from the same instance, so a module-level Map like this
 * persists across requests during that window and can eliminate a large
 * fraction of duplicate scrapes (e.g. the same anime being hovered many
 * times across visitors hitting the same warm instance).
 *
 * This intentionally has zero dependencies (no Redis / node-cache) — it's
 * a pragmatic first step. If/when this needs to survive cold starts or be
 * shared across many concurrent instances, swap this out for a real
 * shared cache (Redis, Vercel KV, etc).
 */

class SimpleCache {
  constructor(defaultTtlMs) {
    this.defaultTtlMs = defaultTtlMs;
    this.store = new Map(); // key -> { value, expiresAt }
    this.inFlight = new Map(); // key -> Promise (de-dupes concurrent misses)
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key, value, ttlMs = this.defaultTtlMs) {
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  /**
   * Wraps an async producer function so that:
   *  - a cached, non-stale value is returned instantly
   *  - concurrent calls for the same key while a fetch is in flight share
   *    the same promise instead of triggering duplicate scrapes
   *  - only successful results are cached (errors/failures are not)
   */
  async getOrSet(key, producerFn, ttlMs = this.defaultTtlMs) {
    const cached = this.get(key);
    if (cached !== undefined) return cached;

    if (this.inFlight.has(key)) {
      return this.inFlight.get(key);
    }

    const promise = (async () => {
      try {
        const value = await producerFn();
        if (value && value.success) {
          this.set(key, value, ttlMs);
        }
        return value;
      } finally {
        this.inFlight.delete(key);
      }
    })();

    this.inFlight.set(key, promise);
    return promise;
  }
}

module.exports = { SimpleCache };
