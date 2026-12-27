"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Crosshair,
  Search,
  Loader2,
  Plus,
  Minus,
  Navigation,
} from "lucide-react";
import type { DepartureLocation } from "./onboardingTypes";
import { departureCity, departureLabel } from "@/lib/departureLabel";
import { geocodeCity } from "@/lib/mapApi";
import { resolveDepartureCoordinates } from "@/lib/routeLegRouting";
import styles from "./DepartureStep.module.scss";

interface DepartureStepProps {
  departureLocation: DepartureLocation;
  onDepartureLocationChange: (location: DepartureLocation) => void;
}

/** What the map shows while there is no place to show. */
const DEFAULT_MAP_CENTER: [number, number] = [53.9006, 27.559];

/**
 * Number of the newest choice of the start. A search or a location request may answer after the
 * person has chosen something else, even after leaving the step and coming back.
 */
let latestChoice = 0;

export function DepartureStep({
  departureLocation,
  onDepartureLocationChange,
}: DepartureStepProps) {
  const { t } = useTranslation();
  const [geoLoading, setGeoLoading] = useState(false);
  const [geoError, setGeoError] = useState("");
  const label = departureLabel(departureLocation, t);
  const coordinates = useMemo(() => resolveDepartureCoordinates(departureLocation), [departureLocation]);
  const [searchValue, setSearchValue] = useState(label);
  const pendingTextRef = useRef<string | null>(null);
  const [mapCenter, setMapCenter] = useState<[number, number]>(coordinates ?? DEFAULT_MAP_CENTER);
  const [mapZoom, setMapZoom] = useState(12);
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<unknown>(null);
  const markerRef = useRef<unknown>(null);
  const initialCenterRef = useRef<[number, number]>(mapCenter);
  const initialZoomRef = useRef(12);

  const isDefault = departureLocation.source === "default";
  const [labelCity = "", ...labelRest] = label.split(/[,，]/).map((part) => part.trim());
  const displayedCity = isDefault
    ? departureCity(departureLocation, t)
    : departureLocation.city ?? labelCity;
  const displayedCountry = (isDefault ? null : departureLocation.country) ?? labelRest.join(", ");
  const isNotFound = Boolean(label) && !coordinates && searchValue.trim() === label;

  useEffect(() => {
    setSearchValue(label);
    if (coordinates) setMapCenter(coordinates);
  }, [coordinates, label]);

  useEffect(() => {
    async function initMap() {
      if (!mapRef.current) return;

      const [leaflet] = await Promise.all([import("leaflet"), import("@/lib/leafletUnload")]);
      const L = (leaflet.default ?? leaflet) as typeof import("leaflet");

      if (mapInstanceRef.current) {
        (mapInstanceRef.current as import("leaflet").Map).remove();
        mapInstanceRef.current = null;
      }

      const map = L.map(mapRef.current, {
        center: initialCenterRef.current,
        zoom: initialZoomRef.current,
        zoomControl: false,
        dragging: false,
        scrollWheelZoom: false,
        doubleClickZoom: false,
        touchZoom: false,
      });

      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(map);

      const customIcon = L.divIcon({
        className: styles.markerIcon,
        html: `<div class="${styles.markerPin}"><span></span></div>`,
        iconSize: [34, 34],
        iconAnchor: [17, 17],
      });

      const marker = L.marker(mapCenter, { icon: customIcon, opacity: coordinates ? 1 : 0 }).addTo(map);
      markerRef.current = marker;
      mapInstanceRef.current = map;

      setTimeout(() => map.invalidateSize(), 100);
    }

    initMap();

    return () => {
      if (mapInstanceRef.current) {
        (mapInstanceRef.current as import("leaflet").Map).remove();
        mapInstanceRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (mapInstanceRef.current) {
      const map = mapInstanceRef.current as import("leaflet").Map;
      const marker = markerRef.current as import("leaflet").Marker | null;
      map.setView(mapCenter, mapZoom);
      if (marker) {
        marker.setLatLng(mapCenter);
        marker.setOpacity(coordinates ? 1 : 0);
      }
    }
  }, [coordinates, mapCenter, mapZoom]);

  const searchDeparture = useCallback((text: string) => {
    const parts = text.split(",").map((s) => s.trim());
    const city = parts[0] || "";
    const country = parts.slice(1).join(",").trim() || undefined;
    if (!city) return;

    const choice = ++latestChoice;
    pendingTextRef.current = text;
    void geocodeCity(city, country ?? "", { allowOutsideBelarus: true })
      .catch(() => null)
      .then((coords) => {
        if (choice !== latestChoice) return;
        pendingTextRef.current = null;
        if (!coords) {
          onDepartureLocationChange({ label: text, city, country, source: "manual" });
          return;
        }
        onDepartureLocationChange({
          label: text,
          city,
          country,
          lat: coords.lat,
          lng: coords.lon,
          source: "geocode",
        });
        setMapCenter([coords.lat, coords.lon]);
        setMapZoom(12);
      });
  }, [onDepartureLocationChange]);

  const handleSearchBlur = useCallback(() => {
    const val = searchValue.trim();
    // The same text is already on the map or being searched for (Enter, then leaving the field).
    if (!val || (val === label && coordinates) || val === pendingTextRef.current) return;
    searchDeparture(val);
  }, [coordinates, label, searchDeparture, searchValue]);

  const handleUseCurrentLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setGeoError(t("onboarding.geoUnavailable"));
      return;
    }

    setGeoLoading(true);
    setGeoError("");
    const choice = ++latestChoice;
    pendingTextRef.current = null;

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setGeoLoading(false);
        if (choice !== latestChoice) return;
        const { latitude, longitude } = position.coords;
        const newLocation: DepartureLocation = {
          label: `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`,
          lat: latitude,
          lng: longitude,
          source: "browser-geolocation",
        };
        onDepartureLocationChange(newLocation);
        setMapCenter([latitude, longitude]);
        setMapZoom(14);

        fetch(
          `https://nominatim.openstreetmap.org/reverse?lat=${latitude}&lon=${longitude}&format=json`,
          { headers: { "User-Agent": "Vandrouka Travel App" } }
        )
          .then((res) => res.json())
          .then((data) => {
            if (data?.address && choice === latestChoice) {
              const city =
                data.address.city ??
                data.address.town ??
                data.address.village ??
                data.address.state ??
                "";
              const country = data.address.country ?? "";
              const label =
                city && country
                  ? `${city}, ${country}`
                  : data.display_name ?? newLocation.label;
              onDepartureLocationChange({
                ...newLocation,
                label,
                city,
                country,
                source: "browser-geolocation",
              });
            }
          })
          .catch(() => {});
      },
      () => {
        setGeoError(t("onboarding.geoDenied"));
        setGeoLoading(false);
        // The search of the typed place was dropped for the location that did not come.
        if (choice === latestChoice) handleSearchBlur();
      },
      { timeout: 10000, enableHighAccuracy: false }
    );
  }, [handleSearchBlur, t, onDepartureLocationChange]);

  const handleSearchChange = useCallback((text: string) => {
    latestChoice += 1;
    pendingTextRef.current = null;
    setSearchValue(text);
  }, []);

  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleSearchBlur();
      }
    },
    [handleSearchBlur]
  );

  const handleZoomIn = useCallback(() => {
    setMapZoom((z) => Math.min(z + 1, 18));
  }, []);

  const handleZoomOut = useCallback(() => {
    setMapZoom((z) => Math.max(z - 1, 3));
  }, []);

  const handleLocate = useCallback(() => {
    if (!coordinates) return;
    setMapCenter(coordinates);
    setMapZoom(14);
  }, [coordinates]);

  return (
    <div className={styles.wrap}>
      <h1 className={styles.title}>{t("onboarding.departureTitle")}</h1>

      <div className={styles.columns}>
        <div className={styles.leftCol}>
          <button
            type="button"
            className={styles.geoBtn}
            onClick={handleUseCurrentLocation}
            disabled={geoLoading}
          >
            {geoLoading ? (
              <Loader2 size={18} className={styles.spin} />
            ) : (
              <Crosshair size={18} />
            )}
            <span>
              {geoLoading
                ? t("onboarding.detectingLocation")
                : t("onboarding.useCurrentLocation")}
            </span>
          </button>

          {geoError && <p className={styles.geoError}>{geoError}</p>}

          <div className={styles.searchWrap}>
            <Search size={16} className={styles.searchIcon} />
            <input
              type="text"
              className={styles.searchInput}
              placeholder={t("onboarding.departurePlaceholder")}
              value={searchValue}
              onChange={(e) => handleSearchChange(e.target.value)}
              onBlur={handleSearchBlur}
              onKeyDown={handleSearchKeyDown}
            />
          </div>
          {isNotFound && (
            <p className={styles.geoError} role="status">{t("onboarding.departureNotFound")}</p>
          )}
        </div>

        <div className={styles.rightCol}>
          <div className={styles.mapCard}>
            <div ref={mapRef} className={styles.mapContainer} />

            <div className={styles.mapControls}>
              <button
                type="button"
                className={styles.mapCtrlBtn}
                onClick={handleZoomIn}
                aria-label={t("map.zoomIn")}
              >
                <Plus size={14} />
              </button>
              <button
                type="button"
                className={styles.mapCtrlBtn}
                onClick={handleZoomOut}
                aria-label={t("map.zoomOut")}
              >
                <Minus size={14} />
              </button>
              <button
                type="button"
                className={styles.mapCtrlBtn}
                onClick={handleLocate}
                aria-label={t("map.locate")}
              >
                <Navigation size={14} />
              </button>
            </div>

            <div className={styles.locationCard}>
              <Crosshair size={14} className={styles.locationPin} />
              <div className={styles.locationInfo}>
                <span className={styles.locationCity}>
                  {displayedCity || t("onboarding.currentLocation")}
                </span>
                {displayedCountry && (
                  <span className={styles.locationCountry}>
                    {displayedCountry}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
