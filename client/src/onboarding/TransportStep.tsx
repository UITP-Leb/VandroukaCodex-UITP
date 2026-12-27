"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Bus, Car, ExternalLink, Plane, Route, Split, Train } from "lucide-react";
import dynamic from "next/dynamic";
import { Button, Modal } from "@/components/ui";
import {
  catalogCleanName,
  catalogDisplayName,
  fetchCatalogLocationsByIds,
} from "@/lib/catalogLocations";
import { resolveTransportSegmentAction } from "@/lib/onboardingTransportLinks";
import { preferredTransportToLegMode } from "@/lib/routeLegRouting";
import {
  resolveTravelDateString,
  scheduleRouteSlots,
  tripDayDate,
  tripDurationDays,
} from "@/lib/tripTravelDates";
import { TransportDestinationsPanel } from "@/components/trip-workspace/TransportDestinationsPanel";
import type { CatalogLocation } from "@/types/tripLocationsCatalog";
import type {
  DepartureLocation,
  PreferredTransport,
  RouteStop,
  TransportMode,
  TransportSegment,
  TransportState,
  TravelDates,
} from "./onboardingTypes";
import styles from "./TransportStep.module.scss";

const YandexTransportMap = dynamic(
  () =>
    import("@/components/trip-workspace/YandexTransportMap").then(
      (m) => ({ default: m.YandexTransportMap }),
    ),
  { ssr: false },
);

interface TransportStepProps {
  transport: TransportState;
  departureLocation: DepartureLocation;
  routeStops: RouteStop[];
  travelDates: TravelDates;
  onTransportChange: (state: TransportState) => void;
}

const TRANSPORT_OPTIONS: {
  key: PreferredTransport;
  labelKey: string;
  icon: typeof Car;
}[] = [
  { key: "flight", labelKey: "onboarding.transportFlight", icon: Plane },
  { key: "mixed", labelKey: "onboarding.transportMixed", icon: Split },
  { key: "bus", labelKey: "onboarding.transportBus", icon: Bus },
  { key: "car", labelKey: "onboarding.transportCar", icon: Car },
  { key: "train", labelKey: "onboarding.transportTrain", icon: Train },
];

function formatDuration(minutes?: number) {
  if (!minutes) return "";
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (!hours) return `${mins}m`;
  if (!mins) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

interface SegmentSource {
  fromPlaceId: string;
  fromPointRaw: unknown;
  toPlaceId: string;
  toPointRaw: unknown;
}

function makeSegmentSources(
  departureLocation: DepartureLocation,
  routeStops: RouteStop[],
  catalogById: Map<string, CatalogLocation>,
  locale: string,
): SegmentSource[] {
  if (routeStops.length === 0) return [];

  const stops = [
    {
      placeId: "departure",
      label:
        departureLocation.city?.trim() ||
        departureLocation.label?.split(",")[0]?.trim() ||
        "Minsk",
      lng: departureLocation.lng,
      lat: departureLocation.lat,
    },
    ...routeStops.map((stop) => {
      const place = catalogById.get(stop.placeId) ?? null;
      return {
        placeId: stop.placeId,
        label: place ? catalogDisplayName(place, locale) : stop.title || catalogCleanName(stop.placeId),
        lat: place?.coordinates?.[0] ?? stop.coordinates?.[0],
        lng: place?.coordinates?.[1] ?? stop.coordinates?.[1],
      };
    }),
  ];

  const sources: SegmentSource[] = [];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const from = stops[i];
    const to = stops[i + 1];
    if (!from || !to) continue;
    const fromPlace = catalogById.get(from.placeId) ?? null;
    const toPlace = catalogById.get(to.placeId) ?? null;
    sources.push({
      fromPlaceId: from.placeId,
      fromPointRaw: fromPlace ?? {
        label: from.label,
        coordinates: from.lat != null && from.lng != null ? { lat: from.lat, lng: from.lng } : undefined,
      },
      toPlaceId: to.placeId,
      toPointRaw: toPlace ?? {
        label: to.label,
        coordinates: to.lat != null && to.lng != null ? { lat: to.lat, lng: to.lng } : undefined,
      },
    });
  }
  return sources;
}

function actionModeForSegment(preferred: PreferredTransport, idx: number): TransportMode {
  if (preferred === "flight") return idx === 0 ? "flight" : "train";
  return preferred;
}

// Map shows one overview route through all stops. Try the user's preferred mode
// (auto / masstransit) and silently fall back to "auto" if Yandex rejects
// routing between the given coordinates under the preferred mode. Yandex's
// masstransit routing is unreliable for arbitrary rural POIs (returns `{}` →
// empty reject); the car route is most universally available. The
// destinations panel still numbers every stop; transport-mode-specific deep
// links (Yandex.Rasp / bus schedules) are presented separately.
function yandexRoutingMode(preferred: PreferredTransport): "auto" | "masstransit" {
  if (preferred === "train" || preferred === "bus" || preferred === "flight" || preferred === "mixed") return "masstransit";
  return "auto";
}

const DEPARTURE_CITY_COORDINATES: Record<string, [number, number]> = {
  minsk: [53.9006, 27.559],
  brest: [52.0975, 23.7341],
  grodno: [53.6694, 23.8131],
  vitebsk: [55.1904, 30.2049],
  gomel: [52.4345, 30.9754],
  mogilev: [53.9007, 30.3314],
};

function departureCoordinates(location: DepartureLocation): [number, number] | null {
  if (Number.isFinite(location.lat) && Number.isFinite(location.lng)) {
    return [Number(location.lat), Number(location.lng)];
  }
  const city = (location.city || location.label.split(",")[0] || "").trim().toLowerCase();
  return DEPARTURE_CITY_COORDINATES[city] ?? null;
}

function buildSegment(
  preferredTransport: PreferredTransport,
  source: SegmentSource,
  travelDatesWithDay: TravelDates,
  locale: string,
  idx: number,
  t: TFunction,
): TransportSegment {
  const mode = actionModeForSegment(preferredTransport, idx);
  const action = resolveTransportSegmentAction(
    mode,
    source.fromPointRaw,
    source.toPointRaw,
    travelDatesWithDay,
    locale,
  );

  return {
    fromPlaceId: source.fromPlaceId,
    toPlaceId: source.toPlaceId,
    fromLabel: action.fromLabel,
    toLabel: action.toLabel,
    fromCity: action.fromCity,
    toCity: action.toCity,
    fromTitle: action.fromTitle,
    toTitle: action.toTitle,
    displayTitle: action.displayTitle,
    displaySubtitleKey: action.displaySubtitleKey,
    isSameCity: action.isSameCity,
    mode,
    durationMinutes: undefined,
    priceByn: undefined,
    provider: providerForMode(mode, idx, t),
    actionType: action.actionType,
    actionUrl: action.actionUrl ?? "",
    secondaryActionUrl: action.secondaryActionUrl ?? undefined,
    secondaryActionLabelKey: action.secondaryActionLabelKey,
    actionProvider: action.actionProvider,
    isValidLink: action.isValidLink,
    actionReasonKey: action.actionReasonKey,
    dateRequired: action.dateRequired,
    navWarningKey: action.navWarningKey,
    navPointType: action.navPointType,
    fromBusHubTitle: action.fromBusHubTitle,
    toBusHubTitle: action.toBusHubTitle,
    busHubMapping: action.busHubMapping,
    fromStationCode: action.fromStationCode,
    toStationCode: action.toStationCode,
  };
}

function providerForMode(mode: TransportMode, idx: number, t: TFunction): string {
  if (mode === "flight") return "Yandex Travel";
  if (mode === "train") return t("onboarding.providerBelarusianRailway");
  if (mode === "suburban") return t("onboarding.providerBelarusianRailway");
  if (mode === "bus") return t(idx === 0 ? "onboarding.providerIntercityBus" : "onboarding.providerMinibus");
  if (mode === "taxi") return "Kiwitaxi";
  if (mode === "car") return "Google Maps";
  return t("onboarding.providerMixedTransport");
}

export function TransportStep({
  transport,
  departureLocation,
  routeStops,
  travelDates,
  onTransportChange,
}: TransportStepProps) {
  const { t, i18n } = useTranslation();
  const transportOptions = TRANSPORT_OPTIONS;
  const [catalogById, setCatalogById] = useState<Map<string, CatalogLocation>>(
    () => new Map(),
  );
  const [pendingSegment, setPendingSegment] = useState<TransportSegment | null>(null);
  const orderedRouteStops = useMemo(
    () => [...routeStops].sort((a, b) => a.order - b.order),
    [routeStops],
  );

  useEffect(() => {
    const ids = orderedRouteStops.map((stop) => stop.placeId).filter(Boolean);
    if (ids.length === 0) return;

    let cancelled = false;
    void fetchCatalogLocationsByIds(ids).then((places) => {
      if (cancelled) return;
      setCatalogById((current) => {
        const next = new Map(current);
        for (const place of places) next.set(place.id, place);
        return next;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [orderedRouteStops]);

  const sources = useMemo(
    () => makeSegmentSources(departureLocation, orderedRouteStops, catalogById, i18n.language),
    [catalogById, departureLocation, orderedRouteStops, i18n.language],
  );

  // A leg is travelled on the day of the stop it leads to.
  const segmentDates = useMemo(() => {
    const startDate = resolveTravelDateString(travelDates.departureDate ?? travelDates.startDate);
    const endDate = resolveTravelDateString(travelDates.returnDate ?? travelDates.endDate);
    return scheduleRouteSlots(
      orderedRouteStops.map((stop) => ({
        coordinates: catalogById.get(stop.placeId)?.coordinates ?? stop.coordinates,
        durationMinutes: 120,
      })),
      tripDurationDays(startDate, endDate),
      preferredTransportToLegMode(transport.preferredTransport),
    ).map((slot) => tripDayDate(startDate, slot.day, endDate));
  }, [
    catalogById,
    orderedRouteStops,
    transport.preferredTransport,
    travelDates.departureDate,
    travelDates.endDate,
    travelDates.returnDate,
    travelDates.startDate,
  ]);

  const segments = useMemo<TransportSegment[]>(() => {
    if (sources.length === 0) return [];
    return sources.map((source, idx) => {
      const travelDatesWithDay: TravelDates = {
        ...travelDates,
        departureDate: segmentDates[idx] || travelDates.departureDate,
      };
      return buildSegment(transport.preferredTransport, source, travelDatesWithDay, i18n.language, idx, t);
    });
  }, [sources, segmentDates, transport.preferredTransport, travelDates, i18n.language, t]);

  // Push segments to parent (controlled component).
  const lastEmittedRef = useRef<string>("");
  useEffect(() => {
    const signature = JSON.stringify(segments);
    if (signature === lastEmittedRef.current) return;
    lastEmittedRef.current = signature;
    onTransportChange({ preferredTransport: transport.preferredTransport, segments });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segments]);

  const mapStops = useMemo(() => {
    const stops: { coordinates: [number, number]; name: string }[] = [];
    const departureCoords = departureCoordinates(departureLocation);
    if (departureCoords) {
      stops.push({
        coordinates: departureCoords,
        name:
          departureLocation.city?.trim() ||
          departureLocation.label?.split(",")[0]?.trim() ||
          t("onboarding.departurePoint"),
      });
    }
    for (const stop of orderedRouteStops) {
      const place = catalogById.get(stop.placeId) ?? null;
      const lat = place?.coordinates?.[0] ?? stop.coordinates?.[0];
      const lng = place?.coordinates?.[1] ?? stop.coordinates?.[1];
      if (lat == null || lng == null) continue;
      stops.push({
        coordinates: [lat, lng],
        name: place ? catalogDisplayName(place, i18n.language) : stop.title || catalogCleanName(stop.placeId),
      });
    }
    return stops;
  }, [catalogById, departureLocation, orderedRouteStops, i18n.language, t]);

  const selectTransport = (preferredTransport: PreferredTransport) => {
    onTransportChange({ preferredTransport, segments: [] });
  };

  const totals = useMemo(() => {
    return segments.reduce(
      (acc, segment) => ({
        duration: acc.duration + (segment.durationMinutes ?? 0),
        price: acc.price + (segment.priceByn ?? 0),
        hasDuration: acc.hasDuration || segment.durationMinutes != null,
        hasPrice: acc.hasPrice || segment.priceByn != null,
      }),
      { duration: 0, price: 0, hasDuration: false, hasPrice: false },
    );
  }, [segments]);

  const openPendingSegment = () => {
    if (!pendingSegment?.actionUrl) return;
    window.open(pendingSegment.actionUrl, "_blank", "noopener,noreferrer");
    setPendingSegment(null);
  };

  const openSecondaryAction = () => {
    if (!pendingSegment?.secondaryActionUrl) return;
    window.open(pendingSegment.secondaryActionUrl, "_blank", "noopener,noreferrer");
    setPendingSegment(null);
  };

  const dateRangeLabel = useMemo(() => {
    const startDate = travelDates.departureDate ?? travelDates.startDate;
    const endDate = travelDates.returnDate ?? travelDates.endDate;
    if (!startDate || !endDate) return "";
    return `${t("onboarding.departureDate")}: ${startDate} · ${t("onboarding.endDate")}: ${endDate}`;
  }, [t, travelDates.departureDate, travelDates.endDate, travelDates.returnDate, travelDates.startDate]);

  if (transportOptions.length === TRANSPORT_OPTIONS.length) {
    return (
      <div className={styles.root}>
        <div className={styles.transportGrid}>
          {transportOptions.map((option) => {
            const Icon = option.icon;
            const active = transport.preferredTransport === option.key;
            return (
              <button
                key={option.key}
                type="button"
                className={`${styles.transportCard} ${active ? styles.transportCardActive : ""}`}
                onClick={() => selectTransport(option.key)}
                aria-pressed={active}
              >
                <Icon size={28} aria-hidden />
                <span>{t(option.labelKey)}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <h1 className={styles.title}>{t("onboarding.transportTitle")}</h1>
        {dateRangeLabel && <p className={styles.dateRange}>{dateRangeLabel}</p>}
      </div>

      <div className={styles.transportGrid}>
        {transportOptions.map((option) => {
          const Icon = option.icon;
          const active = transport.preferredTransport === option.key;
          return (
            <button
              key={option.key}
              type="button"
              className={`${styles.transportCard} ${active ? styles.transportCardActive : ""}`}
              onClick={() => selectTransport(option.key)}
              aria-pressed={active}
            >
              <Icon size={28} aria-hidden />
              <span>{t(option.labelKey)}</span>
            </button>
          );
        })}
      </div>

      {segments.length > 0 ? (
        <section className={styles.transportMain}>
          <div className={styles.mapSide}>
            <YandexTransportMap
              stops={mapStops}
              routingMode={yandexRoutingMode(transport.preferredTransport)}
            />
          </div>
          <div className={styles.destinationsSide}>
            <TransportDestinationsPanel
              departureLocation={departureLocation}
              routeStops={orderedRouteStops}
              catalogById={catalogById}
              locale={i18n.language}
              segments={segments}
              onSegmentClick={setPendingSegment}
            />
          </div>
        </section>
      ) : (
        <section className={styles.emptySegments}>
          <Route size={26} aria-hidden />
          <strong>{t("onboarding.transportNotAvailable")}</strong>
          <span>{t("onboarding.transportNeedsRoute")}</span>
        </section>
      )}

      <section className={styles.totalsCard}>
        <div>
          <span className={styles.totalsLabel}>
            {t("onboarding.transportEstimatedTotals")}
          </span>
          <div className={styles.totalsValues}>
            <strong>{totals.hasDuration ? formatDuration(totals.duration) : "-"}</strong>
            <strong>
              {totals.hasPrice ? `~${totals.price} ${t("onboarding.transportByn")}` : "-"}
            </strong>
          </div>
        </div>
        <Route size={28} aria-hidden />
      </section>

      <Modal
        open={pendingSegment !== null}
        onClose={() => setPendingSegment(null)}
        title={pendingSegment ? (pendingSegment.displayTitle || `${pendingSegment.fromLabel} → ${pendingSegment.toLabel}`) : undefined}
        subtitle={pendingSegment ? subtitleForSegment(pendingSegment, t) : undefined}
        size="sm"
        footer={
          pendingSegment ? (
            <div className={styles.modalFooter}>
              <Button size="sm" variant="ghost" onClick={() => setPendingSegment(null)}>
                {t("common.cancel")}
              </Button>
              {pendingSegment.actionUrl ? (
                <Button size="sm" variant="primary" leftIcon={<ExternalLink size={14} />} onClick={openPendingSegment}>
                  {transportActionLabel(pendingSegment.actionType, pendingSegment.mode, t)}
                </Button>
              ) : pendingSegment.actionType === "station-selection-needed" ? (
                // Manual station picker not fully built — primary modal action
                // is a non-link "Choose station manually" placeholder so the
                // user-visible card text matches the spec while the UI is
                // structured for the future station-search flow.
                <Button size="sm" variant="primary" onClick={() => setPendingSegment(null)}>
                  {t("onboarding.transportActionManualStation")}
                </Button>
              ) : null}
              {pendingSegment.secondaryActionUrl && !pendingSegment.actionUrl ? (
                <Button size="sm" variant="secondary" leftIcon={<ExternalLink size={14} />} onClick={openSecondaryAction}>
                  {t(
                    pendingSegment.secondaryActionLabelKey ?? "onboarding.transportActionOpenMapRoute",
                  )}
                </Button>
              ) : null}
              <Button size="sm" variant="outline" onClick={() => setPendingSegment(null)}>
                {t("common.close")}
              </Button>
            </div>
          ) : undefined
        }
      >
        {pendingSegment && (
          <div className={styles.confirmBody}>
            {pendingSegment.actionType === "local-route" || pendingSegment.actionType === "map" ? (
              <p>
                {t(
                  "onboarding.transportSameCityHint",
                )}
              </p>
            ) : pendingSegment.actionType === "station-selection-needed" ? (
              <>
                <p>
                  {pendingSegment.mode === "train"
                    ? t("onboarding.transportNoTrainScheduleFound")
                    : t("onboarding.transportNoBusScheduleFound")}
                </p>
                {pendingSegment.actionReasonKey && (
                  <p className={styles.segmentReason}>
                    {t(pendingSegment.actionReasonKey)}
                  </p>
                )}
                {pendingSegment.secondaryActionUrl && (
                  <p className={styles.segmentSecondaryAction}>
                    <button
                      type="button"
                      className={styles.segmentSecondaryLink}
                      onClick={openSecondaryAction}
                    >
                      <ExternalLink size={12} aria-hidden />
                      {t(
                        pendingSegment.secondaryActionLabelKey ?? "onboarding.transportActionOpenMapRoute",
                      )}
                    </button>
                    <small>
                      {t("onboarding.transportMapFallbackHint")}
                    </small>
                  </p>
                )}
              </>
            ) : pendingSegment.scheduleUnavailable || pendingSegment.actionType === "schedule-unavailable" || pendingSegment.actionType === "schedule-help" ? (
              <>
                <p>
                  {t(
                    "onboarding.transportScheduleUnavailable",
                  )}
                </p>
                {pendingSegment.actionReasonKey && (
                  <p className={styles.segmentReason}>
                    {t(pendingSegment.actionReasonKey)}
                  </p>
                )}
                {pendingSegment.secondaryActionUrl && (
                  <p className={styles.segmentSecondaryAction}>
                    <button
                      type="button"
                      className={styles.segmentSecondaryLink}
                      onClick={openSecondaryAction}
                    >
                      <ExternalLink size={12} aria-hidden />
                      {t("onboarding.transportActionOpenMapRoute")}
                    </button>
                    <small>
                      {t("onboarding.transportMapFallbackHint")}
                    </small>
                  </p>
                )}
              </>
            ) : pendingSegment.dateRequired ? (
              <p>
                {t(
                  "onboarding.transportReasonSelectDate",
                )}
              </p>
            ) : pendingSegment.actionType === "help" ? (
              <>
                <p>
                  {t(
                    "onboarding.transportActionHelp",
                  )}
                </p>
                {pendingSegment.actionReasonKey && (
                  <p className={styles.segmentReason}>
                    {t(pendingSegment.actionReasonKey)}
                  </p>
                )}
                {pendingSegment.secondaryActionUrl && (
                  <p className={styles.segmentSecondaryAction}>
                    <button
                      type="button"
                      className={styles.segmentSecondaryLink}
                      onClick={openSecondaryAction}
                    >
                      <ExternalLink size={12} aria-hidden />
                      {t("onboarding.transportActionOpenMapRoute")}
                    </button>
                  </p>
                )}
              </>              ) : pendingSegment.actionType === "kiwitaxi" ? (
              <p>
                {t(
                  "onboarding.transportKiwitaxiHint",
                )}
              </p>
            ) : (
              <p>
                {t(
                  "onboarding.transportExternalConfirm",
                )}
              </p>
            )}

            {pendingSegment.actionReasonKey &&
              !["schedule-help", "help", "unavailable"].includes(pendingSegment.actionType) &&
              (pendingSegment.actionType === "kiwitaxi" ||
                pendingSegment.actionType === "map") && (
              <p className={styles.segmentReason}>
                {t(pendingSegment.actionReasonKey)}
              </p>
            )}

            {pendingSegment.scheduleOptions && pendingSegment.scheduleOptions.length > 0 && (
              <ul className={styles.scheduleList}>
                {pendingSegment.scheduleOptions.slice(0, 3).map((option) => (
                  <li key={option.id}>
                    <strong>{option.title}</strong>
                    <span>
                      {option.departureTime?.slice(11, 16) ?? "--:--"} →{" "}
                      {option.arrivalTime?.slice(11, 16) ?? "--:--"}
                    </span>
                    {option.price && (
                      <span>{option.price.amount} {option.price.currency}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {pendingSegment.actionUrl && (
              <span>{pendingSegment.actionUrl.replace(/^https:\/\//, "")}</span>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

// ── Action label / subtitle helpers ────────────────────────────────────────────

function transportActionLabel(
  actionType: TransportSegment["actionType"],
  mode: TransportSegment["mode"],
  t: TFunction,
): string {
  if (actionType === "book") return t("onboarding.transportActionBook");
  if (actionType === "kiwitaxi") return t("onboarding.transportActionOpenKiwitaxi");
  if (actionType === "map" || actionType === "local-route") {
    return mode === "car"
      ? t("onboarding.transportActionOpenCarRoute")
      : t("onboarding.transportActionLocalRoute");
  }
  if (["schedule", "train-schedule", "bus-schedule"].includes(actionType)) return t("onboarding.transportActionSchedule");
  if (actionType === "schedule-unavailable") return t("onboarding.transportScheduleUnavailable");
  if (actionType === "schedule-help") return t("onboarding.transportNoScheduleFound");
  if (actionType === "station-selection-needed") return t("onboarding.transportActionManualStation");
  if (actionType === "open-app") {
    return mode === "car"
      ? t("onboarding.transportActionOpenCarRoute")
      : t("onboarding.transportActionLocalRoute");
  }
  if (actionType === "help") return t("onboarding.transportActionHelp");
  if (actionType === "unavailable") return t("onboarding.transportReasonSelectDate");
  return t("onboarding.transportActionUnavailable");
}

/**
 * Render the short subtitle line for a segment, using its `displaySubtitleKey`
 * and feeding it the resolver city / fromCity / toCity as i18n interpolation
 * params. This is the only place titles become a single short line — never a
 * card main title.
 */
function subtitleForSegment(
  segment: TransportSegment,
  t: TFunction,
): string {
  const key = segment.displaySubtitleKey;
  if (!key) {
    // Fallback for older segments without the resolver-set key.
    return bookingStatusLabel(segment.actionType, t);
  }
  const city = segment.fromCity || segment.toCity || "";
  if (key === "onboarding.transportLocalRouteCity" && city) {
    return t("onboarding.transportLocalRouteCity", { city });
  }
  if (key === "onboarding.transportRouteByCarCities" && segment.fromCity && segment.toCity) {
    return t("onboarding.transportRouteByCarCities", {
      fromCity: segment.fromCity,
      toCity: segment.toCity,
    });
  }
  if (key === "onboarding.transportFlightSchedule" && segment.fromCity && segment.toCity) {
    return t("onboarding.transportFlightSchedule", {
      fromCity: segment.fromCity,
      toCity: segment.toCity,
    });
  }
  if (key === "onboarding.transportTrainScheduleCities" && segment.fromCity && segment.toCity) {
    return t("onboarding.transportTrainScheduleCities", {
      fromCity: segment.fromCity,
      toCity: segment.toCity,
    });
  }
  if (key === "onboarding.transportBusScheduleCities" && segment.fromCity && segment.toCity) {
    return t("onboarding.transportBusScheduleCities", {
      fromCity: segment.fromCity,
      toCity: segment.toCity,
    });
  }
  // Bus mode with one or both endpoints resolved to a nearest practical bus
  // hub (the card title still shows the real POI names; subtitle indicates
  // the action refers to the nearest hub corridor).
  if (key === "onboarding.transportBusScheduleNearestHub" && segment.fromBusHubTitle && segment.toBusHubTitle) {
    return t(
      "onboarding.transportBusScheduleNearestHub", {
        fromHub: segment.fromBusHubTitle,
        toHub: segment.toBusHubTitle,
      },
    );
  }
  // Train mode with natural-POI endpoint — no station resolved yet. The card
  // shows "Schedule unavailable" since the user must pick stations manually.
  if (key === "onboarding.transportTrainScheduleNearestStation") {
    return t(
      "onboarding.transportTrainScheduleNearestStation",
    );
  }
  return t(key);
}

function bookingStatusLabel(actionType: TransportSegment["actionType"], t: TFunction) {
  if (actionType === "book") return t("onboarding.transportBookingAvailable");
  if (actionType === "kiwitaxi") return t("onboarding.transportTransferProvider");
  if (actionType === "map") return t("onboarding.transportSameCityRoute");
  if (["schedule", "train-schedule", "bus-schedule"].includes(actionType)) return t("onboarding.transportScheduleAvailable");
  if (actionType === "schedule-unavailable") return t("onboarding.transportScheduleUnavailable");
  if (actionType === "schedule-help") return t("onboarding.transportScheduleUnavailable");
  if (actionType === "station-selection-needed") return t("onboarding.transportScheduleUnavailable");
  if (actionType === "local-route") return t("onboarding.transportLocalRoute");
  if (actionType === "open-app") return t("onboarding.transportOpenExternal");
  if (actionType === "help") return t("onboarding.transportHelpAvailable");
  return t("onboarding.transportNotAvailable");
}
