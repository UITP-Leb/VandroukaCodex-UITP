/**
 * Tells the support address that the daily database backup failed.
 * systemd starts it, see ops/systemd/vandrouka-db-backup-failed.service.
 */
import "../src/env.js";
import { readdir } from "node:fs/promises";
import { hostname } from "node:os";
import { emailSupportAddress, sendEmail } from "../src/lib/email.js";

const directory = process.env.DB_BACKUP_DIR?.trim() || "/var/backups/vandrouka/postgres";
const files = await readdir(directory).catch(() => [] as string[]);
// The name holds the time, so the last name is the newest copy.
const newest = files.filter((file) => /^vandrouka_\d{8}T\d{6}Z\.dump$/.test(file)).sort().at(-1);

await sendEmail({
  to: emailSupportAddress(),
  subject: "[Резервная копия] Ежедневная копия базы завершилась ошибкой",
  text: [
    `Сервер ${hostname()}: ежедневная резервная копия базы данных завершилась ошибкой.`,
    `Последняя полная копия: ${newest ? `${directory}/${newest}` : `в ${directory} нет ни одной`}.`,
    "",
    "Причина: journalctl -u vandrouka-db-backup.service -n 50",
    "Повторить: systemctl start vandrouka-db-backup.service",
  ].join("\n"),
});
