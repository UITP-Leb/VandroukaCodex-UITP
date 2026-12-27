import "../src/env.js";
import { pool } from "../src/db.js";
import { indexKnowledgeBase } from "../src/rag/indexer.js";

async function main() {
  const { missing } = await indexKnowledgeBase();
  if (missing > 0) {
    throw new Error(`${missing} chunks have no vector: check the balance and the key of the embedding provider, then run rag:index again`);
  }
}

main()
  .catch((error) => {
    console.error("[rag] FATAL", error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => undefined);
  });
