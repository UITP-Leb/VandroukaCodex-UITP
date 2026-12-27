/**
 * `npm run migrate` in production mode on the databases it can meet: an empty one, one whose first
 * installation was cut off, one with a part of the place catalog, and an old copy with UUID user ids.
 * Needs DATABASE_URL of a role that may create databases. The databases of the test are its own.
 */
import "./qaDatabase.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import pg from "pg";

const files = fs.readdirSync("migrations").filter((name) => name.endsWith(".sql")).sort();
const ids = files.map((name) => name.replace(/\.sql$/, ""));
const target = new URL(process.env.DATABASE_URL ?? "");
const database = `${target.pathname.slice(1)}_migrations`;
target.pathname = `/${database}`;

async function connected<T>(connectionString: string | undefined, use: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

const remove = () => connected(process.env.DATABASE_URL, (client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`));

async function newDatabase(): Promise<void> {
  await remove();
  await connected(process.env.DATABASE_URL, (client) => client.query(`CREATE DATABASE ${database}`));
}

/** What an installation leaves behind that was cut off after `count` files. */
async function applyFirst(client: pg.Client, count: number): Promise<void> {
  await client.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
  for (const name of files.slice(0, count)) {
    await client.query(fs.readFileSync(`migrations/${name}`, "utf8"));
    await client.query("INSERT INTO schema_migrations (id) VALUES ($1)", [name.replace(/\.sql$/, "")]);
  }
}

function migrate(): { ok: boolean; output: string } {
  const result = spawnSync("npm", ["run", "--silent", "migrate"], {
    encoding: "utf8",
    shell: process.platform === "win32",
    env: { ...process.env, NODE_ENV: "production", APP_ENV: "production", DATABASE_URL: target.toString() },
  });
  return { ok: result.status === 0, output: `${result.stdout}\n${result.stderr}` };
}

const recorded = () => connected(target.toString(), async (client) =>
  (await client.query<{ id: string }>("SELECT id FROM schema_migrations")).rows.map((row) => row.id).sort());

async function assertComplete(name: string): Promise<void> {
  const first = migrate();
  assert.ok(first.ok, `${name}: ${first.output}`);
  assert.deepEqual(await recorded(), [...ids].sort(), name);
  const second = migrate();
  assert.ok(second.ok, `${name}, second run: ${second.output}`);
  assert.ok(!second.output.includes("applying migration"), `${name}: the second run changed something`);
}

try {
  await newDatabase();
  await assertComplete("empty database");

  for (const count of [1, 5, 12, 23]) {
    await newDatabase();
    await connected(target.toString(), (client) => applyFirst(client, count));
    await assertComplete(`installation cut off after ${count} files`);
  }

  // The translations of the production catalog go to the whole catalog or to none of it.
  await newDatabase();
  await connected(target.toString(), async (client) => {
    await applyFirst(client, ids.indexOf("095_catalog_translations_001_2365"));
    await client.query("UPDATE location_catalog SET id = 'belarus-travel-1' WHERE id = 'pripyatsky-national-park'");
  });
  const partial = migrate();
  assert.equal(partial.ok, false, "a part of the catalog must stop the migration");
  assert.match(partial.output, /SOURCE GUARD failed/);

  // An old copy: the same tables, UUID user ids, no record of migrations.
  await newDatabase();
  await connected(target.toString(), async (client) => {
    await applyFirst(client, ids.indexOf("022_email_verification_schema_compat"));
    await client.query(`
      DO $$
      DECLARE
        link RECORD;
        links TEXT[] := ARRAY[]::TEXT[];
        statement TEXT;
      BEGIN
        FOR link IN
          SELECT c.conname, c.conrelid::regclass AS source, a.attname, pg_get_constraintdef(c.oid) AS definition
          FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
          WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass
        LOOP
          EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', link.source, link.conname);
          EXECUTE format('ALTER TABLE %s ALTER COLUMN %I TYPE uuid USING %I::uuid', link.source, link.attname, link.attname);
          links := links || format('ALTER TABLE %s ADD CONSTRAINT %I %s', link.source, link.conname, link.definition);
        END LOOP;
        ALTER TABLE users ALTER COLUMN id TYPE uuid USING id::uuid;
        FOREACH statement IN ARRAY links LOOP EXECUTE statement; END LOOP;
      END $$`);
    await client.query("DROP TABLE schema_migrations");
  });
  await assertComplete("old copy with UUID user ids");
  const invitee = await connected(target.toString(), (client) => client.query<{ type: string }>(
    "SELECT atttypid::regtype::text AS type FROM pg_attribute WHERE attrelid = 'friend_invites'::regclass AND attname = 'invitee_id'"
  ));
  assert.equal(invitee.rows[0]?.type, "uuid");
} finally {
  await remove();
}

console.log("Migration tests passed");
