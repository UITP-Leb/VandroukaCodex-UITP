/** Shares the visitor's position with the other participants while it is switched on. */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { showToast } from "../../lib/toast";
import type { GroupChatRoom } from "./useGroupChatRoom";

export function useLocationSharing(room: GroupChatRoom) {
  const { t } = useTranslation();
  const { connected, sendLocationShare, sendLocationOff } = room.connection;
  const [isSharingLocation, setIsSharingLocation] = useState(false);
  const locationWatchId = useRef<number | null>(null);
  const locationThrottle = useRef<number>(0);
  const lastPosition = useRef<GeolocationCoordinates | null>(null);

  const stopSharing = useCallback(() => {
    if (locationWatchId.current === null) return;
    navigator.geolocation.clearWatch(locationWatchId.current);
    locationWatchId.current = null;
    lastPosition.current = null;
    setIsSharingLocation(false);
    sendLocationOff();
  }, [sendLocationOff]);

  useEffect(() => stopSharing, [stopSharing]);

  useEffect(() => {
    // The server forgets a position together with the connection it came from.
    if (connected && lastPosition.current) {
      sendLocationShare(lastPosition.current.latitude, lastPosition.current.longitude);
    }
  }, [connected, sendLocationShare]);

  const handleToggleLocation = () => {
    if (room.guestIsBlocked()) return;
    if (isSharingLocation) {
      stopSharing();
      return;
    }
    if (!connected) {
      showToast.error(t("groupChatExtra.wsDisconnected"));
      return;
    }
    if (!navigator.geolocation) {
      showToast.error(t("groupChatExtra.locationUnsupported"));
      return;
    }
    setIsSharingLocation(true);
    locationThrottle.current = 0;
    locationWatchId.current = navigator.geolocation.watchPosition(
      (pos) => {
        lastPosition.current = pos.coords;
        const now = Date.now();
        if (now - locationThrottle.current < 5000) return;
        locationThrottle.current = now;
        sendLocationShare(pos.coords.latitude, pos.coords.longitude);
      },
      () => {
        stopSharing();
        showToast.error(t("groupChatExtra.locationError"));
      },
      { enableHighAccuracy: true, maximumAge: 5000 },
    );
  };

  return { isSharing: isSharingLocation, toggle: handleToggleLocation };
}
