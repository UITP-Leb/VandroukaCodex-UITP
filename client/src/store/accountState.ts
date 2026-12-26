/**
 * Data of the signed-in person outside authStore. A store registers how to
 * empty itself, and authStore calls it when the account in this browser changes.
 */
const resets = new Set<() => void>();
let epoch = 0;

export function onAccountChange(reset: () => void): () => void {
  resets.add(reset);
  return () => { resets.delete(reset); };
}

/** Compare before and after a request: a late answer belongs to the previous account. */
export function accountEpoch(): number {
  return epoch;
}

/** Stores that this page has not loaded still have a copy here. */
const PERSISTED_KEYS = ["vandrouka-profile-v1", "vandrouka-friends-v1"];

export function clearAccountStores(): void {
  epoch += 1;
  for (const reset of resets) reset();
  for (const key of PERSISTED_KEYS) {
    try { localStorage.removeItem(key); } catch { /* storage unavailable */ }
  }
}
