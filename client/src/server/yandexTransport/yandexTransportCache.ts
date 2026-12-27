type CacheEntry = {
  expiresAt: number;
  value: Promise<unknown>;
};

/** The keys come from requests of visitors, so only the most recently used answers stay. */
const MAX_ENTRIES = 200;
const cache = new Map<string, CacheEntry>();

/** Equal requests share one download, also while it is still running. A failed one is not kept. */
export function cachedLoad<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const known = cache.get(key);
  cache.delete(key);
  const entry = known && known.expiresAt > Date.now()
    ? known
    : { value: load(), expiresAt: Date.now() + ttlMs };
  cache.set(key, entry);
  if (entry !== known) {
    entry.value.catch(() => {
      if (cache.get(key) === entry) cache.delete(key);
    });
    if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  }
  return entry.value as Promise<T>;
}
