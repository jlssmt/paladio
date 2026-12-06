"use client";

import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { useTranslation } from '@/hooks/useTranslation';
import { translate } from '@/stores/localeStore';
import { Trip, useTrips } from '@/hooks/useTrips';
import { OptimizationResult, DayOutput, RouteItineraryData, PoiDetail, TripPhotoItem } from '@/types/domain';
import { PoiCategoryType } from '@/utils/poiCategory';
import { getScheduledPoiTimes } from '@/utils/date';
import { resolveInitialTripDay } from '@/utils/calendarUtils';
import { apiFetch } from '@/utils/api';
import { hydrateDayTransitIndices } from '@/utils/transitFetch';
import { autoFillDayItineraryHours } from '@/utils/itinerarySchedule';
import { notify } from '@/utils/notify';
import { useDeviceLocation } from '@/contexts/LocationContext';
import { ChevronLeftIcon, ChevronRightIcon } from '@/components/icons';

import { TripWorkspaceHeader, WorkspaceTab } from './TripWorkspaceHeader';
import { TripUnifiedSidebar, MainTabType } from './TripUnifiedSidebar';
import { TripSpeedDial } from './TripSpeedDial';
import { PlaceItem, PoiApiItem } from '@/types/workspace';
import TripMapLoader from './TripMapLoader';
import type { MapDayGroup, MapPoi, CategoryPoiItem, SpatialCircleFilter } from './TripMapView';
import { ActiveTransitLineData } from '@/utils/transitColors';
import type { WorkspaceContextData } from '@/components/trip-agent/types/agent';
import { PaladioLoader } from '@/components/common/PaladioLoader';
import styles from './TripWorkspace.module.css';

const isMapSidebarTab = (tab: MainTabType) => tab === 'route' || tab === 'search' || tab === 'transit';

function LazyWorkspaceFallback() {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', minHeight: '220px' }}>
      <PaladioLoader variant="card" showLogo={false} message={t('common.loading')} />
    </div>
  );
}

const PoiDetailView = dynamic(() => import('./PoiDetailView').then((mod) => mod.PoiDetailView), {
  ssr: false,
  loading: () => <LazyWorkspaceFallback />,
});
const TripCostsView = dynamic(() => import('./TripCostsView').then((mod) => mod.TripCostsView), {
  ssr: false,
  loading: () => <LazyWorkspaceFallback />,
});
const TripConfigView = dynamic(() => import('./TripConfigView').then((mod) => mod.TripConfigView), {
  ssr: false,
  loading: () => <LazyWorkspaceFallback />,
});
const TripPhotosView = dynamic(() => import('./TripPhotosView').then((mod) => mod.TripPhotosView), {
  ssr: false,
  loading: () => <LazyWorkspaceFallback />,
});
const TripWalletView = dynamic(() => import('./wallet/TripWalletView').then((mod) => mod.TripWalletView), {
  ssr: false,
  loading: () => <LazyWorkspaceFallback />,
});
const TripPrintDossier = dynamic(() => import('./TripPrintDossier').then((mod) => mod.TripPrintDossier), { ssr: false });

interface TripWorkspaceProps {
  trip: Trip;
  onTripUpdated?: () => void;
}

export function TripWorkspace({ trip, onTripUpdated }: TripWorkspaceProps) {
  const { t } = useTranslation();
  const { enabled: deviceLocationEnabled, position: devicePosition } = useDeviceLocation();
  const { updateTrip, reoptimizeTrip } = useTrips({ autoLoad: false });
  const searchParams = useSearchParams();
  // The existing `tab` parameter deep-links into the Plan sidebar.
  const requestedTab = searchParams?.get('workspaceTab');
  const activeTab: WorkspaceTab =
    requestedTab === 'wallet' || requestedTab === 'costs' || requestedTab === 'photos' || requestedTab === 'config'
      ? requestedTab
      : 'plan';
  const [selectedDay, setSelectedDay] = useState<number | 'all'>(() =>
    resolveInitialTripDay(
      trip.start_date,
      trip.end_date,
      (trip.itinerary_data as RouteItineraryData | null | undefined)?.days,
      trip.destination_timezone
    )
  );
  const [isEditMode, setIsEditMode] = useState(false);
  const [isReoptimizing, setIsReoptimizing] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isMobile, setIsMobile] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<PoiCategoryType | null>(null);
  const [focusedPlace, setFocusedPlace] = useState<(PlaceItem & { timestamp?: number }) | null>(null);
  const [transitMode, setTransitMode] = useState<'simple' | 'detailed'>('simple');
  const [categoryPois, setCategoryPois] = useState<CategoryPoiItem[]>([]);
  const [sidebarTab, setSidebarTab] = useState<MainTabType>(() => {
    const tab = searchParams?.get('tab');
    if (tab === 'saved' || tab === 'collections') return 'saved';
    if (tab === 'agent') return 'agent';
    return 'route';
  });
  const [hasMapBeenActive, setHasMapBeenActive] = useState(activeTab === 'plan' && isMapSidebarTab(sidebarTab));
  const [inspectedPoiId, setInspectedPoiId] = useState<string | null>(null);
  const [inspectedPoiFallback, setInspectedPoiFallback] = useState<Partial<PoiDetail> | null>(null);
  const [renderedPoi, setRenderedPoi] = useState<{ id: string; fallback: Partial<PoiDetail> | null } | null>(null);
  const shouldFocusInspectedPoiRef = useRef<boolean>(true);
  const [activeTransitLine, setActiveTransitLine] = useState<ActiveTransitLineData | null>(null);
  const [activeMapPickField, setActiveMapPickField] = useState<'origin' | 'destination' | null>(null);
  const [spatialCircle, setSpatialCircle] = useState<SpatialCircleFilter | null>(null);
  const [isDroppingWaypoint, setIsDroppingWaypoint] = useState(false);
  const [isDraggingPoi, setIsDraggingPoi] = useState(false);
  const isDraggingPoiRef = useRef(false);

  const handleToggleDropWaypoint = useCallback(() => {
    setIsDroppingWaypoint((prev) => {
      const next = !prev;
      if (next) {
        window.setTimeout(() => {
          notify.info(t('workspace.waypoint_drop_mode_title'), t('workspace.waypoint_drop_mode_desc'));
        }, 0);
      }
      return next;
    });
  }, [t]);

  const handleSetSpatialCircle = useCallback((circle: SpatialCircleFilter | null) => {
    setSpatialCircle(circle);
    if (circle && sidebarTab === 'route') {
      setSidebarTab('search');
    }
  }, [sidebarTab]);

  const handleClearSpatialCircle = useCallback(() => {
    setSpatialCircle(null);
    setIsDroppingWaypoint(false);
    window.setTimeout(() => {
      notify.info(t('workspace.area_filter_cleared_title'), t('workspace.area_filter_cleared_desc'));
    }, 0);
  }, [t]);

  const agentUiContext: WorkspaceContextData = useMemo(() => ({
    active_tab: activeTab,
    selected_day: selectedDay,
    selected_stop_id: inspectedPoiId || undefined,
    destination: trip.destination,
    ...(deviceLocationEnabled && devicePosition
      ? { location: { lat: devicePosition.lat, lng: devicePosition.lng, accuracy: devicePosition.accuracy } }
      : {}),
  }), [activeTab, selectedDay, inspectedPoiId, trip.destination, deviceLocationEnabled, devicePosition]);

  const handleToggleEditMode = useCallback(() => {
    setIsEditMode((prev) => {
      const next = !prev;
      window.setTimeout(() => {
        notify.info(
          next ? t('workspace.edit_mode_active_title') : t('workspace.edit_mode_disabled_title'),
          next
            ? t('workspace.edit_mode_active_desc')
            : t('workspace.edit_mode_disabled_desc')
        );
      }, 0);
      return next;
    });
  }, [t]);

  const handleCategoryPoisChange = useCallback((pois: PoiApiItem[]) => {
    setCategoryPois(
      pois.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        lat: p.lat,
        lng: p.lng,
        durationMins: p.duration_mins,
        costEur: p.cost_eur,
        similarity: p.similarity,
        description: p.description,
      }))
    );
  }, []);

  const handleCategoryFilterChange = useCallback((cat: PoiCategoryType | null) => {
    setCategoryFilter(cat);
    setCategoryPois([]);
  }, []);

  const handleSidebarTabChange = useCallback((tab: MainTabType) => {
    if (isMapSidebarTab(tab)) setHasMapBeenActive(true);
    setSidebarTab(tab);
    if (tab !== 'transit') {
      setActiveTransitLine(null);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('paladio:clear-directions-route'));
        window.dispatchEvent(new CustomEvent('paladio:clear-transit-line'));
      }
    }
    const hasActiveDrag =
      isDraggingPoiRef.current ||
      (typeof window !== 'undefined' &&
        Boolean(
          (window as unknown as { __paladioActivePoi?: unknown }).__paladioActivePoi ||
            (window as unknown as { __paladioActiveSearchPoi?: unknown }).__paladioActiveSearchPoi
        ));
    if (!hasActiveDrag && (tab === 'route' || tab === 'transit' || tab === 'weather' || tab === 'agent')) {
      // Clear category search results
      setCategoryFilter(null);
      setCategoryPois([]);
    }
  }, []);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 640px)');
    const update = () => setIsMobile(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // Phones show one side panel at a time: opening the inspector closes the left sidebar.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- phones show one side panel at a time
    if (isMobile && inspectedPoiId) setIsSidebarOpen(false);
  }, [isMobile, inspectedPoiId]);

  const handleToggleSidebar = useCallback(() => {
    if (!isSidebarOpen && isMobile) {
      setInspectedPoiId(null);
      setInspectedPoiFallback(null);
    }
    setIsSidebarOpen(!isSidebarOpen);
  }, [isSidebarOpen, isMobile]);

  const handleTabChange = useCallback((tab: WorkspaceTab) => {
    if (tab === 'plan') setHasMapBeenActive(true);
    React.startTransition(() => {
      const url = new URL(window.location.href);
      const nextTab = tab === 'plan' ? null : tab;
      if (url.searchParams.get('workspaceTab') !== nextTab) {
        if (nextTab) url.searchParams.set('workspaceTab', nextTab);
        else url.searchParams.delete('workspaceTab');
        window.history.replaceState(null, '', url);
      }

      if (tab !== 'plan') {
        setActiveTransitLine(null);
        window.dispatchEvent(new CustomEvent('paladio:clear-directions-route'));
        window.dispatchEvent(new CustomEvent('paladio:clear-transit-line'));
      }
    });
  }, []);

  // Local reactive itinerary data
  const [prevItineraryProp, setPrevItineraryProp] = useState(trip.itinerary_data);
  const [currentItinerary, setCurrentItinerary] = useState<RouteItineraryData | null | undefined>(
    trip.itinerary_data as RouteItineraryData | null | undefined
  );

  if (trip.itinerary_data !== prevItineraryProp) {
    setPrevItineraryProp(trip.itinerary_data);
    setCurrentItinerary(trip.itinerary_data as RouteItineraryData | null | undefined);
  }

  const itinerary = currentItinerary;

  const handleItineraryUpdate = useCallback(
    (updated: OptimizationResult) => {
      setCurrentItinerary(updated as unknown as RouteItineraryData);
      if (trip.id) {
        updateTrip(trip.id, { itinerary_data: updated as unknown as Record<string, unknown> });
      }
    },
    [trip.id, updateTrip]
  );

  const computeEndDate = useCallback((startDateStr: string | undefined, dayCount: number): string | undefined => {
    if (!startDateStr || dayCount < 1) return undefined;
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(startDateStr);
    if (!match) return undefined;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    date.setUTCDate(date.getUTCDate() + dayCount - 1);
    return date.toISOString().slice(0, 10);
  }, []);

  const handleAddDay = useCallback(() => {
    const cloned: RouteItineraryData = currentItinerary
      ? JSON.parse(JSON.stringify(currentItinerary))
      : { days: [] };
    if (!Array.isArray(cloned.days)) cloned.days = [];

    const nextDayNum = cloned.days.length + 1;

    // Resolve trip hotel anchor from existing days or travel constraints so first & last POIs are the hotel
    let hotelLat: number | undefined;
    let hotelLng: number | undefined;
    let hotelStartName = 'Hotel (Start)';
    let hotelEndName = 'Hotel (End)';
    let hotelBaseId = `hotel-day-${nextDayNum}`;

    for (const d of cloned.days) {
      const firstStop = d.itinerary?.path?.[0]?.poi;
      const cat = (firstStop?.category || '').toUpperCase();
      const nm = (firstStop?.name || '').toLowerCase();
      if (firstStop && (cat === 'HOTEL' || nm.includes('hotel'))) {
        hotelLat = firstStop.location?.latitude ?? (firstStop as unknown as { lat?: number })?.lat;
        hotelLng = firstStop.location?.longitude ?? (firstStop as unknown as { lng?: number })?.lng;
        if (firstStop.name) {
          hotelStartName = firstStop.name;
          hotelEndName = firstStop.name.includes('(Start)')
            ? firstStop.name.replace('(Start)', '(End)')
            : firstStop.name;
        }
        if (firstStop.id) hotelBaseId = String(firstStop.id);
        break;
      }
    }

    if (typeof hotelLat !== 'number' || typeof hotelLng !== 'number') {
      const hInfo = (cloned as unknown as { hotel?: { name?: string; location?: { latitude?: number; longitude?: number }; lat?: number; lng?: number } })?.hotel ||
        (cloned as unknown as { travel_constraints?: { hotel?: { name?: string; location?: { latitude?: number; longitude?: number }; lat?: number; lng?: number } } })?.travel_constraints?.hotel;
      if (hInfo) {
        hotelLat = hInfo.lat ?? hInfo.location?.latitude;
        hotelLng = hInfo.lng ?? hInfo.location?.longitude;
        if (hInfo.name) {
          hotelStartName = hInfo.name;
          hotelEndName = hInfo.name;
        }
      }
    }

    type RouteDayPath = NonNullable<NonNullable<NonNullable<RouteItineraryData['days']>[number]['itinerary']>['path']>;
    const initialPath: RouteDayPath =
      typeof hotelLat === 'number' && typeof hotelLng === 'number' && !isNaN(hotelLat) && !isNaN(hotelLng)
        ? [
            {
              poi: {
                id: hotelBaseId,
                name: hotelStartName,
                city: trip.destination,
                category: 'HOTEL',
                location: { latitude: hotelLat, longitude: hotelLng },
                duration_mins: 0,
                cost_eur: 0,
              },
              scheduled_start: '08:00',
              scheduled_end: '08:00',
              locked: true,
              is_fixed: true,
            } as unknown as RouteDayPath[number],
            {
              poi: {
                id: `${hotelBaseId}-end`,
                name: hotelEndName,
                city: trip.destination,
                category: 'HOTEL',
                location: { latitude: hotelLat, longitude: hotelLng },
                duration_mins: 0,
                cost_eur: 0,
              },
              scheduled_start: '21:00',
              scheduled_end: '21:00',
              locked: true,
              is_fixed: true,
            } as unknown as RouteDayPath[number],
          ]
        : [];

    cloned.days.push({ day: nextDayNum, itinerary: { path: initialPath } });

    setCurrentItinerary(cloned);
    setSelectedDay(nextDayNum);

    if (trip.id) {
      const nextEndDate = computeEndDate(trip.start_date, cloned.days.length);
      updateTrip(trip.id, {
        itinerary_data: cloned as unknown as Record<string, unknown>,
        ...(nextEndDate ? { end_date: nextEndDate } : {}),
      }).then(() => {
        onTripUpdated?.();
      });
    }
    notify.success(t('workspace.day_added_title'), t('workspace.day_added_desc', { day: nextDayNum }));
  }, [currentItinerary, trip.id, trip.destination, trip.start_date, computeEndDate, updateTrip, onTripUpdated, t]);

  const handleRemoveDay = useCallback((dayNumArg?: number) => {
    if (!currentItinerary || !Array.isArray(currentItinerary.days) || currentItinerary.days.length <= 1) {
      notify.info(t('workspace.cannot_remove_day_title'), t('workspace.cannot_remove_day_desc'));
      return;
    }

    const cloned: RouteItineraryData = JSON.parse(JSON.stringify(currentItinerary));
    const daysArr = cloned.days || [];
    const targetDayNum = typeof dayNumArg === 'number'
      ? dayNumArg
      : typeof selectedDay === 'number'
      ? selectedDay
      : daysArr.length;
    const removeIdx = daysArr.findIndex((d, idx) => (d.day ?? idx + 1) === targetDayNum);
    const idxToRemove = removeIdx >= 0 ? removeIdx : daysArr.length - 1;
    const removedDayNum = daysArr[idxToRemove]?.day ?? idxToRemove + 1;

    daysArr.splice(idxToRemove, 1);
    daysArr.forEach((d, idx) => {
      d.day = idx + 1;
    });
    cloned.days = daysArr;

    setCurrentItinerary(cloned);
    if (typeof selectedDay === 'number') {
      if (selectedDay === removedDayNum) {
        setSelectedDay(Math.min(removedDayNum, daysArr.length));
      } else if (selectedDay > removedDayNum) {
        setSelectedDay(selectedDay - 1);
      }
    }

    if (trip.id) {
      const nextEndDate = computeEndDate(trip.start_date, daysArr.length);
      updateTrip(trip.id, {
        itinerary_data: cloned as unknown as Record<string, unknown>,
        ...(nextEndDate ? { end_date: nextEndDate } : {}),
      }).then(() => {
        onTripUpdated?.();
      });
    }
    notify.info(t('workspace.day_removed_title'), t('workspace.day_removed_desc', { removed: removedDayNum, count: daysArr.length }));
  }, [currentItinerary, selectedDay, trip.id, trip.start_date, computeEndDate, updateTrip, onTripUpdated, t]);

  const handleReorderDays = useCallback((fromDayNum: number, toDayNum: number) => {
    if (fromDayNum === toDayNum || !currentItinerary || !Array.isArray(currentItinerary.days)) return;
    const cloned: RouteItineraryData = JSON.parse(JSON.stringify(currentItinerary));
    const daysArr = cloned.days || [];
    const fromIdx = daysArr.findIndex((d, idx) => (d.day ?? idx + 1) === fromDayNum);
    const toIdx = daysArr.findIndex((d, idx) => (d.day ?? idx + 1) === toDayNum);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;

    const [moved] = daysArr.splice(fromIdx, 1);
    daysArr.splice(toIdx, 0, moved);
    daysArr.forEach((d, idx) => {
      d.day = idx + 1;
    });
    cloned.days = daysArr;

    setCurrentItinerary(cloned);
    if (selectedDay === fromDayNum) {
      setSelectedDay(toIdx + 1);
    } else if (selectedDay === toDayNum) {
      setSelectedDay(toIdx > fromIdx ? selectedDay - 1 : selectedDay + 1);
    }

    if (trip.id) {
      updateTrip(trip.id, {
        itinerary_data: cloned as unknown as Record<string, unknown>,
      }).then(() => {
        onTripUpdated?.();
      });
    }
    notify.success(t('workspace.days_reordered_title'), t('workspace.days_reordered_desc', { from: fromDayNum, to: toIdx + 1 }));
  }, [currentItinerary, selectedDay, trip.id, updateTrip, onTripUpdated, t]);

  const handleRenameDay = useCallback(
    (dayNum: number, newTheme: string) => {
      if (!currentItinerary || !Array.isArray(currentItinerary.days)) return;
      const cloned: RouteItineraryData = JSON.parse(JSON.stringify(currentItinerary));
      const daysArr = cloned.days || [];
      const targetDay = daysArr.find((d, idx) => (d.day ?? idx + 1) === dayNum);
      if (!targetDay) return;

      const trimmed = newTheme.trim();
      targetDay.theme = trimmed || undefined;
      cloned.days = daysArr;

      setCurrentItinerary(cloned);
      if (trip.id) {
        updateTrip(trip.id, {
          itinerary_data: cloned as unknown as Record<string, unknown>,
        }).then(() => {
          onTripUpdated?.();
        });
      }
    },
    [currentItinerary, trip.id, updateTrip, onTripUpdated]
  );

  const handleReoptimizeDay = useCallback(async () => {
    if (isReoptimizing) return;
    if (!trip.id) {
      notify.error(t('workspace.no_trip_id_title'), t('workspace.no_trip_id_reopt_desc'));
      return;
    }
    const targetDay = selectedDay === 'all' ? undefined : selectedDay;
    setIsReoptimizing(true);
    try {
      const res = await reoptimizeTrip(
        trip.id,
        currentItinerary ? { itinerary_data: currentItinerary } : undefined,
        targetDay
      );
      const updatedItin = res?.itinerary_data as RouteItineraryData | undefined;
      if (updatedItin) {
        setCurrentItinerary(updatedItin);
      }
      notify.success(
        targetDay !== undefined
          ? t('workspace.day_reoptimized_title', { day: targetDay })
          : t('workspace.all_days_reoptimized_title'),
        t('workspace.reoptimize_success_desc')
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('workspace.reoptimize_failed_msg');
      notify.error(t('workspace.reoptimize_failed_title'), msg);
    } finally {
      setIsReoptimizing(false);
    }
  }, [isReoptimizing, trip.id, selectedDay, currentItinerary, reoptimizeTrip, t]);

  // Extract structured days and waypoints
  const { mapDays, places, hotel, airport, daysOutput } = useMemo(() => {
    const mapDaysList: MapDayGroup[] = [];
    const allPlaces: PlaceItem[] = [];
    const daysOutputList: DayOutput[] = [];
    let hotelAnchor: { name: string; lat: number; lng: number } | undefined;
    let airportAnchor: { name: string; lat: number; lng: number } | undefined;

    if (Array.isArray(itinerary?.days)) {
      itinerary.days.forEach((day, dayIdx) => {
        const dayNumber = day.day ?? (dayIdx + 1);
        const dayPois: MapPoi[] = [];

        if (Array.isArray(day?.itinerary?.path)) {
          day.itinerary.path.forEach((scheduledPoi) => {
            const p = scheduledPoi?.poi;
            const lat =
              p?.location?.latitude ??
              (p as unknown as { lat?: number })?.lat ??
              (p as unknown as { latitude?: number })?.latitude;
            const lng =
              p?.location?.longitude ??
              (p as unknown as { lng?: number })?.lng ??
              (p as unknown as { longitude?: number })?.longitude;

            if (typeof lat === 'number' && !isNaN(lat) && typeof lng === 'number' && !isNaN(lng)) {
              const { start: aTime, end: dTime } = getScheduledPoiTimes(scheduledPoi);
              const poiItem: MapPoi = {
                id: p?.id,
                name: p?.name || t('workspace.waypoint_fallback'),
                lat,
                lng,
                category: p?.category,
                arrivalTime: aTime !== '--:--' ? aTime : undefined,
                departureTime: dTime !== '--:--' ? dTime : undefined,
                durationMins: p?.duration_mins,
                costEur: p?.cost_eur,
                transitFromPrevious: scheduledPoi.transit_from_previous,
              };
              dayPois.push(poiItem);

              allPlaces.push({
                id: p?.id,
                name: p?.name || t('workspace.waypoint_fallback'),
                lat,
                lng,
                category: p?.category,
                day: dayNumber,
                durationMins: p?.duration_mins,
                costEur: p?.cost_eur,
              });

              const catUpper = (p?.category || '').toUpperCase();
              const nameLower = (p?.name || '').toLowerCase();
              if ((catUpper === 'HOTEL' || nameLower.includes('hotel')) && !hotelAnchor) {
                hotelAnchor = { name: p?.name || t('workspace.hotel_base_camp'), lat, lng };
              }
              if ((catUpper === 'AIRPORT' || catUpper === 'FLIGHT' || nameLower.includes('airport')) && !airportAnchor) {
                airportAnchor = { name: p?.name || t('workspace.transit_airport'), lat, lng };
              }
            }
          });
        }

        mapDaysList.push({
          dayNumber,
          label: t('transit.day_upper', { day: dayNumber }),
          theme: (day as unknown as { theme?: string }).theme,
          pois: dayPois,
        });

        daysOutputList.push({
          day: dayNumber,
          date: day.date,
          theme: (day as unknown as { theme?: string }).theme,
          itinerary: day.itinerary as DayOutput['itinerary'],
          flight_info: day.flight_info as DayOutput['flight_info'],
        });
      });
    }

    if (!hotelAnchor) {
      const hInfo = (itinerary as unknown as { hotel?: { name?: string; location?: { latitude?: number; longitude?: number }; lat?: number; lng?: number } })?.hotel ||
        (itinerary as unknown as { travel_constraints?: { hotel?: { name?: string; location?: { latitude?: number; longitude?: number }; lat?: number; lng?: number } } })?.travel_constraints?.hotel;
      if (hInfo) {
        const lat = hInfo.lat ?? hInfo.location?.latitude;
        const lng = hInfo.lng ?? hInfo.location?.longitude;
        if (typeof lat === 'number' && typeof lng === 'number') {
          hotelAnchor = { name: hInfo.name || t('workspace.hotel_base_camp'), lat, lng };
        }
      }
    }
    if (!airportAnchor) {
      const aInfo = (itinerary as unknown as { airport?: { name?: string; location?: { latitude?: number; longitude?: number }; lat?: number; lng?: number } })?.airport;
      if (aInfo) {
        const lat = aInfo.lat ?? aInfo.location?.latitude;
        const lng = aInfo.lng ?? aInfo.location?.longitude;
        if (typeof lat === 'number' && typeof lng === 'number') {
          airportAnchor = { name: aInfo.name || t('workspace.transit_airport'), lat, lng };
        }
      }
    }

    return {
      mapDays: mapDaysList,
      places: allPlaces,
      hotel: hotelAnchor,
      airport: airportAnchor,
      daysOutput: daysOutputList,
    };
  }, [itinerary, t]);

  const [resolvedAirportAnchor, setResolvedAirportAnchor] = useState<{ name: string; lat: number; lng: number } | undefined>(undefined);

  useEffect(() => {
    if (airport) {
      return;
    }
    const tc = (itinerary as unknown as { travel_constraints?: { destination_iata?: string } })?.travel_constraints;
    const q = tc?.destination_iata || trip.destination;
    if (!q) return;
    let cancelled = false;
    apiFetch<Array<{ display_airport?: string; airport_name?: string; airport_iata?: string; latitude?: number; longitude?: number }>>(
      `/locations/search?q=${encodeURIComponent(q)}&limit=1`
    )
      .then((rows) => {
        if (cancelled || !Array.isArray(rows) || rows.length === 0) return;
        const first = rows[0];
        if (typeof first.latitude === 'number' && typeof first.longitude === 'number') {
          setResolvedAirportAnchor({
            name: first.display_airport || first.airport_name || translate('workspace.airport_name_fallback', { query: q }),
            lat: first.latitude,
            lng: first.longitude,
          });
        }
      })
      .catch(() => {
        // ignore airport lookup errors
      });
    return () => {
      cancelled = true;
    };
  }, [airport, itinerary, trip.destination]);

  const effectiveAirport = airport || resolvedAirportAnchor;

  const handlePlaceClick = useCallback((place: PlaceItem) => {
    shouldFocusInspectedPoiRef.current = true;
    setHasMapBeenActive(true);
    setFocusedPlace({
      ...place,
      timestamp: Date.now(),
    });
    if (place.day) {
      setSelectedDay(place.day);
    }
    // Always show POI details on the right when a POI is clicked
    if (place.id || place.name) {
      const pid = place.id || place.name || 'waypoint';
      const fallback = {
        id: place.id,
        name: place.name,
        lat: place.lat,
        lng: place.lng,
        category: place.category,
        duration_mins: place.durationMins,
        cost_eur: place.costEur,
        description: place.description,
        rating: place.rating ?? null,
        source: place.source,
        match_type: place.matchType,
        address: place.address ?? null,
        hours: place.hours ?? null,
        hours_summary: place.hoursSummary ?? null,
        scoring: {
          rating: place.rating ?? undefined,
          reviews: place.reviewCount ?? undefined,
        },
      };
      setInspectedPoiId(pid);
      setInspectedPoiFallback(fallback);
      setRenderedPoi({ id: pid, fallback });
    }
  }, []);

  const handleSelectDay = useCallback((day: number | 'all') => {
    setSelectedDay(day);
    setFocusedPlace((prev) => (prev?.day && prev.day !== day ? null : prev));
    setActiveTransitLine(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('paladio:clear-directions-route'));
      window.dispatchEvent(new CustomEvent('paladio:clear-transit-line'));
    }
  }, []);

  const handleTransitModeChange = useCallback(
    (nextMode: 'simple' | 'detailed') => {
      setTransitMode(nextMode);
      if (nextMode === 'detailed' && selectedDay === 'all') {
        const firstDay = daysOutput[0]?.day ?? 1;
        setSelectedDay(firstDay);
      }
    },
    [selectedDay, daysOutput]
  );

  const handleToggleTransitMode = useCallback(() => {
    handleTransitModeChange(transitMode === 'simple' ? 'detailed' : 'simple');
  }, [transitMode, handleTransitModeChange]);

  const isInspectorOpen = Boolean(inspectedPoiId);

  const handleInspectPoi = useCallback(
    (id: string, fallbackData?: Partial<PoiDetail>, options?: { focusMap?: boolean }) => {
      const shouldFocus = options?.focusMap !== false;
      shouldFocusInspectedPoiRef.current = shouldFocus;
      setInspectedPoiId(id);
      setInspectedPoiFallback(fallbackData || null);
      setRenderedPoi({ id, fallback: fallbackData || null });
      setIsSidebarOpen(!isMobile);

      if (!shouldFocus) {
        return;
      }

      setHasMapBeenActive(true);
      const lat = fallbackData?.lat ?? (fallbackData as unknown as { location?: { latitude?: number } })?.location?.latitude;
      const lng = fallbackData?.lng ?? (fallbackData as unknown as { location?: { longitude?: number } })?.location?.longitude;
      if (typeof lat === 'number' && typeof lng === 'number' && !isNaN(lat) && !isNaN(lng)) {
        setFocusedPlace({
          id,
          name: fallbackData?.name || id,
          lat,
          lng,
          category: (fallbackData?.category as string) || 'attraction',
          durationMins: fallbackData?.duration_mins,
          costEur: fallbackData?.cost_eur,
          timestamp: Date.now(),
        });
      }
    },
    [isMobile]
  );

  // Check for deep-linked POI inspection via query parameters
  const deepLinkPoi = searchParams?.get('poi');
  const deepLinkName = searchParams?.get('name');
  const deepLinkLat = searchParams?.get('lat');
  const deepLinkLng = searchParams?.get('lng');
  const deepLinkHandledRef = useRef<string | null>(null);

  useEffect(() => {
    const targetKey = deepLinkPoi || deepLinkName;
    if (!targetKey || deepLinkHandledRef.current === targetKey) return;

    const targetLower = targetKey.trim().toLowerCase();
    const nameLower = (deepLinkName || '').trim().toLowerCase();

    // Try finding in parsed places
    const matchedPlace = places.find((p) => {
      const pId = (p.id || '').toLowerCase();
      const pName = (p.name || '').trim().toLowerCase();
      return (
        (deepLinkPoi && pId === deepLinkPoi.toLowerCase()) ||
        pName === targetLower ||
        (nameLower && pName === nameLower)
      );
    });

    if (matchedPlace) {
      deepLinkHandledRef.current = targetKey;
      queueMicrotask(() => {
        handlePlaceClick(matchedPlace);
      });
    } else if (trip) {
      // If not in standard places array or trip has no waypoints yet, inspect directly
      deepLinkHandledRef.current = targetKey;
      const parsedLat = deepLinkLat ? parseFloat(deepLinkLat) : undefined;
      const parsedLng = deepLinkLng ? parseFloat(deepLinkLng) : undefined;
      const hasCoords = typeof parsedLat === 'number' && typeof parsedLng === 'number' && !isNaN(parsedLat) && !isNaN(parsedLng);
      queueMicrotask(() => {
        handleInspectPoi(deepLinkPoi || deepLinkName || 'waypoint', {
          id: deepLinkPoi || undefined,
          name: deepLinkName || deepLinkPoi || translate('workspace.waypoint_fallback'),
          lat: hasCoords ? parsedLat : undefined,
          lng: hasCoords ? parsedLng : undefined,
        });
      });
    }
  }, [deepLinkPoi, deepLinkName, deepLinkLat, deepLinkLng, places, trip, handlePlaceClick, handleInspectPoi]);

  const scheduledPoiDay = useMemo(() => {
    if (!inspectedPoiId && !inspectedPoiFallback?.name) return null;
    const idToMatch = (inspectedPoiId || '').toLowerCase();
    const nameToMatch = (inspectedPoiFallback?.name || '').toLowerCase();

    for (const d of daysOutput) {
      const path = d.itinerary?.path || [];
      const found = path.some((step) => {
        const stepId = (step.poi?.id || '').toLowerCase();
        const stepName = (step.poi?.name || '').toLowerCase();
        return (
          (stepId && idToMatch && stepId === idToMatch) ||
          (stepName && nameToMatch && stepName === nameToMatch) ||
          (stepName && idToMatch && stepName === idToMatch)
        );
      });
      if (found) return d.day;
    }
    return null;
  }, [inspectedPoiId, inspectedPoiFallback?.name, daysOutput]);

  const handleCloseInspect = useCallback(() => {
    setInspectedPoiId(null);
    setInspectedPoiFallback(null);
  }, []);

  const handleClearFocus = useCallback(() => {
    setFocusedPlace(null);
    setInspectedPoiId(null);
    setInspectedPoiFallback(null);
  }, []);

  useEffect(() => {
    const handleSwitchToRoute = () => {
      isDraggingPoiRef.current = true;
      setIsDraggingPoi(true);
      setIsSidebarOpen(true);
      if (isMobile) {
        setInspectedPoiId(null);
        setInspectedPoiFallback(null);
      }
    };
    const handleDragStart = (e: DragEvent) => {
      const target = e.target as HTMLElement | null;
      const win =
        typeof window !== 'undefined'
          ? (window as unknown as { __paladioActivePoi?: unknown; __paladioActiveSearchPoi?: unknown })
          : null;
      if (
        win?.__paladioActivePoi ||
        win?.__paladioActiveSearchPoi ||
        target?.closest?.('[data-paladio-draggable-poi], [data-testid^="poi-card-"], [data-testid^="collection-item-"]')
      ) {
        isDraggingPoiRef.current = true;
        setIsDraggingPoi(true);
      }
    };
    const handleDragEnd = () => {
      isDraggingPoiRef.current = false;
      setIsDraggingPoi(false);
    };
    const handleShowTransitLine = (e: Event) => {
      const customEvent = e as CustomEvent<ActiveTransitLineData>;
      if (customEvent.detail) {
        setActiveTransitLine(customEvent.detail);
      }
    };
    const handleClearTransitLine = () => {
      setActiveTransitLine(null);
    };
    const handlePoiDeleted = (e: Event) => {
      const customEvent = e as CustomEvent<{ id: string }>;
      if (customEvent.detail?.id) {
        const deletedId = customEvent.detail.id;
        setInspectedPoiId((prev) => (prev === deletedId ? null : prev));
        setInspectedPoiFallback((prev) => (prev?.id === deletedId ? null : prev));
        setRenderedPoi((prev) => (prev?.id === deletedId ? null : prev));
      }
    };

    const handleInspectPoiEvent = (e: Event) => {
      const customEvent = e as CustomEvent<{ id: string; fallbackData?: Partial<PoiDetail> }>;
      if (customEvent.detail?.id) {
        handleInspectPoi(customEvent.detail.id, customEvent.detail.fallbackData);
      }
    };

    window.addEventListener('paladio:switch-to-route', handleSwitchToRoute);
    window.addEventListener('dragstart', handleDragStart, true);
    window.addEventListener('dragend', handleDragEnd, true);
    window.addEventListener('paladio:drag-ended', handleDragEnd, true);
    window.addEventListener('paladio:show-transit-line', handleShowTransitLine);
    window.addEventListener('paladio:clear-transit-line', handleClearTransitLine);
    window.addEventListener('paladio:inspect-poi', handleInspectPoiEvent);
    window.addEventListener('paladio:poi-deleted', handlePoiDeleted);
    return () => {
      window.removeEventListener('paladio:switch-to-route', handleSwitchToRoute);
      window.removeEventListener('dragstart', handleDragStart, true);
      window.removeEventListener('dragend', handleDragEnd, true);
      window.removeEventListener('paladio:drag-ended', handleDragEnd, true);
      window.removeEventListener('paladio:show-transit-line', handleShowTransitLine);
      window.removeEventListener('paladio:clear-transit-line', handleClearTransitLine);
      window.removeEventListener('paladio:inspect-poi', handleInspectPoiEvent);
      window.removeEventListener('paladio:poi-deleted', handlePoiDeleted);
    };
  }, [handleInspectPoi, isMobile]);

  const handleFocusFromDrawer = useCallback(
    (poi: { id?: string; lat: number; lng: number; name: string; category: string; durationMins?: number; costEur?: number }) => {
      handlePlaceClick({
        id: poi.id || inspectedPoiId || undefined,
        name: poi.name,
        lat: poi.lat,
        lng: poi.lng,
        category: poi.category,
        durationMins: poi.durationMins,
        costEur: poi.costEur,
      });
    },
    [handlePlaceClick, inspectedPoiId]
  );

  const handlePoiLoaded = useCallback((loadedPoi: PoiDetail) => {
    if (!shouldFocusInspectedPoiRef.current) return;
    if (
      typeof loadedPoi.lat === 'number' &&
      typeof loadedPoi.lng === 'number' &&
      !isNaN(loadedPoi.lat) &&
      !isNaN(loadedPoi.lng) &&
      !(loadedPoi.lat === 0 && loadedPoi.lng === 0)
    ) {
      setFocusedPlace((prev) => {
        if (
          prev &&
          Math.abs(prev.lat - loadedPoi.lat) < 0.0001 &&
          Math.abs(prev.lng - loadedPoi.lng) < 0.0001
        ) {
          return prev;
        }
        return {
          id: loadedPoi.id,
          name: loadedPoi.name,
          lat: loadedPoi.lat,
          lng: loadedPoi.lng,
          category: (loadedPoi.category as string) || 'attraction',
          durationMins: loadedPoi.duration_mins,
          costEur: loadedPoi.cost_eur,
          timestamp: Date.now(),
        };
      });
    }
  }, []);

  const handleAddPoiToDay = useCallback(
    (dayNum: number, poi: PoiDetail) => {
      if (!currentItinerary) return;
      const cloned: RouteItineraryData = JSON.parse(JSON.stringify(currentItinerary));
      if (!Array.isArray(cloned.days)) cloned.days = [];
      let targetDay = cloned.days.find((d) => (d.day ?? 1) === dayNum);
      if (!targetDay) {
        targetDay = { day: dayNum, itinerary: { path: [] } };
        cloned.days.push(targetDay);
      }
      if (!targetDay.itinerary) targetDay.itinerary = { path: [] };
      if (!Array.isArray(targetDay.itinerary.path)) targetDay.itinerary.path = [];

      const newStop = {
        poi: {
          id: poi.id,
          name: poi.name,
          city: poi.city || trip.destination,
          category: poi.category,
          location: { latitude: poi.lat, longitude: poi.lng },
          duration_mins: poi.duration_mins || 60,
          cost_eur: poi.cost_eur || 0,
        },
        scheduled_start: '10:00',
        scheduled_end: '11:00',
      };
      const pathArr = targetDay.itinerary.path;
      const lastPoi = pathArr[pathArr.length - 1]?.poi;
      const lastCat = (lastPoi?.category || '').toUpperCase();
      const lastName = (lastPoi?.name || '').toLowerCase();
      const insertIdx =
        pathArr.length >= 2 && (lastCat === 'HOTEL' || lastName.includes('hotel'))
          ? pathArr.length - 1
          : pathArr.length;
      pathArr.splice(insertIdx, 0, newStop);
      autoFillDayItineraryHours(pathArr);
      setCurrentItinerary(cloned);
      if (trip.id) {
        updateTrip(trip.id, { itinerary_data: cloned as unknown as Record<string, unknown> });
      }
      void hydrateDayTransitIndices(cloned, dayNum, [insertIdx, insertIdx + 1], trip.destination || '', trip.id).then(
        (hydrated) => {
          if (!hydrated) return;
          const dayObj = hydrated.days?.find((d) => (d.day ?? 1) === dayNum);
          if (dayObj?.itinerary?.path) autoFillDayItineraryHours(dayObj.itinerary.path);
          setCurrentItinerary(hydrated);
          if (trip.id) {
            updateTrip(trip.id, { itinerary_data: hydrated as unknown as Record<string, unknown> });
          }
        }
      );
    },
    [currentItinerary, trip.destination, trip.id, updateTrip]
  );

  const photos = itinerary?.photos || [];

  const handlePhotosChange = useCallback(
    (updatedPhotos: Array<string | TripPhotoItem>) => {
      const cloned = currentItinerary
        ? { ...currentItinerary, photos: updatedPhotos }
        : { photos: updatedPhotos };
      setCurrentItinerary(cloned as RouteItineraryData);
      if (onTripUpdated) {
        onTripUpdated();
      }
    },
    [currentItinerary, onTripUpdated]
  );

  const handleUpdatePoi = useCallback(
    (updatedPoi: PoiDetail) => {
      if (!currentItinerary || !updatedPoi?.id) return;
      const cloned: RouteItineraryData = JSON.parse(JSON.stringify(currentItinerary));
      let changed = false;

      if (Array.isArray(cloned.days)) {
        for (const day of cloned.days) {
          if (Array.isArray(day.itinerary?.path)) {
            for (const stop of day.itinerary.path) {
              if (stop.poi && (stop.poi.id === updatedPoi.id || stop.poi.name === updatedPoi.name)) {
                stop.poi.name = updatedPoi.name;
                stop.poi.category = updatedPoi.category;
                if (updatedPoi.duration_mins) stop.poi.duration_mins = updatedPoi.duration_mins;
                if (typeof updatedPoi.cost_eur === 'number') stop.poi.cost_eur = updatedPoi.cost_eur;
                if (updatedPoi.photos && updatedPoi.photos.length > 0) {
                  stop.poi.photo_url = updatedPoi.photos[0].url;
                } else if (updatedPoi.photos && updatedPoi.photos.length === 0) {
                  delete stop.poi.photo_url;
                }
                changed = true;
              }
            }
          }
        }
      }

      if (changed) {
        setCurrentItinerary(cloned);
        if (trip.id) {
          updateTrip(trip.id, { itinerary_data: cloned as unknown as Record<string, unknown> });
        }
      }
    },
    [currentItinerary, trip.id, updateTrip]
  );

  return (
    <>
      <div
        className="trip-workspace-screen"
        style={{
        position: 'fixed',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        background: 'var(--color-bg-main)',
        color: 'var(--color-text-main)',
      }}
    >
      {/* Top Header with Navigation Tabs */}
      <TripWorkspaceHeader
        tripId={trip.id}
        destination={trip.destination}
        startDate={trip.start_date}
        endDate={trip.end_date}
        itineraryData={trip.itinerary_data}
        activeTab={activeTab}
        onTabChange={handleTabChange}
      />

      {/* Main Workspace Body */}
      <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
        {/* Tab 1: Plan (Full-bleed 3-panel map workspace).
            Kept mounted for the slide transition, so it must be inert while hidden:
            descendants re-enable pointer events and would otherwise swallow clicks
            (and focus) on whichever tab is actually visible underneath. */}
        <div
          className="paladio-drawer-panel"
          inert={activeTab !== 'plan' ? true : undefined}
          style={{
            position: 'absolute',
            inset: 0,
            visibility: activeTab === 'plan' ? 'visible' : 'hidden',
            pointerEvents: activeTab === 'plan' ? 'auto' : 'none',
            opacity: activeTab === 'plan' ? 1 : 0,
            transform: activeTab === 'plan' ? 'translateY(0) scale(1)' : 'translateY(8px) scale(0.996)',
            transition:
              'opacity var(--transition-snappy), transform var(--transition-snappy)',
            willChange: 'opacity, transform',
          }}
        >
          {/* Background Interactive Map */}
          {hasMapBeenActive && (
            <TripMapLoader
              days={mapDays}
              hotel={hotel}
              airport={effectiveAirport}
              activeDay={selectedDay}
              onDayChange={handleSelectDay}
              focusedPlace={focusedPlace}
              onClearFocus={handleClearFocus}
              categoryFilter={sidebarTab === 'route' && !isDraggingPoi && !spatialCircle ? null : categoryFilter}
              onCategoryFilterChange={handleCategoryFilterChange}
              transitMode={transitMode}
              categoryPois={sidebarTab === 'route' && !isDraggingPoi && !spatialCircle ? [] : categoryPois}
              isSidebarOpen={isSidebarOpen}
              sidebarTab={sidebarTab}
              destinationCity={trip.destination}
              activeTransitLine={activeTransitLine}
              onClearTransitLine={() => setActiveTransitLine(null)}
              activeMapPickField={activeMapPickField}
              onCancelMapPick={() => setActiveMapPickField(null)}
              spatialCircle={spatialCircle}
              onSpatialCircleChange={handleSetSpatialCircle}
              isDroppingWaypoint={isDroppingWaypoint}
              onCancelDropWaypoint={() => setIsDroppingWaypoint(false)}
              onClearSpatialCircle={handleClearSpatialCircle}
              onInspectPoi={handleInspectPoi}
              onSelectCategoryPoi={(poi) =>
                handlePlaceClick({
                  id: poi.id,
                  name: poi.name,
                  lat: poi.lat,
                  lng: poi.lng,
                  category: poi.category,
                  durationMins: poi.durationMins,
                  costEur: poi.costEur,
                  description: poi.description,
                })
              }
            />
          )}

          {/* Unified Floating Tactical Command Panel */}
          <TripUnifiedSidebar
            isOpen={isSidebarOpen}
            isInspectorOpen={isInspectorOpen}
            onToggle={handleToggleSidebar}
            tripId={trip.id}
            tripStartDate={trip.start_date}
            tripEndDate={trip.end_date}
            destinationCity={trip.destination}
            days={daysOutput}
            selectedDay={selectedDay}
            onSelectDay={handleSelectDay}
            itinerary={itinerary as OptimizationResult}
            onItineraryUpdate={handleItineraryUpdate}
            categoryFilter={sidebarTab === 'route' && !isDraggingPoi && !spatialCircle ? null : categoryFilter}
            onCategoryFilterChange={handleCategoryFilterChange}
            transitMode={transitMode}
            onTransitModeChange={handleTransitModeChange}
            places={places}
            onPlaceClick={handlePlaceClick}
            onCategoryPoisChange={handleCategoryPoisChange}
            hotelAnchor={hotel}
            airportAnchor={effectiveAirport}
            onInspectPoi={handleInspectPoi}
            inspectedPoiId={inspectedPoiId}
            onCloseInspect={handleCloseInspect}
            onAddToDay={handleAddPoiToDay}
            onAddDay={handleAddDay}
            onRemoveDay={handleRemoveDay}
            onReorderDays={handleReorderDays}
            onRenameDay={handleRenameDay}
            onFocusFromInspector={handleFocusFromDrawer}
            availableDays={daysOutput.map((d) => d.day)}
            initialDay={typeof selectedDay === 'number' ? selectedDay : 1}
            sidebarTab={sidebarTab}
            onTabChange={handleSidebarTabChange}
            isEditMode={isEditMode}
            onToggleEditMode={handleToggleEditMode}
            onReoptimizeDay={handleReoptimizeDay}
            isReoptimizing={isReoptimizing}
            onToggleTransitMode={handleToggleTransitMode}
            activeMapPickField={activeMapPickField}
            onStartMapPick={(field) => setActiveMapPickField(field)}
            onCancelMapPick={() => setActiveMapPickField(null)}
            spatialCircle={spatialCircle}
            onSpatialCircleChange={handleSetSpatialCircle}
            isDroppingWaypoint={isDroppingWaypoint}
            onToggleDropWaypoint={handleToggleDropWaypoint}
            onClearSpatialCircle={handleClearSpatialCircle}
            uiContext={agentUiContext}
            onTripUpdated={onTripUpdated}
          />

          {/* Radiating Speed Dial Actions Button docked next to left panel bottom */}
          <TripSpeedDial
            dockSide="left"
            isPanelOpen={isSidebarOpen}
            panelWidth={
              sidebarTab === 'route'
                ? 'min(380px, calc(100vw - 32px))'
                : 'min(520px, calc(100vw - 32px))'
            }
            isEditMode={isEditMode}
            onToggleEditMode={handleToggleEditMode}
            onReoptimizeDay={handleReoptimizeDay}
            isReoptimizing={isReoptimizing}
            transitMode={transitMode}
            onToggleTransitMode={handleToggleTransitMode}
            selectedDay={selectedDay}
            isDroppingWaypoint={isDroppingWaypoint}
            onToggleDropWaypoint={handleToggleDropWaypoint}
            spatialCircle={spatialCircle}
            onClearSpatialCircle={handleClearSpatialCircle}
          />

          {/* Right Floating POI Details Drawer with External Arrow Tab */}
          {renderedPoi && (
            <div
              className={`paladio-drawer-panel ${styles.inspectorDrawer}`}
              data-open={isInspectorOpen}
              data-sidebar-open={isSidebarOpen}
              style={{
                position: 'absolute',
                top: '16px',
                right: '16px',
                bottom: '16px',
                width: 'min(380px, calc(100vw - 32px))',
                zIndex: 1040,
                display: 'flex',
                alignItems: 'flex-start',
                pointerEvents: 'none',
                transition: 'transform var(--transition-gentle)',
              }}
            >
              {/* External Arrow Tab on the left to Close or Open POI Details */}
              <button
                type="button"
                data-testid={isInspectorOpen ? 'poi-inspector-close-arrow' : 'poi-inspector-reopen-arrow'}
                onClick={
                  isInspectorOpen
                    ? handleCloseInspect
                    : () => {
                        setInspectedPoiId(renderedPoi.id);
                        setInspectedPoiFallback(renderedPoi.fallback || null);
                      }
                }
                aria-label={isInspectorOpen ? t('workspace.close_poi_details_aria') : t('workspace.reopen_poi_details_aria')}
                className={styles.inspectorArrow}
                style={{
                  pointerEvents: 'auto',
                  alignSelf: 'flex-start',
                  marginTop: '16px',
                  marginRight: '-1px',
                  borderRadius: '10px 0 0 10px',
                  background: 'var(--color-surface-card, #FFFFFF)',
                  border: '1px solid var(--color-border)',
                  borderRight: 'none',
                  boxShadow: '-4px 4px 14px rgba(0, 0, 0, 0.08)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  color: isInspectorOpen ? 'var(--color-text-secondary)' : 'var(--color-accent-primary)',
                  transition: 'color var(--transition-fast), background-color var(--transition-fast)',
                  zIndex: 1050,
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.color = 'var(--color-accent-primary)';
                  e.currentTarget.style.background = 'var(--color-surface-raised)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.color = isInspectorOpen ? 'var(--color-text-secondary)' : 'var(--color-accent-primary)';
                  e.currentTarget.style.background = 'var(--color-surface-card)';
                }}
              >
                {isInspectorOpen ? <ChevronRightIcon size={16} /> : <ChevronLeftIcon size={16} />}
              </button>

              <aside
                data-testid="trip-poi-inspector-drawer"
                style={{
                  pointerEvents: isInspectorOpen ? 'auto' : 'none',
                  flex: '1 1 auto',
                  minWidth: 0,
                  maxHeight: '100%',
                  background: 'var(--color-surface-card, #FFFFFF)',
                  borderRadius: '24px',
                  border: '1px solid var(--color-border)',
                  boxShadow: '0 20px 45px -10px rgba(15, 76, 92, 0.15), 0 0 1px 1px rgba(0, 0, 0, 0.05)',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                }}
              >
                <PoiDetailView
                  key={`poi-detail-${renderedPoi.id || renderedPoi.fallback?.id || renderedPoi.fallback?.name || 'none'}`}
                  poiId={renderedPoi.id}
                  fallbackPoi={renderedPoi.fallback}
                  tripId={trip.id}
                  city={trip.destination}
                  onClose={handleCloseInspect}
                  onAddToDay={handleAddPoiToDay}
                  onFocusOnMap={handleFocusFromDrawer}
                  onPoiLoaded={handlePoiLoaded}
                  availableDays={daysOutput.map((d) => d.day)}
                  initialDay={typeof selectedDay === 'number' ? selectedDay : 1}
                  selectedDay={selectedDay}
                  tripStartDate={trip.start_date}
                  scheduledDay={scheduledPoiDay}
                  activeTransitLine={activeTransitLine}
                  onSelectTransitLine={setActiveTransitLine}
                  onUpdatePoi={handleUpdatePoi}
                  onDragStartPoi={() => {
                    if (!isSidebarOpen) {
                      setIsSidebarOpen(true);
                      if (isMobile) setInspectedPoiId(null);
                    }
                    window.dispatchEvent(new CustomEvent('paladio:switch-to-route'));
                  }}
                />
              </aside>
            </div>
          )}
        </div>

        {/* Tab 2: Wallet */}
        {activeTab === 'wallet' && (
          <div key="wallet" className="animate-tab-pane" style={{ height: '100%', overflowY: 'auto' }}>
            <TripWalletView tripId={trip.id || ''} itinerary={itinerary} />
          </div>
        )}

        {/* Tab 3: Costs */}
        {activeTab === 'costs' && (
          <div key="costs" className="animate-tab-pane" style={{ height: '100%', overflowY: 'auto' }}>
            <TripCostsView trip={trip} itinerary={itinerary} onTripUpdated={onTripUpdated} />
          </div>
        )}

        {/* Tab 4: Photos */}
        {activeTab === 'photos' && (
          <div key="photos" className="animate-tab-pane" style={{ height: '100%', overflowY: 'auto' }}>
            <TripPhotosView
              tripId={trip.id}
              photos={photos}
              onPhotosChange={handlePhotosChange}
            />
          </div>
        )}

        {/* Tab 5: Configuration */}
        {activeTab === 'config' && (
          <div key="config" className="animate-tab-pane" style={{ height: '100%', overflowY: 'auto' }}>
            <TripConfigView trip={trip} itinerary={itinerary} onTripUpdated={onTripUpdated} />
          </div>
        )}
      </div>

      {/* Pre-rendered 1x1 transparent image for suppressing native browser drag ghost/file icons */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        id="paladio-blank-drag-pixel"
        src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
        alt=""
        width={1}
        height={1}
        style={{
          position: 'fixed',
          left: -9999,
          top: -9999,
          width: 1,
          height: 1,
          opacity: 0.01,
          pointerEvents: 'none',
        }}
      />
      </div>

      {/* Full Expedition Printable Dossier for Print & PDF Download */}
      <TripPrintDossier trip={trip} />
    </>
  );
}
