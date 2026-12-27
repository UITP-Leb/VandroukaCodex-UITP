import { MigrateUpArgs, sql } from "@payloadcms/db-postgres";

const STOCK_IMAGES: Record<string, string> = {
  "СОБЫТИЙНЫЙ": "/nochiskusstvnovember.webp",
  "РЕЛИГИОЗНЫЙ": "/budslavpolomnichestvojuly.webp",
  "АКТИВНЫЙ": "/braslavkoeozherelyavelo.webp",
  "СПОРТИВНЫЙ": "/braslavkoeozherelyavelo.webp",
  "ОБРАЗОВАТЕЛЬНЫЙ": "/lectoriyfebruary.webp",
  "ИСТОРИКО-КУЛЬТУРНЫЙ": "/mirskicastle.webp",
  "ГАСТРОНОМИЧЕСКИЙ": "/festivalsupov.webp",
  "ЭКОЛОГИЧЕСКИЙ": "/bolotoelnya.webp",
  "ПРОМЫШЛЕННЫЙ": "/belazfebruary.webp",
};

/** Imported category, reviewed category, rows of the source document. */
const CORRECTIONS: Array<[string, string, number[]]> = [
  ["ОБРАЗОВАТЕЛЬНЫЙ", "СОБЫТИЙНЫЙ", [12, 28, 97, 141, 149]],
  ["РЕЛИГИОЗНЫЙ", "ОБРАЗОВАТЕЛЬНЫЙ", [13, 37, 179]],
  ["СОБЫТИЙНЫЙ", "ОБРАЗОВАТЕЛЬНЫЙ", [14, 29, 34, 43, 64, 153, 156, 170, 173, 176]],
  ["РЕЛИГИОЗНЫЙ", "ИСТОРИКО-КУЛЬТУРНЫЙ", [19, 33, 38, 44, 45, 46, 47, 48, 50, 51, 59, 67, 68, 73, 77, 81, 94, 124, 140, 157, 161, 163, 164, 166, 167]],
  ["АКТИВНЫЙ", "ОБРАЗОВАТЕЛЬНЫЙ", [23, 60, 144, 159, 162]],
  ["АКТИВНЫЙ", "СОБЫТИЙНЫЙ", [24, 76, 82, 99, 113, 116]],
  ["ГАСТРОНОМИЧЕСКИЙ", "ИСТОРИКО-КУЛЬТУРНЫЙ", [27, 55, 61, 70, 75, 78, 89, 103, 106, 126, 133]],
  ["ИСТОРИКО-КУЛЬТУРНЫЙ", "ОБРАЗОВАТЕЛЬНЫЙ", [30, 32, 42, 155, 158, 171, 172, 174, 175]],
  ["ИСТОРИКО-КУЛЬТУРНЫЙ", "СОБЫТИЙНЫЙ", [40, 53, 58, 72]],
  ["СОБЫТИЙНЫЙ", "ИСТОРИКО-КУЛЬТУРНЫЙ", [80, 83, 85, 90, 105, 108, 145, 177]],
  ["ЭКОЛОГИЧЕСКИЙ", "ИСТОРИКО-КУЛЬТУРНЫЙ", [88, 96, 112]],
  ["АКТИВНЫЙ", "ГАСТРОНОМИЧЕСКИЙ", [91]],
  ["ГАСТРОНОМИЧЕСКИЙ", "СОБЫТИЙНЫЙ", [95, 101, 104, 121, 123]],
  ["АКТИВНЫЙ", "ИСТОРИКО-КУЛЬТУРНЫЙ", [98, 114, 115, 128, 129, 143]],
  ["ЭКОЛОГИЧЕСКИЙ", "СОБЫТИЙНЫЙ", [111, 117, 120]],
  ["АКТИВНЫЙ", "СПОРТИВНЫЙ", [151]],
  ["ПРОМЫШЛЕННЫЙ", "ОБРАЗОВАТЕЛЬНЫЙ", [154]],
];

/**
 * The import of the 2024 document guessed categories from parts of words, and
 * its later runs skip rows that exist. Only untouched archive rows are corrected:
 * a row that an editor has published, reviewed or recategorized stays as it is.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  for (const [imported, reviewed, rows] of CORRECTIONS) {
    await db.execute(sql`
      UPDATE "cms"."events"
         SET "category" = ${reviewed},
             "image" = CASE WHEN "photo_source_type" = 'beltrip-fallback' AND "image" = ${STOCK_IMAGES[imported]}
                            THEN ${STOCK_IMAGES[reviewed]} ELSE "image" END
       WHERE "source_year" = 2024
         AND "source_row" IN ${rows}
         AND "status" = 'archived'
         AND "verification_status" = 'historical'
         AND "category" = ${imported};
    `);
  }
}

// The guessed categories are not worth restoring.
export async function down(): Promise<void> {}
