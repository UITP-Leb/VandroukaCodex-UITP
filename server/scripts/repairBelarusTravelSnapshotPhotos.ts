import "../src/env.js";
import fs from "node:fs/promises";
import path from "node:path";
import { pool, query, queryOne } from "../src/db.js";
import { importCatalogPhotoFromWebp } from "../src/catalog/photos.js";
import { findBelarusTravelRow } from "../src/catalog/belarusTravelMatch.js";
import { stableBelarusTravelId, type BelarusTravelCard } from "../src/catalog/belarusTravel.js";

type SnapshotItem = {
  url: string;
  id?: string;
  status: "ready" | "needs-geocode" | "lodging" | "failed";
  card?: BelarusTravelCard;
  localPhoto?: string | null;
  photoError?: string | null;
};

type SnapshotFile = {
  source: string;
  reuseNoticeFound: boolean;
  results: SnapshotItem[];
};

function argValue(argv: string[], name: string): string | undefined {
  return argv.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
}

async function main() {
  const argv = process.argv.slice(2);
  const input = path.resolve(process.cwd(), argValue(argv, "--input") ?? ".cache/belarus-travel-remaining-2775/places.json");
  const dryRun = argv.includes("--dry-run");
  const raw = await fs.readFile(input, "utf8");
  const snapshot = JSON.parse(raw) as SnapshotFile;
  const snapshotDir = path.dirname(input);

  if (new URL(snapshot.source).origin !== "https://ru.belarus.travel") throw new Error(`Unexpected snapshot source: ${snapshot.source}`);
  if (!snapshot.reuseNoticeFound) throw new Error("Snapshot does not contain the verified Belarus.travel reuse notice; refusing photo repair.");

  const items = snapshot.results.filter((item) =>
    item.status === "ready"
    && item.card?.objectKind === "attraction"
    && item.card.latitude != null
    && item.card.longitude != null
    && Boolean(item.localPhoto && item.card.imageUrl && !item.photoError)
  );

  const counts: Record<string, number> = {};
  let done = 0;
  for (const item of items) {
    const card = item.card!;
    const parent = await findBelarusTravelRow(card, [item.id, stableBelarusTravelId(item.url)]);
    if (!parent) {
      counts["parent:missing"] = (counts["parent:missing"] ?? 0) + 1;
      done += 1;
      continue;
    }

    const existingPhoto = await queryOne<{ catalog_id: string }>(
      `SELECT catalog_id FROM location_catalog_photos
       WHERE catalog_id = $1 AND is_approved = true AND octet_length(webp) > 0`,
      [parent.id],
    );
    if (existingPhoto) {
      counts["photo:already-ok"] = (counts["photo:already-ok"] ?? 0) + 1;
      done += 1;
      continue;
    }

    const localPhoto = path.resolve(snapshotDir, item.localPhoto!);
    if (dryRun) {
      counts["photo:would-repair"] = (counts["photo:would-repair"] ?? 0) + 1;
      done += 1;
      continue;
    }

    try {
      const webp = await fs.readFile(localPhoto);
      const ok = await importCatalogPhotoFromWebp(parent.id, webp, card.imageUrl!, {
        attribution: "Belarus.travel",
        licenseCode: "proprietary-approved",
        sourcePageUrl: card.sourceUrl,
        verifiedAt: card.fetchedAt,
      });
      counts[ok ? "photo:repaired" : "photo:failed"] = (counts[ok ? "photo:repaired" : "photo:failed"] ?? 0) + 1;
      if (ok) {
        await query(
          `UPDATE location_catalog SET
             image = $2,
             photo_source_url = $2,
             photo_attribution = 'Belarus.travel',
             photo_license_code = 'proprietary-approved',
             photo_license_url = NULL,
             photo_verified_at = $3::timestamptz,
             photo_approved = true,
             rag_status = 'pending',
             rag_indexed_at = NULL
           WHERE id = $1`,
          [parent.id, card.imageUrl, new Date(card.fetchedAt)],
        );
      }
    } catch (error) {
      counts["photo:failed"] = (counts["photo:failed"] ?? 0) + 1;
      console.warn(`[snapshot-photo-repair] ${parent.id}: ${error instanceof Error ? error.message : error}`);
    }

    done += 1;
    if (done % 250 === 0 || done === items.length) console.log(`[snapshot-photo-repair] ${done}/${items.length}`);
  }

  console.log(`[snapshot-photo-repair] summary ${JSON.stringify(counts)} dryRun=${dryRun}`);
}

main()
  .catch((error) => {
    console.error("[snapshot-photo-repair] FATAL", error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => undefined);
  });
