"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { translate } from '@/stores/localeStore';
import { haversineMeters } from '@/utils/deviceLocation';
import { notify } from '@/utils/notify';

export interface DevicePosition {
  lat: number;
  lng: number;
  accuracy?: number;
}

interface LocationContextValue {
  enabled: boolean;
  position: DevicePosition | null;
  toggle: () => void;
}

const STORAGE_KEY = 'paladio-location-enabled';
const NOTICE_KEY = 'paladio-location-notice-seen';
const STALE_FIX_MS = 2 * 60 * 1000;
const MIN_MOVE_M = 50;

const TRIP_WORKSPACE_PATH = /^\/trips\/[^/]+(?:\/|$)/;

function isTripWorkspacePath(pathname: string | null | undefined): boolean {
  return typeof pathname === 'string' && TRIP_WORKSPACE_PATH.test(pathname);
}

const LocationContext = createContext<LocationContextValue | null>(null);
const DISABLED_LOCATION: LocationContextValue = {
  enabled: false,
  position: null,
  toggle: () => {},
};

function persistEnabled(enabled: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Storage can be unavailable in private mode; the toggle still works for this page.
  }
}

interface LocationProviderProps {
  children: React.ReactNode;
  // Component-test seam; the app always uses the router path.
  pathnameOverride?: string;
}

export function LocationProvider({ children, pathnameOverride }: LocationProviderProps) {
  const routerPathname = usePathname();
  const pathname = pathnameOverride ?? routerPathname;
  const [enabled, setEnabled] = useState(false);
  const [position, setPosition] = useState<DevicePosition | null>(null);
  const noticeShownRef = useRef(false);

  useEffect(() => {
    // Restore the per-browser preference after hydration keeps SSR markup stable.
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEnabled(localStorage.getItem(STORAGE_KEY) === '1');
    } catch {
      setEnabled(false);
    }
  }, []);

  const disable = useCallback(() => {
    setEnabled(false);
    setPosition(null);
    persistEnabled(false);
  }, []);

  useEffect(() => {
    if (!enabled || !isTripWorkspacePath(pathname)) {
      // The watch is stopped here, so drop coordinates that only made sense on the trip page.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPosition(null);
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      notify.warning(translate('location.unavailable_title'), translate('location.unavailable_body'));
      disable();
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (fix) => {
        if (!Number.isFinite(fix.timestamp) || fix.timestamp <= 0) return;
        if (Date.now() - fix.timestamp > STALE_FIX_MS) return;
        const next = {
          lat: fix.coords.latitude,
          lng: fix.coords.longitude,
          accuracy: fix.coords.accuracy,
        };
        setPosition((prev) => {
          if (!prev) return next;
          const moved = haversineMeters(prev, next) >= MIN_MOVE_M;
          const accuracyImproved =
            typeof prev.accuracy === 'number' &&
            prev.accuracy > 0 &&
            typeof next.accuracy === 'number' &&
            next.accuracy <= prev.accuracy / 2;
          return moved || accuracyImproved ? next : prev;
        });
      },
      (err) => {
        if (err.code !== err.PERMISSION_DENIED) return;
        notify.warning(translate('location.unavailable_title'), translate('location.permission_denied_body'));
        disable();
      },
      { enableHighAccuracy: true, maximumAge: 30000, timeout: 20000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [enabled, pathname, disable]);

  const toggle = useCallback(() => {
    if (enabled) {
      disable();
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      notify.warning(translate('location.unavailable_title'), translate('location.unavailable_body'));
      return;
    }

    if (!noticeShownRef.current) {
      noticeShownRef.current = true;
      let showNotice = false;
      try {
        showNotice = !localStorage.getItem(NOTICE_KEY);
        if (showNotice) localStorage.setItem(NOTICE_KEY, '1');
      } catch {
        // Storage can be unavailable; still explain once per page.
        showNotice = true;
      }
      if (showNotice) {
        notify.info(translate('location.first_enable_title'), translate('location.first_enable_body'));
      }
    }

    setEnabled(true);
    persistEnabled(true);
  }, [enabled, disable]);

  const value = useMemo(
    () => ({ enabled, position, toggle }),
    [enabled, position, toggle]
  );

  return <LocationContext.Provider value={value}>{children}</LocationContext.Provider>;
}

export function useDeviceLocation(): LocationContextValue {
  return useContext(LocationContext) ?? DISABLED_LOCATION;
}
