/**
 * The daily database copy: settings, retention, failed copies, the storage outside the server and the
 * letter about a failure. pg_dump and pg_restore are stand-ins, so no database is needed.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

if (process.platform === "win32") {
  console.log("Database backup tests skipped: the stand-ins are shell scripts");
  process.exit(0);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "vandrouka-backup-"));
const at = (...parts: string[]) => path.join(root, ...parts);
const local = at("local");
const offsite = at("offsite");
const DAY = 24 * 60 * 60 * 1000;

const program = (name: string, body: string) => {
  fs.writeFileSync(at(name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return at(name);
};
const dump = program("pg_dump", `
for arg; do case "$arg" in --file=*) file="\${arg#--file=}";; esac; done
echo "$PGDATABASE $*" > "$file"
[ -z "$BROKEN_DUMP" ] || { echo "no space left" >&2; exit 1; }`);
const restore = program("pg_restore", "echo TABLE");

/** Runs a backup script in a folder with the settings files of a server. */
function run(script: string, settings: Record<string, string> = {}): Promise<{ code: number | null; output: string }> {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: root, NODE_ENV: "production", APP_ENV: "production", ...settings };
  const server = path.resolve(import.meta.dirname, "..");
  const child = spawn(process.execPath, [
    "--import", `file://${server}/node_modules/tsx/dist/loader.mjs`, `${server}/scripts/${script}`,
  ], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += String(chunk); });
  child.stderr.on("data", (chunk) => { output += String(chunk); });
  return new Promise((resolve) => child.once("close", (code) => resolve({ code, output })));
}
const backup = (settings: Record<string, string> = {}) => run("backupDatabase.ts", settings);

function leave(directory: string, name: string, days: number): string {
  const file = path.join(directory, name);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(file, "old");
  const time = new Date(Date.now() - days * DAY);
  fs.utimesSync(file, time, time);
  return file;
}
const names = (directory: string, ending: string) => fs.readdirSync(directory).filter((name) => name.endsWith(ending)).sort();
/** Where the manifest of the newest local copy says the outside copy is. */
const storedOffsite = () => JSON.parse(fs.readFileSync(path.join(local, names(local, ".json").at(-1)!), "utf8")).offsite;
const clean = () => { for (const directory of [local, offsite]) fs.rmSync(directory, { recursive: true, force: true }); };

const settingsFile = (name: string, database: string) => fs.writeFileSync(at(name), [
  `DATABASE_URL=postgresql://user:password@127.0.0.1:5432/${database}`,
  `DB_BACKUP_DIR=${local}`,
  `DB_BACKUP_PG_DUMP_BIN=${dump}`,
  `DB_BACKUP_PG_RESTORE_BIN=${restore}`,
  "DB_BACKUP_EXCLUDE_TABLE_DATA=public.knowledge_chunks",
].join("\n"));

try {
  // The same rule as for the server: a leftover .env does not win over .env.production.
  settingsFile(".env", "old_database");
  settingsFile(".env.production", "live_database");
  let result = await backup();
  assert.equal(result.code, 0, result.output);
  let [created] = names(local, ".dump") as [string];
  const content = () => fs.readFileSync(path.join(local, created), "utf8");
  assert.match(content(), /^live_database .*--exclude-table-data=public\.knowledge_chunks/);
  assert.deepEqual([names(local, ".sha256").length, names(local, ".json").length, names(local, ".partial").length], [1, 1, 0]);

  // A release asks for every table with an empty value, which wins over the settings file.
  clean();
  result = await backup({ DB_BACKUP_EXCLUDE_TABLE_DATA: "" });
  assert.equal(result.code, 0, result.output);
  [created] = names(local, ".dump") as [string];
  assert.doesNotMatch(content(), /exclude-table-data/);

  // A failed dump leaves no file and removes no older copy.
  clean();
  const expired = "vandrouka_20260101T000000Z.dump";
  leave(local, expired, 200);
  result = await backup({ BROKEN_DUMP: "1" });
  assert.equal(result.code, 1);
  assert.deepEqual(fs.readdirSync(local), [expired]);

  // Leftovers of a killed run go, a copy that is being written now stays.
  const stale = "vandrouka_20260102T000000Z.dump.partial";
  const active = "vandrouka_20260103T000000Z.dump.partial";
  for (const directory of [local, offsite]) {
    leave(directory, expired, 200);
    leave(directory, stale, 2);
    leave(directory, active, 0);
  }
  result = await backup({ DB_BACKUP_OFFSITE_DIR: offsite, DB_BACKUP_REQUIRE_OFFSITE: "true" });
  assert.equal(result.code, 0, result.output);
  for (const directory of [local, offsite]) {
    assert.deepEqual(names(directory, ".partial"), [active], directory);
    assert.equal(names(directory, ".dump").length, 1, directory);
    assert.ok(!fs.existsSync(path.join(directory, expired)), directory);
  }

  // The storage outside the server is out of reach: the local copies are complete and the old ones go.
  const unreachable = path.join(dump, "copies");
  for (const [required, code] of [["false", 0], ["true", 1]] as const) {
    clean();
    leave(local, expired, 200);
    result = await backup({ DB_BACKUP_OFFSITE_DIR: unreachable, DB_BACKUP_REQUIRE_OFFSITE: required });
    assert.equal(result.code, code, result.output);
    assert.match(result.output, /offsite copy failed/i);
    [created] = names(local, ".dump") as [string];
    assert.ok(created && created !== expired && !fs.existsSync(path.join(local, expired)), `required=${required}`);
    assert.equal(storedOffsite(), null, `required=${required}`);
  }

  // A copy that breaks off outside the server leaves nothing there either.
  clean();
  fs.mkdirSync(offsite);
  const brokenCopy = program("pg_restore_and_lock", `echo TABLE; mkdir -p "${offsite}/$(basename "$2" .partial)/taken"`);
  result = await backup({ DB_BACKUP_OFFSITE_DIR: offsite, DB_BACKUP_PG_RESTORE_BIN: brokenCopy });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /OFFSITE COPY FAILED/);
  assert.deepEqual(names(offsite, ".partial"), []);
  assert.equal(storedOffsite(), null);

  // The letter about a failure names the newest complete copy.
  let letter = "";
  const smtp = net.createServer((socket) => {
    let data = false;
    socket.write("220 localhost\r\n");
    socket.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      if (data) {
        letter += text;
        if (!letter.endsWith("\r\n.\r\n")) return;
        data = false;
        socket.write("250 queued\r\n");
      } else if (/^DATA/i.test(text)) {
        data = true;
        socket.write("354 go\r\n");
      } else {
        socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  try {
    result = await run("reportBackupFailure.ts", {
      SMTP_HOST: "127.0.0.1", SMTP_PORT: String((smtp.address() as AddressInfo).port),
      SMTP_AUTH_REQUIRED: "false", SMTP_REQUIRE_TLS: "false", EMAIL_FROM: "server@example.test", SUPPORT_EMAIL: "support@example.test",
    });
  } finally {
    smtp.close();
  }
  assert.equal(result.code, 0, result.output);
  assert.match(letter, /^To: support@example\.test/m);
  const body = letter.slice(letter.indexOf("\r\n\r\n") + 4);
  const text = /base64/i.test(letter) ? Buffer.from(body, "base64").toString("utf8") : body.replace(/=\r\n/g, "");
  assert.ok(text.includes(names(local, ".dump")[0]!), text);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("Database backup tests passed");
