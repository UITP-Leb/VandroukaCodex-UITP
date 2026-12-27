# Localization

## Dates

Browsers based on Chromium have no Belarusian dates: `Intl` answers in the language of the browser. Format every visible date with `formatLocaleDate` / `localeDateParts` (`client/src/i18n/formatDate.ts`), which brings its own Belarusian months and weekdays, and pass date-fns patterns through `datePattern` (`client/src/lib/dateUtils.ts`), which holds the Chinese order. Never join a day and a month by hand.

## Editorial content

Reader-facing CMS `pages` and `page-blocks` are published only on their exact locale (`ru`, `be`, `en`, `zh`). Do not fall back to a Russian CMS body on non-Russian routes. Built-in legal/about/pricing content continues to use the per-language i18n dictionaries when no matching published CMS page exists; additional dynamic CMS-only pages return 404 until a reviewed translation is published.

CMS site-text/link/media-ALT and SEO overrides must be language-specific: missing non-Russian values fall back to bundled i18n/SEO copy or remain absent, never silently leak `value_ru`, `label_ru`, or `seo_title_ru`. Legal entity names, contact values and explicit photo attributions are factual fields, not automatically translated.

Approved `cms.blog_posts` use `source_locale` plus optional JSON `translations` keyed by target locale. Translated versions require complete title/excerpt/content and `sourceDigest` matching SHA-256 of the current original `[title, excerpt, content, tags, author_role]`. A changed original invalidates stale published translations immediately; articles without reviewed translations are not shown on other language feeds. The app never machine-translates user-submitted text. Additive migration `20261011_080000_blog_localization` must be applied in the standard release process. No changes to moderation, user content, or existing post IDs. Do not publish draft translation fields or change this fail-closed behavior without an explicit product decision.

## Interface dictionaries

The four dictionaries hold the same keys. A text with a number that changes a word is written with all four forms (`_one`, `_few`, `_many`, `_other`) in every language and asked for with `count`; days and nights use `common.dayCount` and `common.nightCount`. `npm run check:i18n` also fails when the code asks for a key that is not written or leaves out a parameter of its text. The length of a trip is counted from its dates for the reader (`tripDurationText`), the text saved with a route keeps the language of its author.

## E-mails and invitations

For email verification/login, password reset, change of the account address, trip invitations and friend requests, use `server/src/lib/publicMessageCopy.ts`. Resolve recipient locale from `profile_json.language` if present; otherwise use the selected interface locale in the request's `Accept-Language` header. The Next BFF routes pass that language on with `visitorHeaders` (the language cookie, otherwise the browser's header); a new account stores it as its profile language, so later letters keep it. A BFF route that could not reach Express answers with a `code` and no text, and the page shows its own translated one. Do not translate user-generated trip names, personal messages, or alter invite token handling. Escape names/URLs in outbound HTML; names and trip titles typed by people pass `letterText` (one short line, web addresses in them do not become links). The assistant fallback follows the language of the current message or selected interface. Readonly and group-invite links stay distinct; locale changes only their URL prefix, not tokens or permissions. PDF export has unresolved simplified-Chinese font coverage (Roboto VFS); do not claim it is fully localized until verified.
## Reminders and PDF

System trip reminders in `GET /notifications` are re-rendered on each read from authoritative calendar and trip data in the caller's `Accept-Language` locale (RU/BE/EN/ZH). Other stored notifications retain authored text; when the original reminder's source row is gone, fall back to the stored snapshot. NotificationCenter re-fetches on language switch. Reminder emails link to the saved recipient locale. The worker writes the reminders of the app first and sends their letters in a separate pass. A letter that did not leave is repeated with a growing delay (`email_next_attempt_at`, migration `103`) until the event, or until the one-hour reminder replaces it; a late letter does not say how much time is left. It is dropped when the event moved, the person left the trip or switched the letters off.

Chinese pdfmake exports require an authorized local TrueType file at `client/public/fonts/beltrip-cjk-regular.ttf`; the binary is not shipped with source patches. PDF rendering must fail with localized actionable text instead of silently emitting unsupported glyphs when it is absent. Do not download fonts from arbitrary third-party CDNs in the client. Maintain all three PDF export templates.

## API errors, Alesya and notifications

- User-facing API errors with an exact known system string are localized via `server/src/lib/publicApiLocalization.ts` on ordinary-user `/api/...` endpoints. The `message` of an `/api/auth` answer is a system text too and goes through the same dictionary. A new refusal or note that a page shows as it is needs an entry in all four languages. A failure without a server text (no connection, timeout, an error page) is worded by `client/src/lib/apiClient.ts` from `apiErrors.*`; screens that call `fetch` themselves pass the error through `authErrorMessage`. Keep `code`, status and other fields unchanged. Never translate arbitrary server exceptions or user-written text.
- Alesya `/api/ai/route` returns four-language route summary and known localized place names from RAG `names` fields; do not fabricate localized descriptions not present in source data. Chat refuses out-of-scope questions on the user's selected language and includes locale in its system prompt.
- Friend-request, accepted-request and trip-invite notifications are relocalized at read-time from structured invitation records, without overwriting stored text or attempting to translate user chat messages.
- The panel also shows notices the browser makes from the loaded trips; their "read" and "deleted" marks live on the server. `PUT /notifications/state` adds the sent marks to the saved ones and keeps the last 500 of each kind, so a page sends only its own new marks.
- Chinese PDF remains dependent on an approved TrueType font in `client/public/fonts/beltrip-cjk-regular.ttf`. The optional user-controlled installation helper is `tools/install-beltrip-cjk-font.ps1`. No font binaries are distributed in the patch.
