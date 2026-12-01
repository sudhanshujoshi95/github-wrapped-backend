'use strict';

/**
 * Small in-memory LRU cache of promises. Concurrent requests for the same key share one
 * upstream call, and failures are evicted so they are retried. On Vercel this only lives as
 * long as a warm instance; the CDN Cache-Control headers do the heavy lifting.
 */
function createCache({ ttlMs = 15 * 60_000, maxEntries = 200, now = Date.now } = {}) {
  const entries = new Map();

  function wrap(key, compute) {
    const hit = entries.get(key);
    if (hit && hit.expires > now()) {
      entries.delete(key);
      entries.set(key, hit);
      return hit.promise;
    }

    const promise = Promise.resolve().then(compute);
    entries.set(key, { promise, expires: now() + ttlMs });
    while (entries.size > maxEntries) {
      entries.delete(entries.keys().next().value);
    }
    promise.catch(() => {
      if (entries.get(key)?.promise === promise) entries.delete(key);
    });
    return promise;
  }

  return { wrap, clear: () => entries.clear(), get size() { return entries.size; } };
}

module.exports = { createCache };
