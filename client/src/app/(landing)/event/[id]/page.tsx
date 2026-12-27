import { notFound } from "next/navigation";
import { LandingEventDetail } from "@/landing/LandingEventDetail";
import { getEventById } from "@/landing/data/eventsData";
import { localizeEvent } from "@/i18n/eventLocalization";
import { slugFromParam } from "@/lib/contentSlug";
import { findPublicEvent } from "@/lib/publicContentLookup";
import { createPageMetadata, requestAppLocale } from "@/lib/seo";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props) {
  const id = slugFromParam((await params).id);
  const locale = await requestAppLocale();
  const source = await findPublicEvent(id);
  const event = source ? localizeEvent(source, locale) : null;
  return createPageMetadata(`/event/${encodeURIComponent(id)}`, event?.title, event?.description, locale);
}

export default async function EventDetailPage({ params }: Props) {
  const id = slugFromParam((await params).id);
  const event = await findPublicEvent(id);
  if (event === null) notFound();
  // The page itself holds the bundled events and overlays the CMS edits.
  return <LandingEventDetail id={id} known={event && !getEventById(id) ? event : null} />;
}
