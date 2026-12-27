"use client";

import {
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import dynamic from "next/dynamic";
import { useTranslation } from "react-i18next";
import { showToast } from "@/lib/toast";
import {
  GripVertical,
  Navigation,
  X,
  Sparkles,
  Clock,
  Banknote,
} from "lucide-react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  catalogCleanName,
  catalogCategoryLabel,
  catalogDescription,
  catalogDisplayName,
  fetchCatalogLocationsByIds,
  fetchCatalogSuggestionsForPreferences,
} from "@/lib/catalogLocations";
import { catalogLocalizedMeta } from "@/lib/catalogLocalization";
import { resolveCatalogImageSrc } from "@/lib/catalogPhoto";
import { getAccessToken } from "@/lib/apiClient";
import { dragAccessibility } from "@/lib/dragAccessibility";
import {
  buildOriginStop,
  ORIGIN_STOP_ID,
  resolveDepartureCoordinates,
} from "@/lib/routeLegRouting";
import {
  buildRoutePlanFromPlaces,
  type RouteEnhancementOptions,
  type RoutePlaceInput,
} from "@/lib/tripLocationRouteSync";
import { departureLabel } from "@/lib/departureLabel";
import { haversineKm, orderPlacesFromDeparture } from "@/lib/routeGeo";
import { resolveTravelDateString, tripDurationDays } from "@/lib/tripTravelDates";
import type { RouteLeg, RouteStop as TripMapStop } from "@/types/tripRoute";
import type { CatalogLocation } from "@/types/tripLocationsCatalog";
import { RoutePlaceModal } from "./RoutePlaceModal";
import type {
  BudgetCurrency,
  BudgetAllocation,
  BudgetMode,
  DepartureLocation,
  TravelDates,
  TripGoal,
  RouteStop,
  RoutePlanningState,
} from "./onboardingTypes";
import styles from "./RoutePlanningStep.module.scss";

const TripRouteMap = dynamic(
  () =>
    import("@/components/trip-workspace/TripRouteMap").then((m) => ({
      default: m.TripRouteMap,
    })),
  { ssr: false },
);

/** Places of the first route that may come from the free-text wish; the rest are the nearest ones. */
const MAX_WISHED_STOPS = 3;
const NO_STOPS: RouteStop[] = [];

function catalogServiceKind(place: CatalogLocation): "accommodation" | "restaurant" | null {
  const value = `${place.category} ${place.sourceCategory ?? ""}`.toLowerCase();
  if (/(hotel|hostel|accommodation|lodging|stay|overnight)/.test(value)) return "accommodation";
  if (/(food|restaurant|cafe|meal|lunch|dinner)/.test(value)) return "restaurant";
  return null;
}

function uniquePlaceIds(ids: string[]) {
  const seen = new Set<string>();
  return ids.filter((id) => {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) return false;
    seen.add(trimmed);
    return true;
  });
}

/** The answers a route is built from: another value means that the built route is outdated. */
function routeBasisOf(goals: TripGoal[], wish: string, start: [number, number] | null, label: string): string {
  // About ten kilometres: the same town found once more is not another start.
  const place = start ? start.map((value) => value.toFixed(1)).join(",") : label.slice(0, 200);
  return [[...goals].sort().join(","), wish.trim(), place].join("|");
}

/** From here the step builds the route again. */
const withoutRoute = (planning: RoutePlanningState): RoutePlanningState => ({
  ...planning,
  routeInitialized: false,
  selectedRouteStops: [],
  recommendedPlaceIds: [],
  routeBasis: "",
});

interface RoutePlanningStepProps {
  departureLocation: DepartureLocation;
  selectedTripGoal: TripGoal;
  selectedTripGoals: TripGoal[];
  customTripGoal: string;
  paidAlesyaEnabled: boolean;
  subscriptionResolved: boolean;
  /** Places the plan allows; null without a limit or while the plan is unknown. */
  maxRoutePoints: number | null;
  travelDates: TravelDates;
  budgetMode: BudgetMode;
  budgetAmount: number;
  budgetCurrency: BudgetCurrency;
  budgetAllocation: BudgetAllocation;
  routePlanning: RoutePlanningState;
  onRoutePlanningChange: (change: (current: RoutePlanningState) => RoutePlanningState) => void;
}

function SortableStop({
  stop,
  place,
  locale,
  onRemove,
  onOpenDetails,
}: {
  stop: RouteStop;
  place: CatalogLocation | null;
  locale: string;
  onRemove: () => void;
  onOpenDetails: () => void;
}) {
  const { t } = useTranslation();
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: stop.placeId });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const name = place ? catalogDisplayName(place, locale) : catalogCleanName(stop.placeId);

  const durationLabel = place ? catalogLocalizedMeta(place, "duration", locale) : "";
  const subtitle = durationLabel || "";

  return (
    <div ref={setNodeRef} style={style} className={styles.stopCard}>
      <div
        className={styles.stopBody}
        role="button"
        tabIndex={0}
        onClick={onOpenDetails}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpenDetails();
          }
        }}
        aria-label={`${t("onboarding.editStop")}: ${name}`}
      >
        <div className={styles.stopLeft}>
          <span className={styles.stopIndex}>{stop.order + 1}</span>
        </div>
        <div className={styles.stopInfo}>
          <span className={styles.stopName}>{name}</span>
          {subtitle && (
            <span className={styles.stopSubtitle}>{subtitle}</span>
          )}
        </div>
        <div className={styles.stopActions}>
          <button
            ref={setActivatorNodeRef}
            type="button"
            className={styles.stopIconBtn}
            {...attributes}
            {...listeners}
            onClick={(e) => e.stopPropagation()}
            aria-label={t("onboarding.reorderStop")}
            title={t("onboarding.reorderStop")}
          >
            <GripVertical size={14} />
          </button>
          <button
            type="button"
            className={styles.stopIconBtn}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            aria-label={t("onboarding.removeFromRoute")}
            title={t("onboarding.removeFromRoute")}
          >
            <X size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}

function DiscoverCard({
  place,
  locale,
  isInRoute,
  onAddToRoute,
  onOpenDetails,
  onImageError,
}: {
  place: CatalogLocation;
  locale: string;
  isInRoute: boolean;
  onAddToRoute: () => void;
  onOpenDetails: () => void;
  onImageError: () => void;
}) {
  const { t } = useTranslation();
  const name = catalogDisplayName(place, locale);
  const catLabel = catalogCategoryLabel(place, t);
  const imageSrc = resolveCatalogImageSrc(place);

  const reasonText = useMemo(() => {
    const desc = catalogDescription(place, locale);
    if (!desc) return "";
    const sentences = desc.split(/[.。]/);
    const firstSentence = sentences[0]?.trim() || "";
    const maxLen = 100;
    if (firstSentence.length <= maxLen) return firstSentence;
    const lastSpace = firstSentence.lastIndexOf(" ", maxLen);
    return firstSentence.slice(0, lastSpace > 0 ? lastSpace : maxLen) + "...";
  }, [locale, place]);

  if (!imageSrc) return null;

  const estimatedTime = catalogLocalizedMeta(place, "duration", locale);
  const fee =
    place.entryFee != null
      ? `${place.entryFee} BYN`
      : place.price != null
        ? `${place.price} BYN`
        : null;

  return (
    <div
      className={styles.discoverCard}
      role="button"
      tabIndex={0}
      onClick={onOpenDetails}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenDetails();
        }
      }}
      aria-label={`${t("onboarding.openDetails")}: ${name}`}
    >
      <div
        className={styles.discoverImgWrap}
        aria-hidden="true"
      >
        {imageSrc ? (
          <img
            src={imageSrc}
            alt={name}
            className={styles.discoverImage}
            loading="lazy"
            onError={onImageError}
          />
        ) : (
          <div className={styles.discoverImageFallback} />
        )}
        <span className={styles.discoverCategory}>
          {catLabel}
        </span>
      </div>
      <div className={styles.discoverBody}>
        <span className={styles.discoverTitle}>{name}</span>
        {reasonText && (
          <p className={styles.discoverReason}>{reasonText}</p>
        )}
        <div className={styles.discoverMeta}>
          {estimatedTime && (
            <span className={styles.discoverMetaItem}>
              <Clock size={11} /> {estimatedTime}
            </span>
          )}
          {fee && (
            <span className={styles.discoverMetaItem}>
              <Banknote size={11} /> {fee}
            </span>
          )}
        </div>
        <button
          type="button"
          className={styles.discoverAddBtn}
          disabled={isInRoute}
          onClick={(e) => {
            e.stopPropagation();
            if (!isInRoute) onAddToRoute();
          }}
        >
          {isInRoute
            ? t("onboarding.alreadyInRoute")
            : t("onboarding.addToRoute")}
        </button>
      </div>
    </div>
  );
}

export function RoutePlanningStep({
  departureLocation,
  selectedTripGoal,
  selectedTripGoals,
  customTripGoal,
  paidAlesyaEnabled,
  subscriptionResolved,
  maxRoutePoints,
  travelDates,
  budgetMode,
  budgetAmount,
  budgetCurrency,
  budgetAllocation,
  routePlanning,
  onRoutePlanningChange,
}: RoutePlanningStepProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;

  const [activeMapStopId, setActiveMapStopId] = useState<string | null>(null);
  const [loadingStep, setLoadingStep] = useState(0);
  const [catalogById, setCatalogById] = useState<Map<string, CatalogLocation>>(
    () => new Map(),
  );

  const [brokenImageIds, setBrokenImageIds] = useState<string[]>([]);

  const departureCoordinates = useMemo(() => resolveDepartureCoordinates(departureLocation), [departureLocation]);
  const departureName = departureLabel(departureLocation, t);
  const goals = useMemo(
    () => (selectedTripGoals.length > 0 ? selectedTripGoals : [selectedTripGoal]),
    [selectedTripGoal, selectedTripGoals],
  );
  const routeBasis = routeBasisOf(goals, customTripGoal, departureCoordinates, departureLocation.label);

  const savedStops = routePlanning.selectedRouteStops;
  const isRouteBuilt = savedStops.length > 0 || Boolean(routePlanning.routeInitialized);
  const isRouteOutdated = isRouteBuilt && Boolean(routePlanning.routeBasis) && routePlanning.routeBasis !== routeBasis;
  // Nobody touched the route of the earlier answers: another one is built. It is replaced only
  // when the new one is ready, so a silent catalog does not leave the trip without a route.
  const isRouteReplaced = isRouteOutdated && !routePlanning.routeEdited;
  const [initialRouteLoading, setInitialRouteLoading] = useState(!isRouteBuilt || isRouteReplaced);
  const showRouteLoading = initialRouteLoading && (!isRouteBuilt || isRouteReplaced);
  const routeStops = showRouteLoading ? NO_STOPS : savedStops;
  const routePlaceIds = useMemo(
    () => routeStops.map((s) => s.placeId),
    [routeStops],
  );
  const loadingSteps = useMemo(
    () => [
      t("onboarding.routeLoading.building"),
      t("onboarding.routeLoading.selectingPlaces"),
      t("onboarding.routeLoading.checkingBudget"),
      t("onboarding.routeLoading.preparingMap"),
    ],
    [t],
  );

  const mergeCatalogPlaces = useCallback((places: CatalogLocation[]) => {
    if (places.length === 0) return;
    setCatalogById((current) => {
      const next = new Map(current);
      for (const place of places) {
        next.set(place.id, place);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const missing = routePlaceIds.filter((id) => !catalogById.has(id));
    const recommendedMissing = routePlanning.recommendedPlaceIds.filter(
      (id) => !catalogById.has(id),
    );
    const ids = uniquePlaceIds([...missing, ...recommendedMissing]);
    if (ids.length === 0) return;

    let cancelled = false;
    void fetchCatalogLocationsByIds(ids).then((places) => {
      if (!cancelled) mergeCatalogPlaces(places);
    });

    return () => {
      cancelled = true;
    };
  }, [catalogById, mergeCatalogPlaces, routePlaceIds, routePlanning.recommendedPlaceIds]);

  const recommendedPlaces = useMemo(() => {
    const places = routePlanning.recommendedPlaceIds
      .map((id) => catalogById.get(id))
      .filter((place): place is CatalogLocation => place != null)
      .filter((place) => catalogServiceKind(place) == null)
      // A place without a photo has no card.
      .filter((place) => Boolean(resolveCatalogImageSrc(place)) && !brokenImageIds.includes(place.id));
    if (departureCoordinates) {
      const km = (place: CatalogLocation) => haversineKm(...departureCoordinates, ...place.coordinates);
      places.sort((a, b) => km(a) - km(b));
    }
    return places.slice(0, 4);
  }, [brokenImageIds, catalogById, departureCoordinates, routePlanning.recommendedPlaceIds]);

  const routePlaces = useMemo(() => {
    return routePlaceIds
      .map((id) => catalogById.get(id))
      .filter((place): place is CatalogLocation => place != null)
      .filter((place) => catalogServiceKind(place) == null);
  }, [catalogById, routePlaceIds]);

  // Persist route-point essentials in onboarding state. Transport step must
  // not lose all coordinates when catalog refetch fails or backend is offline.
  useEffect(() => {
    let changed =
      (routePlanning.selectedServiceStops?.length ?? 0) > 0 ||
      (routePlanning.servicePlaceIds?.length ?? 0) > 0;
    const hydrated = savedStops.flatMap((stop) => {
      const place = catalogById.get(stop.placeId);
      if (!place) return [stop];
      if (catalogServiceKind(place) != null) {
        changed = true;
        return [];
      }
      const title = catalogDisplayName(place, locale);
      const coordinates = place.coordinates;
      const sameCoordinates = stop.coordinates?.[0] === coordinates[0]
        && stop.coordinates?.[1] === coordinates[1];
      if (
        stop.title === title
        && sameCoordinates
        && stop.city === place.city
        && stop.duration === place.duration
      ) return [stop];
      changed = true;
      return [{
        ...stop,
        title,
        coordinates,
        city: place.city,
        duration: place.duration,
      }];
    }).map((stop, order) => ({ ...stop, order }));
    if (!changed) return;
    onRoutePlanningChange((current) => current.selectedRouteStops !== savedStops ? current : {
      ...current,
      selectedRouteStops: hydrated,
      servicePlaceIds: [],
      selectedServiceStops: [],
    });
  }, [catalogById, locale, onRoutePlanningChange, routePlanning, savedStops]);

  const startDate = resolveTravelDateString(travelDates.departureDate ?? travelDates.startDate);
  const endDate = resolveTravelDateString(travelDates.returnDate ?? travelDates.endDate);
  const tripDays = tripDurationDays(startDate, endDate);
  const routeEnhancementOptions = useMemo<RouteEnhancementOptions>(
    () => ({
      tripDays,
      travelerCount: 1,
              startDate: startDate || undefined,
      endDate: endDate || undefined,
    }),
    [budgetAllocation, budgetAmount, budgetCurrency, budgetMode, endDate, startDate, tripDays],
  );

  const originStop = useMemo(() => {
    if (!departureLocation.label?.trim()) return null;
    return buildOriginStop(
      departureLocation,
      t("tripWorkspace.route.myLocation"),
      departureName,
    );
  }, [departureLocation, departureName, t]);

  const tripMapPlan = useMemo(() => {
    const places: RoutePlaceInput[] = routePlaces.map((place) => ({
      id: place.id,
      name: catalogDisplayName(place, locale),
      description: catalogDescription(place, locale),
      coordinates: place.coordinates,
      image: resolveCatalogImageSrc(place),
      city: place.city,
      region: place.region,
      type: "attraction",
    }));
    return buildRoutePlanFromPlaces(places, tripDays, {
      ...routeEnhancementOptions,
      includeServicePlaceholders: false,
    });
  }, [locale, routeEnhancementOptions, routePlaces, tripDays]);

  const tripMapStops = useMemo((): TripMapStop[] => tripMapPlan.stops, [tripMapPlan.stops]);

  const mapStops = useMemo(() => {
    if (tripMapStops.length === 0) {
      return originStop ? [originStop] : [];
    }
    return originStop ? [originStop, ...tripMapStops] : tripMapStops;
  }, [originStop, tripMapStops]);

  const mapLegs = useMemo((): RouteLeg[] => {
    if (!originStop || !tripMapStops[0]) return tripMapPlan.legs;
    return [
      {
        id: `leg-${originStop.id}-${tripMapStops[0].id}`,
        fromStopId: originStop.id,
        toStopId: tripMapStops[0].id,
        mode: "drive",
        duration: "-",
        distance: "-",
      },
      ...tripMapPlan.legs,
    ];
  }, [originStop, tripMapPlan.legs, tripMapStops]);

  useEffect(() => {
    if (!showRouteLoading) return;
    setLoadingStep(0);
    const timer = window.setInterval(() => {
      setLoadingStep((current) => (current + 1) % loadingSteps.length);
    }, 1300);
    return () => window.clearInterval(timer);
  }, [loadingSteps.length, showRouteLoading]);

  useEffect(() => {
    if (isRouteBuilt && !isRouteOutdated) {
      setInitialRouteLoading(false);
      return;
    }

    let cancelled = false;

    function applyGeneratedRoute(
      nextRoutePlaceIds: string[],
      recommendedPlaceIds: string[],
      servicePlaceIds: string[],
    ) {
      const serviceIds = new Set(servicePlaceIds);
      const visitPlaceIds = nextRoutePlaceIds.filter((id) => !serviceIds.has(id));
      if (cancelled || visitPlaceIds.length === 0) return;
      onRoutePlanningChange((current) => ({
        ...current,
        routeInitialized: true,
        routeBasis,
        routeEdited: false,
        selectedRouteStops: visitPlaceIds.map((placeId, order) => ({
          placeId,
          order,
        })),
        servicePlaceIds: [],
        selectedServiceStops: [],
        recommendedPlaceIds: uniquePlaceIds(recommendedPlaceIds).filter((id) => !serviceIds.has(id)),
      }));
    }

    /** Only a place with a photo has a card among the recommendations. */
    const pickRecommended = (places: CatalogLocation[]) =>
      places.filter((place) => Boolean(resolveCatalogImageSrc(place))).slice(0, 4).map((place) => place.id);

    async function loadInitialRouteFromCatalog() {
      if (!subscriptionResolved) {
        setInitialRouteLoading(true);
        return;
      }

      setInitialRouteLoading(true);
      setLoadingStep(0);
      try {
        // Every plan uses all selected categories + free-text wishes to build a
        // verified catalog pool. Paid plans additionally let Alesya rank that
        // pool semantically, so custom wishes influence the first route.
        const { places, wishedIds } = await fetchCatalogSuggestionsForPreferences(
          goals,
          customTripGoal,
          paidAlesyaEnabled ? 48 : 24,
          departureCoordinates ? { lat: departureCoordinates[0], lng: departureCoordinates[1] } : undefined,
        );
        if (cancelled || places.length === 0) return;
        // Food and lodging are not stops of the route.
        const suggestions = places.filter((place) => catalogServiceKind(place) == null);
        if (suggestions.length === 0) {
          if (isRouteReplaced) onRoutePlanningChange(withoutRoute);
          return;
        }
        mergeCatalogPlaces(suggestions);

        if (isRouteBuilt && !isRouteReplaced) {
          // The person's own route stays; only the places offered beside it follow the new answers.
          onRoutePlanningChange((current) => {
            const inRoute = new Set(current.selectedRouteStops.map((stop) => stop.placeId));
            const recommendedPlaceIds = pickRecommended(suggestions.filter((place) => !inRoute.has(place.id)));
            return { ...current, routeBasis, recommendedPlaceIds };
          });
          return;
        }

        if (paidAlesyaEnabled) {
          const token = getAccessToken();
          if (token) {
            try {
              const aiResponse = await fetch("/api/ai/onboarding-route", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                  selectedTripGoals: goals,
                  customTripGoal: customTripGoal.trim(),
                  departure: {
                    label: departureLocation.label,
                    city: departureLocation.city,
                    lat: departureLocation.lat,
                    lng: departureLocation.lng,
                  },
                  dates: {
                    startDate: travelDates.departureDate ?? travelDates.startDate,
                    endDate: travelDates.returnDate ?? travelDates.endDate,
                    flexible: travelDates.flexibleDates,
                  },
                  budget: {
                    mode: budgetMode,
                    amount: budgetAmount,
                    currency: budgetCurrency,
                    allocation: budgetAllocation,
                  },
                  locale,
                  candidates: suggestions.map((place) => ({
                    id: place.id,
                    name: catalogDisplayName(place, locale),
                    description: place.description,
                    category: place.category,
                    sourceCategory: place.sourceCategory,
                    city: place.city,
                    region: place.region,
                    rating: place.rating,
                    duration: place.duration,
                    entryFee: place.entryFee,
                    coordinates: place.coordinates,
                  })),
                }),
              });
              if (aiResponse.ok) {
                const aiSelection = await aiResponse.json() as { routeIds?: string[]; recommendedIds?: string[] };
                const allowed = new Map(suggestions.map((place) => [place.id, place]));
                const aiRouteIds = uniquePlaceIds(aiSelection.routeIds ?? []).filter((id) => allowed.has(id)).slice(0, 5);
                const aiRecommended = pickRecommended(
                  uniquePlaceIds(aiSelection.recommendedIds ?? [])
                    .filter((id) => !aiRouteIds.includes(id))
                    .flatMap((id) => allowed.get(id) ?? []),
                );
                if (aiRouteIds.length > 0) {
                  applyGeneratedRoute(aiRouteIds, aiRecommended, []);
                  return;
                }
              }
            } catch {
              // Alesya personalization is an enhancement. Verified catalog
              // ordering below remains a deterministic fallback.
            }
          }
        }

        const { route, recommended } = orderPlacesFromDeparture(
          suggestions,
          departureCoordinates,
          Math.min(5, suggestions.length),
          wishedIds.filter((id) => suggestions.some((place) => place.id === id)).slice(0, MAX_WISHED_STOPS),
        );
        applyGeneratedRoute(
          route.map((place) => place.id),
          pickRecommended(recommended),
          [],
        );
      } finally {
        if (!cancelled) setInitialRouteLoading(false);
      }
    }

    void loadInitialRouteFromCatalog();

    return () => {
      cancelled = true;
    };
  }, [
    departureCoordinates,
    departureLocation.city,
    departureLocation.label,
    departureLocation.lat,
    departureLocation.lng,
    mergeCatalogPlaces,
    onRoutePlanningChange,
    isRouteBuilt,
    isRouteOutdated,
    isRouteReplaced,
    routeBasis,
    goals,
    customTripGoal,
    paidAlesyaEnabled,
    subscriptionResolved,
    travelDates.departureDate,
    travelDates.startDate,
    travelDates.returnDate,
    travelDates.endDate,
    travelDates.flexibleDates,
    budgetMode,
    budgetAmount,
    budgetCurrency,
    budgetAllocation,
    locale,
  ]);

  // Whoever leaves while another route is being built has not seen the earlier one again: it must not become the trip.
  const isEarlierRouteHiddenRef = useRef(false);
  useEffect(() => {
    isEarlierRouteHiddenRef.current = showRouteLoading && isRouteReplaced;
  }, [isRouteReplaced, showRouteLoading]);
  useEffect(() => () => {
    if (isEarlierRouteHiddenRef.current) onRoutePlanningChange(withoutRoute);
  }, [onRoutePlanningChange]);

  const handleLocate = useCallback(() => {
    setActiveMapStopId(originStop?.id ?? ORIGIN_STOP_ID);
  }, [originStop]);

  const addToRoute = useCallback(
    (placeId: string) => {
      if (routePlaceIds.includes(placeId)) return;
      if (maxRoutePoints !== null && routeStops.length >= maxRoutePoints) {
        showToast.error(t("tripWorkspace.locations.freeRoutePointLimit", { max: maxRoutePoints }));
        return;
      }
      onRoutePlanningChange((current) => ({
        ...current,
        routeInitialized: true,
        routeEdited: true,
        selectedRouteStops: [
          ...current.selectedRouteStops,
          { placeId, order: current.selectedRouteStops.length },
        ],
      }));
    },
    [
      maxRoutePoints,
      routeStops.length,
      routePlaceIds,
      onRoutePlanningChange,
      t,
    ],
  );

  const removeFromRoute = useCallback(
    (placeId: string) => {
      onRoutePlanningChange((current) => ({
        ...current,
        routeInitialized: true,
        routeEdited: true,
        selectedRouteStops: current.selectedRouteStops
          .filter((s) => s.placeId !== placeId)
          .map((s, i) => ({ ...s, order: i })),
        servicePlaceIds: [],
        selectedServiceStops: [],
      }));
    },
    [onRoutePlanningChange],
  );

  const reorderStops = useCallback(
    (oldIndex: number, newIndex: number) => {
      onRoutePlanningChange((current) => ({
        ...current,
        routeInitialized: true,
        routeEdited: true,
        selectedRouteStops: arrayMove(
          current.selectedRouteStops,
          oldIndex,
          newIndex,
        ).map((s, i) => ({ ...s, order: i })),
      }));
    },
    [onRoutePlanningChange],
  );

  const openDetails = useCallback(
    (placeId: string) => {
      onRoutePlanningChange((current) => ({
        ...current,
        selectedPlaceModalId: placeId,
      }));
    },
    [onRoutePlanningChange],
  );

  const closeModal = useCallback(() => {
    onRoutePlanningChange((current) => ({
      ...current,
      selectedPlaceModalId: null,
    }));
  }, [onRoutePlanningChange]);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 200, tolerance: 5 },
    }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const oldIndex = routeStops.findIndex(
        (s) => s.placeId === active.id,
      );
      const newIndex = routeStops.findIndex(
        (s) => s.placeId === over.id,
      );
      if (oldIndex !== -1 && newIndex !== -1) {
        reorderStops(oldIndex, newIndex);
      }
    },
    [routeStops, reorderStops],
  );

  return (
    <div className={styles.root}>
      <div className={styles.mapSide}>
        {mapStops.length > 0 ? (
          <TripRouteMap
            stops={mapStops}
            legs={mapLegs}
            activeStopId={activeMapStopId}
            onStopSelect={(stopId) => setActiveMapStopId(stopId || null)}
            onStopDetails={openDetails}
          />
        ) : (
          <div className={styles.mapContainer} />
        )}

        <div className={styles.mapControls}>
          <button
            type="button"
            className={styles.mapCtrlBtn}
            onClick={handleLocate}
                aria-label={t("map.locate")}
          >
            <Navigation size={14} />
          </button>
        </div>

        {showRouteLoading && (
          <div className={styles.routeLoadingOverlay} role="status" aria-live="polite">
            <div className={styles.routeLoadingMap} aria-hidden>
              <svg
                className={styles.routeLoadingSvg}
                viewBox="0 0 240 92"
                fill="none"
                preserveAspectRatio="none"
              >
                <defs>
                  <linearGradient id="routeLoadingStroke" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0" stopColor="var(--c-brand)" />
                    <stop offset="0.5" stopColor="#5f86a3" />
                    <stop offset="1" stopColor="#6f72b8" />
                  </linearGradient>
                </defs>
                <path
                  className={styles.routeLoadingPath}
                  d="M22 70 C 70 22, 120 50, 218 26"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                />
                <circle className={`${styles.routeLoadingDot} ${styles.routeLoadingDotA}`} cx="22" cy="70" r="7" />
                <circle className={`${styles.routeLoadingDot} ${styles.routeLoadingDotB}`} cx="120" cy="48" r="7" />
                <circle className={`${styles.routeLoadingDot} ${styles.routeLoadingDotC}`} cx="218" cy="26" r="7" />
              </svg>
            </div>
            <div className={styles.routeLoadingText}>
              <span>{loadingSteps[loadingStep] ?? loadingSteps[0]}</span>
              <div className={styles.routeLoadingDots} aria-hidden>
                <i />
                <i />
                <i />
              </div>
            </div>
            <div className={styles.routeLoadingCards} aria-hidden>
              <span />
              <span />
              <span />
            </div>
          </div>
        )}
      </div>

      <div className={styles.panelSide}>
        <div className={styles.panelScroll}>
          <div className={styles.panelHeader}>
            <h1 className={styles.panelTitle}>
              {t("onboarding.planYourRoute")}
            </h1>
            <p className={styles.panelSubtitle}>
              {t("onboarding.planYourRouteSubtitle")}
            </p>
          </div>

          <div className={styles.routeSection}>
            {departureLocation.label?.trim() && (
              <div className={styles.departureCard}>
                <span className={styles.departureLabel}>
                  {t("onboarding.startingPoint")}
                </span>
                <span className={styles.departureName}>
                  {departureName}
                </span>
              </div>
            )}
            <div className={styles.routeHeader}>
              <span className={styles.sectionLabel}>{t("onboarding.currentRouteStops")}</span>
              <span className={styles.routeCount}>{routeStops.length}</span>
            </div>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
              accessibility={dragAccessibility(t, (id) => {
                const place = catalogById.get(String(id));
                return place ? catalogDisplayName(place, locale) : catalogCleanName(String(id));
              })}
            >
              <SortableContext
                items={routeStops.map((s) => s.placeId)}
                strategy={verticalListSortingStrategy}
              >
                <div className={styles.stopsList}>
                  {routeStops.length ? (
                    routeStops.map((stop) => (
                      <SortableStop
                        key={stop.placeId}
                        stop={stop}
                        place={catalogById.get(stop.placeId) ?? null}
                        locale={locale}
                        onRemove={() => removeFromRoute(stop.placeId)}
                        onOpenDetails={() => openDetails(stop.placeId)}
                      />
                    ))
                  ) : showRouteLoading ? (
                    <div className={styles.routeSkeletonList} aria-hidden>
                      {Array.from({ length: 4 }).map((_, index) => (
                        <div key={index} className={styles.routeSkeletonCard}>
                          <span />
                          <div>
                            <i />
                            <i />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className={styles.emptyStops}>
                      <Sparkles size={24} aria-hidden />
                      <strong>{t("onboarding.routeEmptyTitle")}</strong>
                      <span>{t("onboarding.routeEmptyHint")}</span>
                    </div>
                  )}
                </div>
              </SortableContext>
            </DndContext>
          </div>

          {!showRouteLoading && recommendedPlaces.length > 0 && (
            <div className={styles.discoverSection}>
              <div className={styles.discoverHeader}>
                <div className={styles.discoverHeaderLeft}>
                  <span className={styles.discoverLabel}>
                    {t(
                      "onboarding.discoverPlaces",
                    )}
                  </span>
                  <span className={styles.discoverTag}>
                    <Sparkles size={12} />{" "}
                    {t("onboarding.alesyaPicks")}
                  </span>
                </div>
              </div>
              <div className={styles.discoverGrid}>
                {recommendedPlaces.map((place) => (
                  <DiscoverCard
                    key={place.id}
                    place={place}
                    locale={locale}
                    isInRoute={routePlaceIds.includes(place.id)}
                    onAddToRoute={() => addToRoute(place.id)}
                    onOpenDetails={() => openDetails(place.id)}
                    onImageError={() => setBrokenImageIds((ids) => [...ids, place.id])}
                  />
                ))}
              </div>
            </div>
          )}
        </div>

      </div>

      {routePlanning.selectedPlaceModalId && (
        <RoutePlaceModal
          placeId={routePlanning.selectedPlaceModalId}
          initialPlace={catalogById.get(routePlanning.selectedPlaceModalId) ?? null}
          departure={departureLocation}
          isInRoute={routePlaceIds.includes(
            routePlanning.selectedPlaceModalId,
          )}
          onAddToRoute={addToRoute}
          onRemoveFromRoute={removeFromRoute}
          onClose={closeModal}
        />
      )}
    </div>
  );
}
