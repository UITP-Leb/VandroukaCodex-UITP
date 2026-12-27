import type { Payload } from "payload";

type SeedLogDb = {
  pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<{ seed_key: string }> }> };
};

/**
 * Remembers which default records a release has already offered to the editors.
 * The release scripts run on every deployment: a default that an editor deleted or
 * renamed afterwards must not be created again.
 */
export async function openContentSeedLog(payload: Payload) {
  const { pool } = payload.db as unknown as SeedLogDb;
  const stored = await pool.query(`SELECT seed_key FROM cms.content_seed_log`);
  const known = new Set(stored.rows.map((row) => row.seed_key));

  return {
    /** Runs `create` unless the default was offered before; `exists` tells that the record is already there. */
    async offer(key: string, exists: boolean, create: () => Promise<unknown>): Promise<boolean> {
      if (known.has(key)) return false;
      if (!exists) await create();
      await pool.query(`INSERT INTO cms.content_seed_log (seed_key) VALUES ($1) ON CONFLICT DO NOTHING`, [key]);
      known.add(key);
      return !exists;
    },
  };
}
