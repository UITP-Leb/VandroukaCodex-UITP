"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, CalendarDays, ExternalLink, Mail, MapPin, Phone, Plus, UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import Footer from "../components/Footer";
import Header from "../components/Header";
import NotFoundNotice from "../components/NotFoundNotice";
import { allEvents, annualDateIsOpen, annualEventDateNotice, type AppEvent } from "../data/eventsData";
import { useCmsEvents } from "../lib/cmsContent";
import { withMessages } from "@/i18n/withMessages";
import { localizeEvent } from "@/i18n/eventLocalization";
import { BROWSER_LOCALE_TAGS, normalizeAppLocale, withLocale } from "@/i18n/locales";
import { formatEventDate } from "../lib/calendar";
import { useAuthStore } from "@/store/authStore";
import { useTripsStore } from "@/store/tripsStore";
import { addCalendarEventToTrip, canAddEventToRoute, eventHasRouteCoordinates, tripForEvent } from "@/lib/calendarEventRoute";
import { getListedTrips } from "@/lib/tripList";
import { getAccessToken } from "@/lib/apiClient";
import { routeSaveErrorText } from "@/lib/routePointLimit";
import { showToast, Toaster } from "@/lib/toast";

/** The public pages do not load the colours of the app that the messages are painted with. */
const TOASTER_STYLE = {
  "--c-surface-raised": "#FFFFFF",
  "--c-text": "#171717",
  "--c-text-faint": "#6B6B66",
  "--c-border": "#E8E8E5",
  "--c-success": "#2F8B68",
  "--c-success-soft": "#E6F2EA",
  "--c-danger": "#C94A3A",
  "--c-danger-soft": "#FDEDEA",
  "--shadow-md": "0 4px 12px rgba(23, 23, 23, 0.07), 0 2px 4px rgba(23, 23, 23, 0.04)",
} as CSSProperties;

export function EventNotFound() {
  const { t, i18n } = useTranslation();
  const locale = normalizeAppLocale(i18n.language);
  return <NotFoundNotice title={t("event.notFound")} backHref={withLocale("/events", locale)} backLabel={t("event.back")} />;
}

/** `known` is the CMS event that the server has already read for this address. */
function EventDetail({ id, known }: { id: string; known: AppEvent | null }) {
  const { t, i18n } = useTranslation();
  const locale = normalizeAppLocale(i18n.language);
  const cmsEvents = useCmsEvents(allEvents);
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [tinyImage, setTinyImage] = useState(false);
  // A few source photos are thumbnails: enlarged more than twice they are only a blur, so there they keep their size.
  const measureImage = useCallback((image: HTMLImageElement | null) => {
    if (!image?.complete || !image.naturalWidth || !image.naturalHeight) return;
    const enlarged = Math.max(image.clientWidth / image.naturalWidth, image.clientHeight / image.naturalHeight);
    setTinyImage(image.naturalWidth < 400 && enlarged > 2);
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const sourceEvent = cmsEvents.find((item) => item.id === id) ?? known;
  const event = sourceEvent ? localizeEvent(sourceEvent, locale) : null;
  const formattedDate = event ? formatEventDate(event, BROWSER_LOCALE_TAGS[locale]) : "";
  const dateOpen = sourceEvent != null && annualDateIsOpen(sourceEvent, new Date().getFullYear());
  const officialLink = event?.link && /^https?:\/\//i.test(event.link) ? event.link : null;
  const mapLink = eventHasRouteCoordinates(sourceEvent)
    ? `https://yandex.ru/maps/?pt=${event.longitude},${event.latitude}&z=14&l=map`
    : null;

  const addToRoute = async () => {
    if (!canAddEventToRoute(sourceEvent) || adding) return;

    setAdding(true);
    try {
      // Public pages do not load the account: the first press finds out who it is and which trips they have.
      await useAuthStore.getState().initializeAuth();
      const { isAuthenticated, isGuest } = useAuthStore.getState();
      if (!isAuthenticated || isGuest) {
        router.push(`${withLocale("/auth", locale)}?redirect=${encodeURIComponent(withLocale(`/event/${encodeURIComponent(sourceEvent.id)}`, locale))}`);
        return;
      }
      // Without an answer of the server nothing is known about the trips, so this is a failure, not a missing trip.
      if (!getAccessToken()) throw new Error("SESSION_UNAVAILABLE");
      await useTripsStore.getState().fetchTrips();
      const { trips, activeTrip, loadFailed } = useTripsStore.getState();
      const tripId = tripForEvent(sourceEvent, getListedTrips(trips), activeTrip);
      if (!tripId && loadFailed) {
        showToast.error(t("personal.trips.loadError"));
        return;
      }
      if (!tripId) {
        showToast.info(t("publicUi.selectTripBeforeEvent"));
        return;
      }
      await addCalendarEventToTrip(sourceEvent, tripId);
      const added = t("tripWorkspace.route.nearbySuggestion.added", { name: event?.title ?? sourceEvent.title });
      const tripName = trips.find((trip) => trip.id === tripId)?.name;
      showToast.success(tripName ? `${added} · ${tripName}` : added);
    } catch (error) {
      if (error instanceof Error && error.message === "EVENT_OUTSIDE_TRIP") {
        showToast.info(t("publicUi.eventDateOutsideTrip"));
      } else if (error instanceof Error && error.message === "EVENT_DATE_MISSING") {
        showToast.info(t("onboarding.transportReasonSelectDate"));
      } else if (error instanceof Error && error.message === "EVENT_ALREADY_ADDED") {
        showToast.info(t("onboarding.alreadyInRoute"));
      } else {
        showToast.error(routeSaveErrorText(error, t, "tripWorkspace.route.nearbySuggestion.addError"));
      }
    } finally {
      setAdding(false);
    }
  };

  if (!event) return <EventNotFound />;

  return (
    <div data-beltrip-page="event-detail" className="bg-white min-h-screen text-black font-sans flex flex-col">
      <Header />

      <main className="flex-1 w-full pt-24 md:pt-32 pb-24">

        {/* Top Image Banner */}
        <div className="w-full h-[50vh] min-h-[400px] relative">
          {event.image ? (
            <img
              ref={measureImage}
              src={event.image}
              alt={event.title}
              onLoad={(loaded) => measureImage(loaded.currentTarget)}
              className="w-full h-full object-cover"
              style={tinyImage ? { objectFit: "scale-down" } : undefined}
            />
          ) : (
            <div className="absolute inset-0 bg-black" role="img" aria-label={t("publicUi.photoUnavailable")} />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-white via-white/40 to-transparent"></div>
        </div>

        {/* Content Area */}
        <div className="w-full max-w-[1200px] mx-auto px-4 md:px-6 relative -mt-24">

          <Link href={withLocale("/events", locale)} className="inline-flex items-center gap-2 text-sm font-bold uppercase tracking-widest hover:text-black transition-colors mb-8 relative z-10 drop-shadow-md">
            <ArrowLeft className="w-4 h-4" /> {t("event.back")}</Link>

          <div className="bg-white border border-black/5 rounded-3xl p-6 md:p-12 relative z-10 backdrop-blur-sm">

            <div className="flex flex-col md:flex-row justify-between items-start gap-8 mb-12">
              <div>
                <div className="mb-6 flex flex-wrap gap-2">
                  <span className="bg-transparent border border-black/10 text-black/80 text-[10px] md:text-xs font-bold px-4 py-1.5 rounded-full uppercase tracking-wider inline-block">
                    {event.category}
                  </span>
                  {dateOpen ? (
                    <span className="bg-neutral-100 border border-black/10 text-black/60 text-[10px] md:text-xs font-bold px-4 py-1.5 rounded-full uppercase tracking-wider inline-block">
                      {annualEventDateNotice(locale)}
                    </span>
                  ) : event.status === "archived" ? (
                    <span className="bg-neutral-100 border border-black/10 text-black/60 text-[10px] md:text-xs font-bold px-4 py-1.5 rounded-full uppercase tracking-wider inline-block">
                      {t("event.archive")}
                    </span>
                  ) : null}
                </div>
                <h1 className="text-[36px] md:text-[56px] lg:text-[72px] leading-[0.9] font-black uppercase tracking-tight text-black break-words max-w-2xl">
                  {event.title}
                </h1>
              </div>
              {canAddEventToRoute(sourceEvent) ? (
                <button
                  type="button"
                  onClick={() => void addToRoute()}
                  disabled={adding}
                  className="flex items-center gap-2 font-bold px-6 py-3 rounded-full transition-all uppercase tracking-widest text-xs md:text-sm shrink-0 border bg-transparent text-black border-black/10 hover:border-black hover:text-black disabled:opacity-40 disabled:cursor-wait"
                >
                  <Plus className="w-4 h-4" />
                  {adding
                    ? t("common.loading")
                    : t("tripWorkspace.locations.addToRoute")}
                </button>
              ) : null}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 md:gap-16 mt-8 md:mt-16">
              <div className="lg:col-span-2">
                <h3 className="text-xl md:text-2xl font-bold uppercase text-black mb-6">{t("event.about")}</h3>
                <p className="text-black/80 text-base md:text-lg leading-relaxed font-normal max-w-3xl">
                  {event.description}
                </p>
              </div>

              <div className="space-y-8 bg-white p-8 md:p-10 rounded-2xl border border-black/5">
                {formattedDate ? (
                  <div>
                    <h4 className="text-[10px] text-gray-500 uppercase tracking-widest font-bold mb-2 md:mb-3">
                      {t("event.date")}
                    </h4>
                    <p className="flex items-start gap-2 text-lg md:text-xl font-bold text-black leading-tight">
                      <CalendarDays className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
                      <span>{formattedDate}</span>
                    </p>
                  </div>
                ) : null}
                <div>
                  <h4 className="text-[10px] text-gray-500 uppercase tracking-widest font-bold mb-2 md:mb-3">{t("event.location")}</h4>
                  <p className="flex items-start gap-2 text-lg md:text-xl font-bold text-black leading-tight">
                    <MapPin className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
                    <span>{event.location || t("event.locationUnknown")}</span>
                  </p>
                  {mapLink ? (
                    <a href={mapLink} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-2 text-xs font-bold uppercase tracking-widest underline underline-offset-4">
                      {t("event.openMap")}<ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    </a>
                  ) : null}
                </div>
                {event.organizer ? (
                  <div>
                    <h4 className="text-[10px] text-gray-500 uppercase tracking-widest font-bold mb-2 md:mb-3">{t("event.organizer")}</h4>
                    <p className="flex items-start gap-2 text-base md:text-lg font-bold text-black leading-tight"><UserRound className="mt-0.5 h-5 w-5 shrink-0" aria-hidden /><span>{event.organizer}</span></p>
                  </div>
                ) : null}
                {event.phone ? (
                  <a href={`tel:${event.phone.replace(/[^+\d]/g, "")}`} className="flex items-center gap-2 text-sm font-semibold text-black"><Phone className="h-4 w-4" aria-hidden />{event.phone}</a>
                ) : null}
                {event.email ? (
                  <a href={`mailto:${event.email}`} className="flex items-center gap-2 text-sm font-semibold text-black break-all"><Mail className="h-4 w-4 shrink-0" aria-hidden />{event.email}</a>
                ) : null}
                {event.price ? (
                  <div>
                    <h4 className="text-[10px] text-gray-500 uppercase tracking-widest font-bold mb-2 md:mb-3">{t("event.price")}</h4>
                    <p className="text-lg md:text-xl text-black font-bold uppercase tracking-widest">{event.price}</p>
                  </div>
                ) : null}
                {officialLink ? (
                  <a
                    href={officialLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-full border border-black/15 px-5 py-3 text-xs font-bold uppercase tracking-widest text-black transition-colors hover:border-black"
                  >
                    {t("event.officialLink")}
                    <ExternalLink className="h-4 w-4" aria-hidden />
                  </a>
                ) : null}
              </div>
            </div>

          </div>
        </div>
      </main>

      <Footer />
      <Toaster containerStyle={TOASTER_STYLE} />
    </div>
  );
}

export default withMessages("events", EventDetail);
