import { pool } from "../db.js";

const WORKER_LOCK_KEY = "vandrouka_background_worker";
const RETRY_MS = 2_000;

let endSession: (() => void) | null = null;

/**
 * Only one worker may run at a time, however many web processes are started.
 * The lock belongs to the database session, so it is released when the holder dies.
 */
export async function acquireWorkerLock(onLost: (err: Error) => void): Promise<void> {
  const client = await pool.connect();
  client.on("error", onLost);
  endSession = () => {
    client.off("error", onLost);
    client.release(true);
  };
  let announced = false;
  for (;;) {
    const result = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [WORKER_LOCK_KEY]
    );
    if (result.rows[0]?.locked) break;
    if (!announced) {
      console.log("[worker] another worker is active; waiting to take over");
      announced = true;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
}

/** Ends the session that holds the lock or waits for it. `pool.end()` waits for every session in use. */
export function releaseWorkerLock(): void {
  endSession?.();
  endSession = null;
}
