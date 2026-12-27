import { cache } from "react";
import { getPayload, type Where } from "payload";

import { isPayloadDatabaseReachable } from "@/app/api/cms/payloadDatabase";
import type { BlogPost } from "@/data/blogPosts";
import type { AppLocale } from "@/i18n/locales";
import { curateCalendarEvents, getEventById, type AppEvent } from "@/landing/data/eventsData";
import config from "@payload-config";
import { postAddress } from "./articleFeed";
import { publicBlogPost } from "./blogPostRows";
import { publicEventsFromRows } from "./cmsEventRows";

/** Slug, or the id of a record that has none. */
function addressIs(address: string): Where {
  const bySlug: Where = { slug: { equals: address } };
  return /^\d{1,9}$/.test(address) ? { or: [bySlug, { id: { equals: Number(address) } }] } : bySlug;
}

/**
 * The CMS post that the journal shows at this address in this language, null when
 * there is none, undefined when the CMS did not answer: a page must not be reported
 * as missing because of a failed read.
 */
export const findPublicPost = cache(async (address: string, locale: AppLocale): Promise<BlogPost | null | undefined> => {
  try {
    if (!(await isPayloadDatabaseReachable())) return undefined;
    const payload = await getPayload({ config });
    const { docs } = await payload.find({
      collection: "blog-posts",
      overrideAccess: true,
      where: { and: [{ status: { equals: "approved" } }, addressIs(address)] },
      limit: 2,
      pagination: false,
    });
    return docs.map((row) => publicBlogPost(row, locale)).find((post) => post && postAddress(post) === address) ?? null;
  } catch (error) {
    console.error("[article] CMS lookup", error);
    return undefined;
  }
});

/** The event of the public calendar with this id; null and undefined as above. */
export const findPublicEvent = cache(async (id: string): Promise<AppEvent | null | undefined> => {
  const bundled = getEventById(id);
  if (bundled) return bundled;
  try {
    if (!(await isPayloadDatabaseReachable())) return undefined;
    const payload = await getPayload({ config });
    const { docs } = await payload.find({
      collection: "events",
      overrideAccess: true,
      where: { and: [{ status: { in: ["published", "archived"] } }, addressIs(id)] },
      limit: 2,
      pagination: false,
    });
    return curateCalendarEvents(publicEventsFromRows(docs) as AppEvent[]).find((event) => event.id === id) ?? null;
  } catch (error) {
    console.error("[event] CMS lookup", error);
    return undefined;
  }
});
