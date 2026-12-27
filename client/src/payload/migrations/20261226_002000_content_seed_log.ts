import { MigrateUpArgs, MigrateDownArgs, sql } from "@payloadcms/db-postgres";

/**
 * Records which default links, pages, media slots and imported articles were already
 * offered to the editors. Links are the last step of the content sync, so a site that
 * has any has received all the defaults listed here.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "cms"."content_seed_log" (
      "seed_key" text PRIMARY KEY,
      "created_at" timestamptz NOT NULL DEFAULT now()
    );

    INSERT INTO "cms"."content_seed_log" ("seed_key")
    SELECT unnest(ARRAY[
      'link:primary:/about', 'link:primary:/planner', 'link:primary:/catalog', 'link:primary:/events', 'link:primary:/tariffs',
      'link:landing-legal:/privacy', 'link:landing-legal:/terms', 'link:landing-legal:/cooperation',
      'link:app-footer:/about', 'link:app-footer:/privacy', 'link:app-footer:/terms', 'link:app-footer:/payment-info', 'link:app-footer:/contacts',
      'media:site.logo', 'media:auth.hero.background', 'media:payment.webpay-logo', 'media:payment.schemes',
      'page:about:ru', 'page:tariffs:ru', 'page:contacts:ru', 'page:privacy:ru',
      'page:terms:ru', 'page:payment-info:ru', 'page:cooperation:ru', 'page:faq:ru'
    ])
    WHERE EXISTS (SELECT 1 FROM "cms"."site_links")
    ON CONFLICT DO NOTHING;

    DO $$ BEGIN
      IF to_regclass('public.blog_posts') IS NOT NULL AND EXISTS (SELECT 1 FROM "cms"."site_links") THEN
        INSERT INTO "cms"."content_seed_log" ("seed_key")
        SELECT DISTINCT 'blog-post:' || slug FROM public.blog_posts WHERE slug IS NOT NULL
        ON CONFLICT DO NOTHING;
      END IF;
    END $$;
  `);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`DROP TABLE IF EXISTS "cms"."content_seed_log";`);
}
