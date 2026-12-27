# Catalog content and image-rights contract

The canonical catalog contains stable Belarus POIs and food experiences. Hotels, transport, tickets, current prices, availability, and current opening hours remain live-provider data and must not be invented from catalog records.

## Publication lifecycle

- Public reads require both `is_active = true` and `content_status = 'published'`.
- Lifecycle values are `draft`, `pending`, `published`, `rejected`, and `archived`.
- Canonical seed IDs are published; unrelated rows are preserved and fail closed as `pending` after migration 035 until moderated.
- The seed of a worker start only adds bundled places that the database does not have. It never rewrites a stored name, text, price, point, status or photo: these belong to the editors. The one exception is a Belarusian or Chinese field that is an exact copy of the Russian text; it takes the translation from `server/src/seeds/attractionTranslations.ts`.
- A correction of a bundled place therefore needs two changes: the bundled file for new databases and a migration that matches the exact old value for existing ones.
- The name filter that hides hospitals, schools and other institutions is only a guess. A row with a moderator decision (`moderated_at`) is shown whatever its name is. Of several rows with one name and one point the row with an approved photo is shown.
- When one place exists under two ids, the extra row is archived with `source_reference = 'MERGED_INTO:<id>'` and never deleted, because saved trips refer to it. `preferredCatalogIds` of the Belarus.by registry names the remaining id first.
- Catalog edits and failed RAG refreshes persist `rag_status = 'pending'`. Only a successful refresh persists `indexed`, and only for the places that are in the index afterwards.
- Public and guest responses never expose internal source references or RAG metadata.

## Public API

`GET /api/locations/catalog` supports:

- `category=culture|food|nature|entertainment`; normalized groups retain compatible legacy source categories;
- `city=<exact city>` and `q=<text>`;
- `theme=<tag[,tag...]>` using the stable Catalog 2.0 theme taxonomy; multiple tags use overlap/OR semantics, which also supports an aggregate UNESCO collection;
- `page>=1` and a server-clamped `limit` of at most 48;
- `minPrice` and `maxPrice` from 0 through 1,000,000 BYN;
- `unknownPrice=include|exclude|only` (default `include`).

When a price range is supplied with `unknownPrice=include`, verified prices are range-filtered and unknown prices remain in the result. `exclude` removes unknown prices; `only` returns only unknown prices. The response repeats this policy in `pricePolicy` so the UI can explain it.

Stable ordering is category, city, localized Russian/canonical name, then stable ID. Draft, pending, rejected, archived, inactive, and foreign tourist records are not public.

## Metadata semantics

- Unknown entry fee is `null`, never zero. Zero is displayed only for a sourced free entry.
- Rating is an editorial value on the 0..5 scale and is public whenever it is inside that scale. Its source URL, scale and review count are optional and are published next to it when recorded.
- Visit duration is editorial/sourced duration, never opening hours.
- Price and opening-hours metadata carry verification/freshness state; stale values are labelled.
- Missing BE/ZH source translations use an explicit RU fallback marker. Missing localization is never silently represented as a translation.
- City, region, opening hours, season and visit duration are stored in Russian. Their labels in the other languages come from `client/src/i18n/catalogTerms.json`; `npm run test:catalog` fails when a bundled place uses a value without a label.


## Catalog 2.0 taxonomy and official provenance

The compatibility `category` remains one of `culture`, `food`, `nature`, or `entertainment`; an importer writes it through `normalizeCatalogCategory` and keeps the detailed value in `source_category`. Product-facing thematic classification is separate and lives in `theme_tags`. Stable tags include sightseeing, UNESCO World Heritage/Tentative/Intangible, eco/religious/ethno/military-history/gastronomic/active tourism, national park, nature reserve, zakaznik, Ramsar, and biosphere. Raw upstream `source_tags` are never promoted into the public product contract.

`aliases`, `unesco_status`, and `protected_area_tags` support canonical deduplication and precise thematic filtering. UNESCO World Heritage, Tentative List, and Intangible Heritage are not interchangeable. Struve Arc map points are separate canonical place candidates rather than one invented map coordinate. Intangible heritage may be attached only to a genuine physical anchor; no synthetic coordinates are created for an abstract tradition.

`location_catalog_sources` stores multi-source provenance for audit/deduplication. It is admin/internal data only. The Belarus.by registry is a coverage map of official tourism entities and themes, not permission to reproduce Belarus.by articles or photographs. Import merges only taxonomy and aliases explicitly declared by a curated registry entry into an exact canonical name/alias match or an explicit reviewed legacy identity in ordered `preferredCatalogIds`. A reviewed ID is still checked against region/coordinates, and if that ID is absent the importer does not substitute another exact-name row automatically. Keyword/category heuristics must never mass-classify the existing catalog; fuzzy/proximity matching is never an identity decision. Proximity is only a strict 1 km blocker before creating a new draft, with narrowly enumerated `nearbyDistinctCatalogIds` for known separate objects such as the Krasny Bereg estate versus the children’s memorial. New rows require a complete verified creation payload and always start inactive as drafts; entries marked `publishIfNew: false` are review-only when no canonical row exists.

The Belarus.by CLI is preview-only by default. A database write requires explicit `--apply`; the complete plan is built before any write, inside the same transaction that applies it, and is hard-blocked if a plan exceeds the curated registry size and is blocked at configured update/create caps unless an explicit large-change override is supplied after review. The apply phase is one PostgreSQL transaction, provenance insertion is non-destructive (a source known before keeps its name, type and dates), and every change has a before/after snapshot. Rollback refuses to overwrite taxonomy or delete a created draft if that row was edited after the import, reporting a `rollback-conflict` instead. This makes catalog content rollback conservative and avoids erasing later moderator work.

## Images

A stored catalog image is public only when all of these are present:

1. explicit approval;
2. attribution;
3. an allowlisted license (`CC0`, supported `CC-BY`/`CC-BY-SA`, public domain, or reviewed proprietary use);
4. a safe public HTTP(S) source page;
5. a valid verification timestamp.

Remote import pins the validated public DNS address for the request, revalidates every redirect, permits at most four redirects, enforces a 30-second total timeout, accepts image content types only, rejects empty bodies, and caps input at 10 MiB. Private/local/link-local/documentation IPs, credentials, `data:`, `file:`, and local hostnames are rejected. Broken or missing images collapse without generic travel artwork. Public cards show place-specific alt text. A photo under CC BY or CC BY-SA also shows its author and license on the card, linked to the source; photos whose license does not demand a credit (public domain, CC0, Pexels, reviewed proprietary use) carry none on the cards of the public catalog. The open card of a place inside a trip shows the credit of every photo.

The catalog names a stored photo with the version of its file (`photo.webp?v=<start of content_hash>`); that address may be kept by browsers for good, and a replaced or restored photo gets another one. Database rows, saved routes and chats hold the address without a version: it always answers with the current photo and is checked again after five minutes (pages ask for it as `?v=current`, past the copies that browsers were once told to keep for a year). The service worker does not store photos of the backend.

The worker downloads missing approved photos in passes over the whole list, every six hours. An address that does not answer is tried once in a pass and does not hold up the places after it. A photo that an editor stores or withdraws during the download is left as it is.

Photo candidate discovery is non-publishing. The provider rules are:

- Wikimedia Commons: read per-file author/license metadata; only allowlisted licenses can be approved.
- Pexels: optional API integration; an approved stored copy keeps the Pexels license, photographer credit, source page, and verification timestamp.
- Openverse: discovery only until an administrator opens the original source and explicitly confirms the license/attribution. Openverse metadata alone is not sufficient verification.
- Unsplash: API results are reference-only in this stored-media workflow. Automatic approval/copying is blocked because the API requires hotlinking and download tracking.

Approving a new candidate and uploading a file in the editor archive the current stored WebP and rights metadata first. `POST /api/admin/content/catalog/:id/photo-rollback` restores the latest archived photo. The admin panel has no buttons for the rollback and for candidates; the routes are called directly by an administrator with a content role. Candidate URLs themselves are never used as public card images; public cards continue to render only the normalized stored WebP endpoint.

## RAG boundary

Only active published rows are indexed. Internal source references and supplier contact fields are not included. Ratings, prices, and opening hours enter a chunk only when their required provenance is present; provider failure leaves the item pending rather than inventing content. Accommodation search has no static-catalog fallback.

## Validation and rollback

Run:

```bash
cd server
npm run catalog:validate
npm run test:catalog
cd ../client
npm run test:events
npm run check:i18n
```

`catalog:validate` writes a sanitized `qa/artifacts/catalog-<UTC>/catalog-quality.json` report with duplicate, coordinate, category, locale, source, URL, staleness, image-rights, publication, and RAG-policy findings plus counts by group, locale, region, source batch, and status. Blocking violations produce a nonzero exit; missing/stale/unlicensed candidates remain visible warnings and are never deleted automatically.

Migrations `035_catalog_content_rights.sql`, `036_catalog_nullable_rating_compat.sql`, and `052_catalog_v2_taxonomy_sources_photos.sql` are additive. Migration 036 drops only the legacy `location_catalog.rating NOT NULL` constraint so unknown ratings can be represented honestly as null. Migration 052 adds taxonomy, import-run/provenance, photo-candidate, and photo-history structures without dropping existing data. Catalog 2.0 content changes are rolled back through the recorded import run and photo history; the additive schema can safely remain in place. Before a Belarus.by apply, run `npm run catalog:import:belarus-by -- --no-fetch` (or omit `--no-fetch` to verify sources) and review `plannedUpdates`, `plannedCreates`, `needsReview`, and `safety`. Only then use `npm run catalog:import:belarus-by -- --apply`. Production removal of columns/tables still requires a separately reviewed backup/restore plan; there is deliberately no destructive down migration.
