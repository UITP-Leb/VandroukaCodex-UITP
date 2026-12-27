import "server-only";

import { getBackendApiUrl } from "@/lib/backendUrl";
import { adminPool } from "./server";

/** The state of a place in Alesya's index is written by the indexer alone. */
export type CatalogRagState = { rag_status: string; rag_indexed_at: Date | null };

export async function reindexCatalogPlace(id: string): Promise<{ rag: "updated" | "pending"; state: CatalogRagState | undefined }> {
  let rag: "updated" | "pending" = "pending";
  try {
    const token = process.env.SERVICE_TOKEN?.trim();
    if (token) {
      const response = await fetch(`${getBackendApiUrl()}/rag/reindex`, {
        method: "POST", headers: { "x-service-token": token }, cache: "no-store", signal: AbortSignal.timeout(5000),
      });
      // Without its vectors the index is not finished: the panel offers to repeat the update.
      const result = response.ok ? await response.json() as { missing?: number } : null;
      if (result && !result.missing) rag = "updated";
    }
  } catch {
    rag = "pending";
  }
  const { rows } = await adminPool().query<CatalogRagState>(
    "SELECT rag_status, rag_indexed_at FROM public.location_catalog WHERE id=$1", [id],
  );
  return { rag, state: rows[0] };
}
