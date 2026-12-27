# Analytics privacy and consent

Analytics is opt-in through the pre-existing `vandrouka.cookie-consent` banner. `accepted` starts PostHog; `declined` resets the SDK and stops replay. There is no second banner. A signed-in user can also opt out with "Product analytics" in the profile privacy settings (`privacy.analytics`); that choice belongs to the account and applies in every browser. A browser with consent loads the profile when the page opens, and nothing is sent for an account until its choice is known.

The SDK does not start on pages whose address holds a token, code, invitation or request (`addressHoldsSecret`), be it in the path (`/shared-trip/...`), a parameter or the address inside `redirect=`; the same parts are cut from referrers. Its feature-flag request is disabled because `before_send` does not cover it.

Allowed properties: stable internal user id, locale, onboarding state, signup date, plan/subscription state only after an authoritative backend source exists, app version, step number, non-sensitive feature/provider category, and UTM/referrer metadata after consent.

Forbidden: email, name, passwords/hashes, access/refresh/reset/OAuth tokens, verification codes, payment or billing detail, full addresses, raw messages, notes, attachments, provider responses, profile/contact JSON, IP/device fingerprint values, and arbitrary form inputs. The client sanitizer removes values with sensitive keys and removes sensitive URL query keys; it is defense in depth, not permission to add PII. The property `token` of an event stays: it is the public project key, and the SDK drops an event without it.

Session replay is disabled by default. If enabled after approval, retain `mask_all_text`, `mask_all_element_attributes`, all-input masking, no canvas, no console/network recording, and route exclusions for Directus/Payload admin, authentication callback, password reset, payment provider, API-key, private-message and user-content views. Test replay in staging with a test account before production.
