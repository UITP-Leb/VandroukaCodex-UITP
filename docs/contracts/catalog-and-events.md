# Catalog and events

## Canonical catalog and image rights

Owns stable Belarus POI/food lifecycle, provenance, public filters, stored-photo rights, catalog RAG linkage, and content moderation. Public reads require active `published` rows. User-facing browse/discovery card grids (public catalog, trip Locations, guest planner, onboarding recommendations, and catalog-backed Alesya cards) request only entries with a publishable stored photo; entries without an approved publishable image remain available for exact-ID/data workflows but must not render as browse cards. Unknown/unverified entry cost stays null and must not render a “price on request / cost to be confirmed” label on these cards. Unknown price is null; rating needs a safe source, scale, and review count; duration is visit duration, not opening hours. A stored photo is public only with approval, attribution, allowed license, safe source page, and verification timestamp; otherwise the image region collapses. A place whose approved photo fails to load stays in the trip Locations list without the image region. Hotels, availability, tickets, current prices, and opening hours remain live-provider data and never fall back to static catalog claims. Internal source references and supplier data are admin-only and must not enter public responses or RAG. Full contract: `docs/catalog-content-rights.md`.

Primary files: `server/src/catalog/*`, `server/src/seeds/locationCatalog.ts`, `server/src/trips/routes/locations.ts`, `server/src/rag/*`, catalog admin routes, catalog client cards, migrations `035_catalog_content_rights.sql`, `036_catalog_nullable_rating_compat.sql`, and additive Catalog 2.0 migration `052_catalog_v2_taxonomy_sources_photos.sql`, plus catalog QA.

Catalog 2.0 keeps the legacy primary `category` for compatibility and adds stable product `theme_tags`, `aliases`, UNESCO status, protected-area tags, and an `alesya_enabled` publication gate. Treat source-specific/raw tags as ingestion metadata, not product taxonomy. Public thematic collections are derived from `theme_tags`; UNESCO World Heritage, Tentative List, and Intangible Heritage must remain distinguishable even when the UI also offers an aggregate UNESCO collection. `location_catalog_sources` is internal provenance only and must never be serialized to public catalog responses or embedded into RAG text.

Belarus.by enrichment is a curated official-tourism coverage registry, not a general web copier. It may merge official taxonomy/provenance into an existing canonical row; it must not copy article prose or remote images wholesale. An unmatched registry entry may be created only from an explicitly reviewed creation payload with Belarus coordinates, locality/region, and BELTRIP-owned description, and every such create remains `draft` + inactive. Run `catalog:import:belarus-by -- --dry-run` before a write import. Every write import records a run ID and exact before/after taxonomy snapshots; `catalog:rollback:belarus-by -- --run=<id>` is the supported data rollback. Never publish imported drafts automatically.

Catalog photo discovery stores candidates separately from the canonical stored WebP. Search never publishes a candidate automatically. Wikimedia Commons candidates may be rights-verified only from per-file license metadata; Openverse is an aggregator and always requires explicit human confirmation against the original source page before import; Pexels requires its API key and preserves Pexels license/credit metadata; Unsplash API candidates are reference-only because the API hotlinking contract conflicts with BELTRIP's stored-copy pipeline, so automatic approval is blocked. Replacing a stored photo archives the previous WebP + rights metadata in `location_catalog_photo_history`; the admin rollback action restores the latest archived version.

`GET /locations/catalog?wish=` answers a wish written in free words, for example from the trip wizard. Every meaningful word is looked up on its own in names and descriptions, whatever its ending is (`server/src/catalog/wishSearch.ts`); places that answer more words, or answer them in the name, come first. `q` stays the search of one name or phrase. `nearLat`/`nearLng` are accepted only inside Belarus, so the browser leaves them out for a start abroad.

## CMS events and published knowledge

The 179 validated events form an immutable historical/annual-series baseline. CMS verified publications override only their matching source series/edition (`source_year` + `source_row`) even after editorial title changes. New verified published CMS events extend the baseline; drafts and unverified records must not be exposed through the public event API or assistant context. A historical bootstrap seed (`archived`/`historical`) never overwrites the verified source and never fills a field that the source leaves empty. The AI Next routes query current approved CMS entries via `client/src/lib/alesyaCmsEventContext.ts` for each question; if Payload is unreachable, use the baseline without pretending it is current. This does not reindex or replace the independent Express catalog RAG. Client-provided legacy chat history must be limited to user/assistant role text, with strict size bounds. Tests: `npm --prefix client run test:events`.

## Annual event calendar

- Public `GET /api/cms/events` is allowlist-filtered *after* serialization: published + verified or archived + verified/historical only. A draft/unknown CMS status must never be mapped to `published`.
- All 179 historical source rows are annual event **series**, not automatically confirmed dates for subsequent years. The public date wheel may use their months as seasonal discovery only; exact matching of day requires a verified edition in the selected year. Never mutate route dates to fake a future edition.
- Two marks in `allEvents179.json` change how a record is shown, never whether it exists. `oneOff` is a ceremony of one year (a capital of culture, for example): it has no season in later years and no annual-event notice. `duplicateOf` names the record of the same event: lists and the sitemap leave the second record out, its own address keeps working, and an editor's CMS record for it is shown again.
- `/events` shows every event of the selected month: confirmed ones first, then the seasonal records nearest to the selected day; the landing page shows the first three and the dashboard the first nine above its full list. The wheel runs from January of the current year to December of the next one, and a month that is already over leads to the next year. Only categories that have events are offered as filters.
- "Add to route" is offered only for a record with coordinates and a confirmed date that is not over (`canAddEventToRoute`). On the public event page the press restores the session, sends a guest to sign in and back, and picks the trip whose dates include the event and whose route the person may edit. A trip without dates of its own keeps the days offered by the wizard: when the event is not on them, the person is asked to pick the dates.
- Texts of the snapshot are written for visitors. Doubts, search history and missing confirmations belong to `researchNote` in `eventResearch179.json`, which stays on the server; a date known only by month reads "<month>; date to be confirmed".
- For a confirmed new edition using the same `sourceRow`, suppress redundant seasonal baseline selection for that annual series. In the years after it the newest edition stands for the series.
- Maintain consistent Russian/Belarusian/English/Chinese notices for unconfirmed annual-event dates outside public and dashboard card grids and on event detail pages; no annual-date badge on individual cards (product UI decision 2026-12-13). On the landing desktop calendar, align the cards to the selected date wheel center. Keep place titles responsive to card width; preserve full words wherever they fit. Run the updated mobile iPhone static regression and visual checks on desktop/tablet/phone.
- Regression: `npm --prefix client run test:events` and `qa/e2e/wave2-events-calendar.spec.mjs`.
- Payment processing, billing, WebPay, and associated business rules are explicitly outside this wave.

## Official catalog and events release

- `data/events-2024-05-05.json` is the canonical structured snapshot of the supplied 05.05.2024 document: exactly 179 events, source year 2024. Never shift those dates into a newer year. Payload sync imports them as historical archive records. Categories come from the reviewed `allEvents179.json`; `tools/generate_events_from_docx.py` guesses one only for a row that has no reviewed category.
- New/current event dates must be verified separately in CMS. Missing price is unknown, never silently "free".
- Belarus.by catalog enrichment uses the curated registry in `server/src/catalog/belarusByRegistry.ts`; provenance stays internal. Public UI/Alesya use canonical card fields, not source URLs.
- `npm run catalog:release:belarus-by` is fail-closed. It requires schema preflight, zero importer `needsReview`, rights-approved high-resolution stored photos, atomic draft publishing, release coverage validation, canonical catalog validation and RAG reindex.
- A photo is approved without a person only when its title names the place itself (`server/src/catalog/photoIdentity.ts`) and its size as stored passes the release gate. Do not weaken photo identity/license gates to get a green deployment. Resolve ambiguous candidates manually in the CMS.
- The exact Alexandria festival location is a first-class catalog card and must remain tagged for `ethno-tourism` and `event-tourism` with real coordinates.
- Production deploy must apply server SQL migrations and Payload migrations before content sync. Keep real `.env*`/keys outside Git.
- `scripts/release-official-content.sh` must finish with live public smoke checks for the 179-event 2024 archive, UNESCO/eco/Alexandria catalog rows, Belarus coordinates, stored-photo flags, Alexandria theme tags, and a working public WebP photo route before it prints `READY`.

## Calendar route points and UNESCO tags

- User-visible trip settings conflict errors, group-chat reaction accessibility labels,
  generated manual-calendar route stop prefixes, and Alesya onboarding fallback text
  must use the four language dictionaries rather than hardcoded Russian or English.
- Migrated calendar route points are synthetic `location_catalog` entries bearing
  `event-2024-*` IDs and `calendar-event` theme tags. They must **not** be
  classified as UNESCO Intangible Cultural Heritage. Migration 094 removes only
  erroneous intangible UNESCO taxonomy from these synthetic points, while
  preserving their IDs, coordinates, media, calendar routing and all CMS events.
  Real UNESCO catalog entries must retain their verified status.
- Inspect with `qa/sql/inspect-calendar-unesco.sql`; never bulk-remove UNESCO
  tags from the entire catalog or modify the 179 `cms.events` records to fix a
  catalog taxonomy error.

## Belarus.travel one-shot import

Belarus.travel scraping is a manual one-shot ETL only and must never run from app startup, PM2, cron, or user requests. Before a full scrape, the 20-card live preflight must run parser checks, real photo normalization checks, live field/photo checks, and the Geoapify coverage gate. Attraction coordinate coverage below 75% blocks the full scrape. The full snapshot independently records/enforces the same 75% coordinate-coverage minimum; a below-threshold snapshot may be retained for diagnostics but must not be imported. Photo QA must use the real catalog photo pipeline (`probeCatalogPhotoFromUrl` / Sharp WebP), not a synthetic fetch. Missing source photos remain explicit quality issues rather than fabricated placeholders. Geo fallback must prefer exact source address/POI evidence, may recover an explicit rural locality from source prose, and must reject title-locality conflicts rather than invent or silently drift coordinates.

## Belarus.travel staged publication

- Belarus.travel bulk ingestion uses a staged snapshot workflow, never a crawl directly coupled to PostgreSQL writes.
- `catalog:belarus-travel:preview100` scrapes exactly 100 landmark pages into a clean dedicated snapshot with photos and Geoapify, requires at least 75% coordinate coverage across attraction cards, imports only `ready` non-lodging rows into the currently configured PostgreSQL database, then runs `rag:index` so Alesya can retrieve them immediately.
- `catalog:belarus-travel:production3000` does the same for exactly 3000 discovered landmark pages. A failed snapshot coverage gate prevents database import; `needs-geocode`, `lodging`, and `failed` rows remain snapshot-only.
- Snapshot DB import uses the already-downloaded normalized WebP files; it must not redownload source photos. Moderated catalog rows remain protected. These scripts write to whichever `DATABASE_URL` the server process is configured to use: a local run updates the local app; a production-site update requires running the same command in the VPS production environment after deployment.

## Belarus.by curated import

- `npm run catalog:import:belarus-by` is preview-only by default. Database writes require explicit `--apply`; never change this to implicit writes.
- The importer may enrich an existing catalog row only from a specific curated registry entry matched by an exact normalized canonical name/alias or an explicit ordered `preferredCatalogIds` mapping for a reviewed legacy rename/duplicate. Reviewed-ID matches still require non-conflicting region/coordinate evidence; if the reviewed ID is absent, a different exact-name candidate is not silently substituted. Keyword/category heuristics, fuzzy matching, proximity matching, and catalog-wide taxonomy backfills are forbidden on the apply path. Proximity is used only as a strict 1 km create-blocker so an unmatched curated entry cannot create a near-duplicate; explicitly reviewed distinct nearby identities may be excluded. Every ambiguity goes to `needsReview`.
- Check the remote sources first, then build, safety-check and write the plan in one PostgreSQL transaction that locks the catalog against other writers, so an edit made during the source check is part of the plan. With `--require-no-review` an open `needsReview` entry stops the run before any write; planned updates/creates may never exceed the curated registry size; configured update/create caps may be bypassed only with explicit `--allow-large-change` after human review.
- `location_catalog_sources` writes from this importer are insert-only on `(catalog_id, source_url)`; a source known before only gets the registry mark by which the release finds the card. Rollback restores every column of the recorded snapshot, removes only the sources that its run inserted, ignores the marks of the search index, preserves any taxonomy/draft edited or published after import and reports `rollback-conflict` rather than overwriting moderator work.
- A place and address set by an editor (`moderated_by` is not a `catalog:*` script) are not replaced by the registry; such cards are listed in `keptByEditor` for a manual check and do not block a release. A card that an editor took off the site stays hidden: publication, photo approval and release validation skip it and list it (`hidden-by-editor`). A photo uploaded by hand to an imported draft is no such decision.
- After deploying against a real DB, run the preview first, inspect `plannedUpdates`, `plannedCreates`, `needsReview`, and `safety`, then run with `--apply` only if the plan is expected.
