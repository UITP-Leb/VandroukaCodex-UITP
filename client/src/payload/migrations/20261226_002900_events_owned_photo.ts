import { MigrateUpArgs, sql } from "@payloadcms/db-postgres";

// The event form offers "BELTRIP" as a photo source, so the column has to accept it.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "cms"."enum_events_photo_source_type" ADD VALUE IF NOT EXISTS 'owned';
  `);
}

// PostgreSQL cannot remove a value from an enum type; an unused value is harmless.
export async function down(): Promise<void> {}
