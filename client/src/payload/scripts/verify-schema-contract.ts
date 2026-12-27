import nextEnv from "@next/env";
import { getPayload, type SanitizedCollectionConfig } from "payload";
import { Pool } from "pg";

import config from "../payload.config";

nextEnv.loadEnvConfig(process.cwd());

const cmsCollections = [
  "admin-users",
  "site-media",
  "site-settings",
  "site-links",
  "site-texts",
  "blog-posts",
  "pages",
  "page-blocks",
  "events",
] as const;

/** Every option of a select field must be a value of the enum type behind its column. */
async function verifySelectOptions(databaseUrl: string, collections: SanitizedCollectionConfig[]) {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const { rows } = await pool.query<{ column_id: string; labels: string[] }>(`
      SELECT c.table_name || '.' || c.column_name AS column_id, array_agg(e.enumlabel::text) AS labels
      FROM information_schema.columns c
      JOIN pg_namespace n ON n.nspname = c.udt_schema
      JOIN pg_type t ON t.typname = c.udt_name AND t.typnamespace = n.oid
      JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE c.table_schema = 'cms'
      GROUP BY 1`);
    const columns = new Map(rows.map((row) => [row.column_id, row.labels]));
    const problems: string[] = [];
    let checked = 0;
    for (const collection of collections) {
      const table = collection.slug.replaceAll("-", "_");
      for (const field of collection.flattenedFields) {
        if (field.type !== "select" || field.hasMany || field.virtual) continue;
        const column = `${table}.${field.name}`;
        const labels = columns.get(column);
        const values = field.options.map((option) => (typeof option === "string" ? option : option.value));
        const missing = labels ? values.filter((value) => !labels.includes(value)) : values;
        if (missing.length) problems.push(`${column}: the database does not accept ${missing.join(", ")}`);
        checked += 1;
      }
    }
    if (problems.length) throw new Error(`Select options without a database value:\n${problems.join("\n")}`);
    return checked;
  } finally {
    await pool.end();
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required");

  const payload = await getPayload({ config });
  const verified: string[] = [];

  for (const collection of cmsCollections) {
    // This deliberately exercises Payload's generated Drizzle select for every
    // registered BELTRIP CMS collection. If code expects a column that an
    // explicit migration forgot to create, the deploy fails here before the
    // candidate is started.
    await payload.find({
      collection,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      pagination: false,
    });
    verified.push(collection);
  }

  const selects = await verifySelectOptions(
    databaseUrl,
    cmsCollections.map((slug) => payload.collections[slug].config),
  );
  console.log(`[payload-schema] ${selects} select field(s) match their database types`);

  console.log(
    `[payload-schema] runtime contract OK for ${verified.length} collection(s): ${verified.join(", ")}`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("[payload-schema] runtime contract FAILED");
    console.error(error);
    process.exit(1);
  });
