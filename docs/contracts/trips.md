# Trips

## Trip workspace

Owns discussion, route, locations, budget, calendar, tasks, settings, members, and cross-section synchronization. Server DB is source of truth. `free-day` route placeholders are protected and are never removable or exposed to external-map actions. Canonical attraction stops remove their catalog selection; generated service/custom stops such as restaurant/accommodation/user-choice rows may be removed directly from the persisted route without deleting a catalog selection. After direct route edits, adjacent legs and the calendar must be rebuilt/persisted together. Short route legs (up to roughly 2 km) may auto-select or offer walking inside route construction without changing the trip-wide preferred transport. An empty route uses a dedicated compact empty state and must not expose route-level external-map actions until at least one real stop exists. Booking is no longer a user-facing section; legacy booking tables/endpoints remain read-compatible until a separate data-retention decision.

Activity selections keep immutable attribution and revisioned audit; retained bulk selections are never recreated. Budget allocations use stable memberships and exact server arithmetic. Linked estimates are idempotent planning rows, never payment actions. Primary migrations: `037` and `038`.

## Public read-only sharing

Trip route sharing is distinct from group invitations. `POST /api/trips/:tripId/share-link` creates a random 30-day public viewing token whose SHA-256 hash is stored in `trip_readonly_share_links` (migration `047_trip_readonly_share_links.sql`). `GET /api/trips/shared/:token` is the only unauthenticated trip-share read and returns a deliberately sanitized route/calendar snapshot: no member list, emails, chat, budget, organizer notes, tasks, invitation capability, or mutation endpoint. Public `/shared-trip/:token` is `noindex` and exposes no edit controls. QR codes and generic route sharing use this read-only link; group invitation QR codes continue to use the separate invite-token lifecycle. Never substitute one token type for the other.

Primary files: `server/src/trips/shareService.ts`, `server/src/trips/routes/index.ts`, migration `047`, `client/src/components/pages/SharedTripView.tsx`, `client/src/components/QRModal.tsx`, and `client/src/lib/pdfExport.ts`.

## Public guest planner

Owns the anonymous localized `/planner` preview and authenticated `/planner/import` confirmation, the narrow `/api/guest-planner/catalog|preview|import` facade, and session-only guest draft recovery. Anonymous preview never creates a user, trip, membership, route, or budget row. Canonical Belarus POIs are revalidated server-side with a hard five-place limit; foreign departure is transit-only. Route metrics come only from the configured OSRM response and degrade to a textual itinerary with null geometry, distance, and duration when geocoding or routing is unavailable. Import requires authentication, explicit confirmation, and an unexpired HMAC-signed draft; the draft UUID plus a transaction advisory lock makes retry/concurrent import create at most one trip. This subsystem must not reuse or change authorized onboarding, Alesya informational-guide, booking, or budget-ledger behavior. No database migration is required.

Primary files: `client/src/components/guest-planner/*`, `client/src/lib/guestPlanner.ts`, `server/src/guestPlanner/*`, and `qa/e2e/guest-planner.spec.mjs`.

## Participant transport and shared map

Trip Workspace owns per-member departure/return/transit plans at `/api/trips/:tripId/participant-transport`. Migration `033_participant_transport_routes.sql` gives accepted memberships stable IDs and stores one versioned travel plan per current membership; append-only repair `034_participant_membership_id_insert_compat.sql` populates that ID for every legacy/current membership insert path. Membership removal cascades the plan so it disappears from reads, realtime, and map layers. Members edit only their own plan, organizers may coordinate any accepted member plan, curators read only, and outsiders have no access. Foreign origin/return/transit is allowed after geocoding; the participant destination is a geocoded Belarus city/place and is not required to be a tourist-attraction stop. Domestic Belarus flights remain hidden by default and car actions are navigation/fuel only, never booking.

Participant transport ETA is deterministic and timetable-independent. Car, bus, transit, walk, flight, and train use distinct local estimation models; train prefers the small Belarus rail graph and falls back to a rail-distance model. OSRM may be used best-effort for car/walk geometry but never controls the displayed participant ETA. All such ETA/distance values are visibly approximate and must not be described as a real train/bus schedule. The plan-level duration/distance describes the outbound arrival journey; return travel remains explicit in per-leg data. Manual participant transport cost is nullable, belongs only to that membership, and is projected into the individual budget estimate immediately (with budget load as self-healing fallback).

The authenticated route screen uses participant plans instead of the legacy shared onboarding departure as the source of arrival/departure. The shared map renders each participant route separately with stable color/toggles/text alternative. Shared itinerary legs inside Belarus are a different concept: their displayed/persisted ETA also uses the local per-mode estimator, while external routing may be used only for visual geometry. Alesya receives participant transport plans plus the requesting user identity and must keep those plans separate from shared itinerary legs.

Every address lookup of the server (this one, the guest planner, `/api/geocode`, Alesya) goes through `server/src/lib/geocoder.ts`: one request per interval for the whole server, a cache, and a refusal `upstream-busy` when the turn would come later than `GEOCODER_MAX_WAIT_MS`. `/api/geocode` allows one visitor 20 lookups a minute that are not in the cache. Regression: `npm --prefix server run test:geocoder`.

Primary files: `server/src/trips/participantTransport.ts`, `server/src/trips/transportEstimator.ts`, `server/src/trips/routes/participantTransport.ts`, migration `033`, `client/src/lib/transportEstimator.ts`, `client/src/components/trip-workspace/TripRouteView.tsx`, `TripRouteMap.tsx`, and `client/src/types/participantTransport.ts`.

## Groups, invitations and curators

Trip Workspace owns the organizer/member permission matrix, eight-person capacity, invite lifecycle, group close/archive state, and realtime access revocation. Exactly one organizer is the trip owner. Active pending invitations reserve capacity until accept, revoke, decline, or expiry; invite acceptance rechecks capacity under a trip-row lock. Only opaque random invite tokens leave the server and only their SHA-256 hashes are persisted. `POST /trips/:tripId/invite` answers for every address: `pending`, `already_member`, `delivery_failed` or `group_full`; it returns 409 `GROUP_FULL` only when nobody fits. An address with an active invitation keeps its link and gets no second message, unless the last delivery failed (`delivery_failed_at`, migration `104`) or the request carries `resend: true`. The legacy join-by-trip-id path fails closed.

Letters to an address that a person typed leave from the mailbox of the site, which also carries sign-in codes, so `server/src/notifications/outgoingNotices.ts` counts them for one day (migration `103`; only a hash of the address is kept): 30 an hour and 60 a day from one sender, 10 a day to one address, 3 trip invitations and 1 friend request a day from one sender to one address. A letter that did not leave does not count for the address. A refused trip invitation changes nothing: an earlier link stays valid, the address is reported as `delivery_failed`, and a request where nobody could be invited answers 429 `INVITE_RATE_LIMITED`. Invitation links and QR codes are not counted.

A friend request that is sent again answers 202 and sends no second notice within a day. For 7 days after a refusal, and over the limits above, a new one answers 429 `FRIEND_REQUEST_LIMIT`. When both people ask each other they become friends at once (the answer carries `friend`), and every waiting request between two friends is closed together with its notice.

Curators are separate, time-bounded admin assignments rather than members. They see only actively assigned trips and may read trip/chat/route/calendar/budget plus post visibly attributed chat advice. They cannot invite, manage members, mutate planning data, enumerate trips, or inherit profile/friend/payment access. Closing or archiving keeps authorized history read-only and revokes pending invitations. Migration `031_group_roles_curator_invites.sql` is append-only and preserves legacy memberships/invites, including over-capacity groups, while blocking new joins above the limit.

Primary files: `server/src/trips/access.ts`, `server/src/trips/groupService.ts`, `server/src/trips/routes/members.ts`, `server/src/ws/*`, `client/src/components/JoinTripClient.tsx`, group workspace components, and the Payload curator operations route.

## Integrity safeguards

- Calendar upsert IDs are globally unique but writes are **trip-scoped**. A foreign trip's event ID must produce a conflict without changing any row. Batch upserts must roll back atomically if any ID belongs to another trip.
- Calendar events are ordered by date and start time everywhere; `position` only settles events that start together. `POST /calendar/sync-route` writes that order back to the route: it recognises a place by `route_stops.place_id`, reorders the existing location selections and never adds or removes one. A new pair of stops gets a walking leg up to roughly 2 km and the preferred transport of the trip above it.
- `PUT /calendar/events/batch` changes existing events and answers 409 `CALENDAR_STALE` for an ID that is gone or for an event that is no longer at `previous_date`/`previous_time`. The page sends only the events it changed, plus `order` with the IDs of the day. After a refusal it shows the days as the server sent them last, never its own earlier copy. `PUT /calendar/events` creates manual events and never a `cal-stop-*`, `cal-leg-*` or `cal-booking-*` one.
- Event kinds live in `server/src/trips/calendarEventTypes.ts` and in the constraint `calendar_events_type_check`; change both together.
- A published event added to a trip becomes a custom stop among the stops of its own day (`eventRouteSlot` in `client/src/lib/calendarEventRoute.ts`): by its time, or beside the nearest stop of that day when it has none. CMS events have no time of day yet, so the events calendar puts them at 12:00.
- Buttons on old Alesya cards add only a catalogue place with exactly that name and confirm with a notice. They never ask the assistant.
- `PUT /route` answers 409 `ROUTE_DAY_OUT_OF_RANGE` for a stop outside the trip dates. A stop that was already saved there may stay until somebody moves it.
- Only the trusted Next AI service, carrying `SERVICE_TOKEN` **and the actual user's bearer token**, may persist an AI-authored chat message through `/api/internal/trips/:tripId/messages/ai`. The browser route `/trips/:tripId/messages/ai-reply` rejects all posts; never restore browser-supplied AI author attribution. Failure to persist cannot appear as a saved AI message in the UI.
- `trips.start_date`/`end_date` are authoritative after onboarding. Settings saves also synchronize the `travelDates` creation-state snapshot and regenerate the route-derived calendar only when dates actually change; shortening dates that would strand stops or manually scheduled events returns HTTP 409, never silently drops/relocates them.
- Route leg metadata (`segments_json`, booked booking IDs, mode) belongs only to its exact ordered `(from_stop_id,to_stop_id)` pair; don't reuse old legs based on array positions after reordering.
- Confirmed bookings require a positive real amount; pending zero-amount drafts are allowed, negative amounts/refunds need a dedicated workflow. Payer and participants must be trip members; members cannot record another member as payer. A booking is deleted by its payer or by the organizer.
- `GET /budget` and the `budget` section of `/workspace` return the same role-based answer (`loadBudgetForRole`). A participant gets their own manual expenses, their own share of linked activity and transport expenses, and their personal limits; until they save a personal budget, the plan of the trip applies. A new total of the plan also replaces the organizer's personal total. A trip without a limit stores a total of 0. Costs left by a member who deleted the account stay in the trip with the organizer as payer and `source = 'former-member'`; nobody's own expenses include them. A curator gets a read-only summary of the whole trip.
- Budget totals are in the trip currency; an expense in another currency counts at the rate recorded with it. A currency switch (`PATCH /budget` or `PATCH /trips/:id`) converts the plan, category and personal limits, expenses, shares and the wizard copy in one transaction. `budget_currency_origins` (migration `114`) keeps what was entered, so switching back restores it unless the amount was edited since.
- A limit or an expense may not exceed the equivalent of 1,000,000 BYN in any currency (`BUDGET_CAP_EXCEEDED`). A stored amount above it stays readable. `POST /budget/expenses` accepts a client-made UUID `id`; a repeated request with it records one expense.
- Chat pagination uses a base64url cursor of `{t: ISO timestamp, id: message ID}` with stable PostgreSQL `(created_at,id)` descending order.
- Poll creation/voting follows the same paid-plan gate as other group chat actions. Revisit only if product explicitly chooses a separate free-poll entitlement.
- Regression: `npm run qa:db`, `npm run qa:api`, `npm run qa:e2e`; the calendar rules: `npm --prefix server run test:trip-calendar`, `npm --prefix client run test:trip-calendar`.

## Group chat and live connection

- An event goes to every connection of the trip, the author's own included: the chat may be open on their other device. The browser drops a repeat by message ID.
- Events with chat content (`new_message`, `message_updated`, `message_deleted`, `reaction_updated`, `poll_voted`) follow the paid-plan rule of `GET /messages`. A member without it stays connected and gets the updates of the trip only. The right is read on connection and with every membership recheck.
- The live connection does not replay anything. The browser reads the messages again when the connection opens, as far back as they are on the screen, after a break the tasks and the trip too, and joins them with what is on the screen (`applyLatestPage`). A change that comes live during such a request is newer than its answer. A trip loaded again never replaces the chat state of the browser (`keepChatState`).
- `POST /messages` and `POST /polls` accept `clientMessageKey` (up to 64 characters, unique per trip and author): a repeated request returns the stored message and is not announced again. The browser keeps the key while the same text is sent again after a failure.
- `POST /messages/read` only moves the mark forward. The browser reports a message once.
- Messages carry the present picture of their author; the stored copy is for authors without an account.
- The server handles the messages of one connection in order. A live position belongs to the connection that sent it and ends with it. A failed access check drops the message but not the connection; only a clear refusal closes it with 4003.
- A socket address needs a valid access token: take it from `getSocketToken`, never from `getAccessToken` directly. Reconnecting has no limit of attempts and starts at once when the page or the network is back.
- Changing the group remounts the chat: the position is no longer shared, the unfinished text stays with its group.
- The payment screen of the chat appears only after the server has refused this time: an earlier refusal may be from before the payment. A check that failed offers to repeat it.
- Regression: `npm --prefix server run test:group-chat` (database), `npm --prefix client run test:group-chat`, `npm run qa:e2e -- --project=chromium-1440 --grep "group-chat"`.

## Route and creation state

- Full `PUT /trips/:tripId/route` validates every leg endpoint against stop IDs in the same submitted graph; stop IDs must be unique. Foreign or dangling stop IDs are rejected with 400 *before* route deletion. Route replacement obtains a `trips` row `FOR UPDATE` lock inside its PostgreSQL transaction, serializing full replacements for the same trip. This prevents interleaved DELETE/INSERT; copies that became outdated are caught by the route revision (see below).
- `PATCH /trips/:tripId/creation` merges against the latest state inside a row-locked transaction, protecting independent simultaneous partial edits. Lazy initial-state creation uses compare-and-set to avoid overwriting state saved by another request. Existing full `PUT` still needs revision-precondition design for stale snapshots.
- Creation state belongs to the organizer. Other members may only add `routePlanning.dismissedSuggestedPlaceIds` and `dismissedSuggestedEventIds`; anything else is 403 `ORGANIZER_REQUIRED`. A completed trip never becomes a draft again: a write with `onboardingCompleted: false` returns 409 `ONBOARDING_ALREADY_COMPLETED`.
- The creation wizard continues only an own unfinished draft: the copy in the browser belongs to one user id and is removed at sign-out, otherwise the newest saved draft is used. A trip that My Trips already lists is never continued or deleted by the wizard. `onboardingCompleted: true` is the last request, after the route; a failure before it keeps the wizard open for another attempt. When the organizer opens a listed trip whose wizard was left on the summary, `useFinishListedDraft` saves the chosen places as the route, no more of them than the plan allows, and completes it.
- Authenticated `/trips/:tripId/workspace` hides SQL/internal exceptions behind sanitized section errors; details remain server-side. Responses use `private, no-store`.
- Regression: `npm --prefix server run test:route`, `npm run qa:db`, `npm run qa:api`.

## One route for all members

- `GET /trips/:tripId/route` returns a `revision` computed from the saved stops and legs. `PUT` with that revision answers 409 `ROUTE_REVISION_CONFLICT` with the current `route` when somebody has changed it since; the client applies its edit to that route and saves again. `PUT` without a revision replaces the route (creation of a trip, older pages). Stops and legs that stay keep their IDs.
- Choosing, removing or reordering places changes only their own stops: other stops, days, times and transport stay. A new place takes the requested seat (`position`, counted among points of interest) or the next free day, then the day with the fewest stops. Marking who goes or a status never touches the route. On the free plan a new place is refused with 402 `ROUTE_POINT_LIMIT` when the route already holds all the points of the plan, own points included: a longer route could not be saved afterwards. The whole route is built from the chosen places only while it is empty. New routes are spread over the trip by the same rule on the server (`scheduleAttractions`) and in the browser (`scheduleRouteSlots`).
- Only a new place has to be published in the catalog; a chosen place that was hidden later stays editable.
- Whoever leaves a trip (or deletes the account) is taken off its places in the same transaction. A place nobody else has chosen is removed together with its stop and entry fee.
- The worker restores a missing route only for a finished trip whose places were never edited by people.
- Every open trip page listens to `/ws` with one connection per tab. Events name the changed section and the page reloads it; `trip_deleted` and `access_revoked` close the trip for that person. When the server refuses a new connection, the page asks for the trip once more, so an end that came during a break is noticed too.
- Regression: `npm --prefix server run test:trip-route`, `npm --prefix server run test:route`, `npm --prefix client run test:trips`, `npm run qa:e2e -- --project=chromium-1440 --grep "trip-live-route"`.

## Trip list and opening a trip

- The browser never deletes a trip on its own. `client/src/lib/tripList.ts` only leaves unfinished drafts out of the lists; a trip with other people or pending invitations is always listed. "My trips" shows every listed trip.
- Opening `/dashboard/trip/:tripId` never creates a trip for a signed-in person. The workspace shows the trip once `GET /trips/:tripId` or the list has brought it; 403/404 shows "trip not found", any other failure offers a retry.
- `POST /trips` with an id that belongs to another owner answers 409 `TRIP_ID_TAKEN`; repeating it with one's own id returns the existing trip.
- Regression: `npm --prefix client run test:trips`, `npm run qa:db`, `qa/e2e/groups-invites-onboarding.spec.mjs`.

## Responsive shell

- The global sidebar is hidden up to and including 1024px; the compact navigation and the More dialog must be available from 320px to 1024px.
- The personal pages (`PersonalSessionPage`) have their own shell: up to and including 1024px the header holds notifications and the profile, the bottom bar has three sections, and the card that creates a trip is visible at every width.
- The trip sidebar becomes an accessible off-canvas dialog up to and including 1024px. The breakpoint of `TripWorkspaceMobileContext` must match the CSS, also that of the menu button in the chat header: the chat hides the common mobile header.
- Shared modal, drawer and compact navigation use `useAccessibleOverlay`: the topmost one owns Escape and Tab, locks body scroll and returns focus to its trigger.
- Browser matrix: `qa/e2e/responsive-foundation.spec.mjs`, `qa/e2e/dashboard-responsive.spec.mjs`, `qa/e2e/trip-workspace-responsive.spec.mjs`.
