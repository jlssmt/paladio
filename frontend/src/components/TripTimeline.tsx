"use client";

import React from 'react';
import { useTranslation } from '@/hooks/useTranslation';

import { OptimizationResult, DayOutput, ScheduledPoi } from '../types/domain';
import { apiFetch } from '../utils/api';
import { notify } from '../utils/notify';
import { getScheduledPoiTimes } from '../utils/date';
import { getHotelDisplayPath, getHotelStayLabels, getHotelStopTime } from '../utils/hotelTimeline';
import { PoiCategoryBadge } from './PoiCategoryBadge';
import { TransitLegView, TransitRecommendationCard } from './TransitLegView';
import { Spinner, LightningIcon, InfoIcon } from './icons';

interface TripTimelineProps {
  itinerary: OptimizationResult | null;
  tripId?: string;
  onItineraryUpdate?: (updated: OptimizationResult) => void;
  selectedDay?: number | 'all';
  onInspectPoi?: (id: string, fallbackData?: any) => void;
}

export function TripTimeline({
  itinerary,
  tripId,
  onItineraryUpdate,
  selectedDay,
  onInspectPoi,
}: TripTimelineProps) {
  const { t } = useTranslation();
  const [upgradedItinerary, setUpgradedItinerary] = React.useState<OptimizationResult | null>(null);
  const [upgrading, setUpgrading] = React.useState(false);
  const [upgraded, setUpgraded] = React.useState(false);
  const [gtfsStatus, setGtfsStatus] = React.useState<string | null>(null);
  const [isTooltipOpen, setIsTooltipOpen] = React.useState(false);

  const currentItinerary = upgradedItinerary || itinerary;

  const days: DayOutput[] = React.useMemo(() => {
    if (!currentItinerary) return [];
    return currentItinerary.days || [];
  }, [currentItinerary]);

  // Filter days based on selectedDay: if 'all' or undefined, show all days; otherwise show only the selected day
  const displayedDays: DayOutput[] = React.useMemo(() => {
    if (selectedDay === undefined || selectedDay === 'all') {
      return days;
    }
    return days.filter((d) => d.day === selectedDay);
  }, [days, selectedDay]);

  // Extract destination city from itinerary constraints or first POI
  const destinationCity = React.useMemo(() => {
    if (currentItinerary?.travel_constraints?.destination_city) {
      return currentItinerary.travel_constraints.destination_city;
    }
    for (const d of days) {
      const p = d.itinerary?.path?.find((item) => item.poi?.city);
      if (p && p.poi?.city) return p.poi.city;
    }
    return '';
  }, [currentItinerary, days]);

  // Query GTFS transit status and poll until READY
  React.useEffect(() => {
    let isMounted = true;
    let intervalId: NodeJS.Timeout | null = null;

    const fetchStatus = async () => {
      try {
        let endpoint = '';
        if (tripId) {
          endpoint = `/trips/${tripId}/transit-status`;
        } else if (destinationCity) {
          endpoint = `/trips/transit-status?city=${encodeURIComponent(destinationCity)}`;
        } else {
          return;
        }

        const data = await apiFetch<{
          city: string;
          gtfs_status: string;
          is_ready: boolean;
        }>(endpoint);

        if (isMounted && data) {
          setGtfsStatus(data.gtfs_status);
          if (data.is_ready && intervalId) {
            clearInterval(intervalId);
          }
        }
      } catch (err) {
        // Silently capture status fetch error
      }
    };

    fetchStatus();
    intervalId = setInterval(fetchStatus, 5000);

    return () => {
      isMounted = false;
      if (intervalId) clearInterval(intervalId);
    };
  }, [tripId, destinationCity]);

  const isGtfsReady = gtfsStatus === 'READY';

  // Check if any leg currently has estimated public transit
  const hasEstimatedTransit = React.useMemo(() => {
    return days.some((d) =>
      d.itinerary?.path?.some(
        (p) =>
          p.transit_from_previous &&
          p.transit_from_previous.mode === 'transit' &&
          (p.transit_from_previous.cost_is_estimated ||
            p.transit_from_previous.price_source === 'fallback_estimate' ||
            p.transit_from_previous.price_source === 'regional_benchmark_estimate' ||
            p.transit_from_previous.price_source === 'estimated_city_transit_fare' ||
            p.transit_from_previous.steps?.some((s) => s.transit_line === 'Transit'))
      )
    );
  }, [days]);

  // Check if already upgraded to hide the button permanently across refreshes/page changes
  const isAlreadyUpgraded = React.useMemo(() => {
    if (upgraded || currentItinerary?.is_upgraded || currentItinerary?.metadata?.transit_upgraded) {
      return true;
    }
    if (typeof window !== 'undefined') {
      if (tripId && sessionStorage.getItem(`paladio_trip_upgraded_${tripId}`) === 'true') {
        return true;
      }
      if (destinationCity && sessionStorage.getItem(`paladio_trip_upgraded_${destinationCity.toLowerCase()}`) === 'true') {
        return true;
      }
    }
    return false;
  }, [upgraded, currentItinerary, tripId, destinationCity]);

  // Check if any day or leg contains public transit legs
  const hasPublicTransit = React.useMemo(() => {
    return days.some((d) =>
      Boolean(d.itinerary?.transit_recommendation) ||
      d.itinerary?.path?.some((p) => {
        const t = p.transit_from_previous;
        return Boolean(t && (t.mode === 'transit' || (t.cost_eur && t.cost_eur > 0)));
      })
    );
  }, [days]);

  const showUpgradeToolbar = !isAlreadyUpgraded && hasPublicTransit && (hasEstimatedTransit || isGtfsReady);

  const handleUpgrade = async () => {
    if (upgrading || !isGtfsReady) return;
    setUpgrading(true);

    try {
      if (tripId) {
        const data = await apiFetch<{
          status: string;
          trip_id: string;
          itinerary_data: OptimizationResult;
        }>(`/trips/${tripId}/upgrade-transit`, {
          method: 'POST',
        });
        if (data && data.itinerary_data) {
          setUpgradedItinerary(data.itinerary_data);
          if (typeof window !== 'undefined') {
            try {
              sessionStorage.setItem(`paladio_trip_upgraded_${tripId}`, 'true');
              if (destinationCity) {
                sessionStorage.setItem(`paladio_trip_upgraded_${destinationCity.toLowerCase()}`, 'true');
              }
            } catch {
              // ignore
            }
          }
          if (onItineraryUpdate) {
            onItineraryUpdate(data.itinerary_data);
          }
        }
      } else if (currentItinerary) {
        const updated: OptimizationResult = {
          ...currentItinerary,
          is_upgraded: true,
          metadata: {
            ...(currentItinerary.metadata || {
              engine: 'paladio_core_cpp20',
              version: '2.0.0',
              nodes_evaluated: 0,
            }),
            transit_upgraded: true,
          } as OptimizationResult['metadata'],
        };
        setUpgradedItinerary(updated);
        if (typeof window !== 'undefined') {
          try {
            if (destinationCity) {
              sessionStorage.setItem(`paladio_trip_upgraded_${destinationCity.toLowerCase()}`, 'true');
            }
          } catch {
            // ignore
          }
        }
        if (onItineraryUpdate) {
          onItineraryUpdate(updated);
        }
      }
      if (typeof window !== 'undefined') {
        try {
          if (tripId) sessionStorage.setItem(`paladio_trip_upgraded_${tripId}`, 'true');
          if (destinationCity) sessionStorage.setItem(`paladio_trip_upgraded_${destinationCity.toLowerCase()}`, 'true');
        } catch {
          // ignore
        }
      }
      notify.success(
        t('transit.upgraded_title'),
        t('transit.upgraded_desc')
      );
      setUpgraded(true);
    } catch (err) {
      console.error('Failed to upgrade transit:', err);
      notify.error(t('transit.upgrade_failed_title'), t('transit.upgrade_failed_desc'));
    } finally {
      setUpgrading(false);
    }
  };

  if (!currentItinerary || days.length === 0) {
    return <div style={{ padding: '1rem', color: 'var(--color-muted)' }}>{t('transit.no_route_data')}</div>;
  }

  const hotelStayLabels = getHotelStayLabels(currentItinerary, days, undefined, [], t);

  return (
    <div style={{ padding: '1rem' }}>
      {/* Discrete Toolbar Upgrade Action */}
      {showUpgradeToolbar && (
        <div
          data-testid="transit-upgrade-toolbar"
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            alignItems: 'center',
            gap: '0.75rem',
            marginBottom: '1rem',
            paddingBottom: '0.5rem',
            borderBottom: '1px solid var(--color-border)',
          }}
        >
          {/* Information Icon with hover tooltip */}
          <div
            className="relative inline-flex items-center"
            style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}
            onMouseEnter={() => setIsTooltipOpen(true)}
            onMouseLeave={() => setIsTooltipOpen(false)}
            onFocus={() => setIsTooltipOpen(true)}
            onBlur={() => setIsTooltipOpen(false)}
          >
            <div
              aria-label={t('transit.upgrade_info_aria')}
              role="button"
              tabIndex={0}
              data-testid="transit-info-icon"
              style={{
                width: '22px',
                height: '22px',
                borderRadius: '50%',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '12px',
                fontWeight: 'bold',
                cursor: 'pointer',
                background: isGtfsReady ? 'rgba(15, 76, 92, 0.12)' : 'var(--color-bg-main)',
                color: isGtfsReady ? 'var(--color-accent-primary)' : 'var(--color-text-muted)',
                border: isGtfsReady ? '1px solid var(--color-accent-teal-soft)' : '1px solid var(--color-border)',
                transition: 'all 0.2s ease',
              }}
            >
              <InfoIcon size={12} />
            </div>

            {/* Tooltip */}
            {isTooltipOpen && (
              <div
                role="tooltip"
                data-testid="transit-info-tooltip"
                className="font-mono"
                style={{
                  position: 'absolute',
                  top: '120%',
                  right: 0,
                  width: '280px',
                  padding: '0.65rem 0.85rem',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--color-surface-card)',
                  border: isGtfsReady ? '1px solid var(--color-accent-teal-soft)' : '1px solid var(--color-border)',
                  boxShadow: 'var(--shadow-lg)',
                  color: 'var(--color-text-primary)',
                  fontSize: '0.75rem',
                  lineHeight: '1.4',
                  zIndex: 50,
                  pointerEvents: 'none',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    fontWeight: 600,
                    marginBottom: '0.35rem',
                    color: isGtfsReady ? 'var(--color-accent-primary)' : 'var(--color-accent-warning)',
                    textTransform: 'uppercase',
                    fontSize: '0.7rem',
                    letterSpacing: '0.5px',
                  }}
                >
                  <span>{isGtfsReady ? t('transit.gtfs_ready_badge') : t('transit.gtfs_compiling_badge')}</span>
                </div>
                <div style={{ color: 'var(--color-text-muted)' }}>
                  {isGtfsReady
                    ? t('transit.gtfs_ready_tooltip')
                    : gtfsStatus === 'UNAVAILABLE'
                    ? t('transit.gtfs_unavailable_tooltip')
                    : t('transit.gtfs_compiling_tooltip')}
                </div>
              </div>
            )}
          </div>

          {/* Upgrade Button */}
          <button
            type="button"
            onClick={handleUpgrade}
            disabled={!isGtfsReady || upgrading}
            data-testid="upgrade-transit-btn"
            className="font-mono text-xs"
            style={{
              background: upgrading
                ? 'var(--color-surface-card)'
                : isGtfsReady
                ? 'var(--color-accent-primary)'
                : 'var(--color-surface-card)',
              color: upgrading
                ? 'var(--color-text-muted)'
                : isGtfsReady
                ? '#FFFFFF'
                : 'var(--color-text-muted)',
              border: upgrading
                ? '1px solid var(--color-border)'
                : isGtfsReady
                ? '1px solid var(--color-accent-primary)'
                : '1px solid var(--color-border)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.4rem 0.8rem',
              cursor: !isGtfsReady || upgrading ? 'not-allowed' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.5rem',
              transition: 'all 0.2s ease',
              opacity: upgrading ? 0.6 : isGtfsReady ? 1 : 0.7,
            }}
          >
            {upgrading ? (
              <>
                <Spinner size={14} color="var(--color-text-muted)" />
                <span>{t('transit.upgrading_btn')}</span>
              </>
            ) : (
              <>
                <LightningIcon size={14} color={isGtfsReady ? '#FFFFFF' : 'var(--color-text-muted)'} />
                <span>{t('transit.upgrade_btn')}</span>
              </>
            )}
          </button>
        </div>
      )}
      {displayedDays.map((dayObj: DayOutput, dayIdx: number) => {
        const path = dayObj.itinerary?.path || [];
        const displayPath = getHotelDisplayPath(path);
        const transitRec = dayObj.itinerary?.transit_recommendation;

        return (
          <div key={dayIdx} style={{ marginBottom: '2.5rem' }}>
            {/* Day Header */}
            <div style={{ margin: '1.5rem 0 0.75rem 0' }}>
              <h4
                className="font-display text-accent"
                style={{ fontSize: '1.2rem', letterSpacing: '1px' }}
              >
                {t('transit.day_upper', { day: dayObj.day })}{dayObj.theme ? ` — ${dayObj.theme}` : ''}
              </h4>
              {dayObj.anchor && (
                <span className="font-mono text-xs text-muted" style={{ display: 'block', marginTop: '0.2rem' }}>
                  {t('transit.day_anchor', { anchor: dayObj.anchor })}
                </span>
              )}
              {hotelStayLabels.get(dayObj.day)?.map((label) => (
                <div key={label} className="font-mono text-xs text-muted">{label}</div>
              ))}
            </div>

            {/* Daily Transit Pass Advisory Banner */}
            {transitRec && path.length > 1 && (transitRec.single_tickets_total_eur || 0) > 0 && (
              <TransitRecommendationCard recommendation={transitRec} />
            )}

            {/* Empty day message */}
            {path.length === 0 && !dayObj.flight_info && (
              <div
                className="font-mono text-muted text-sm"
                style={{
                  padding: '1rem',
                  border: '1px dashed var(--color-border)',
                  borderRadius: '6px',
                  background: 'rgba(255,255,255,0.02)',
                  textAlign: 'center',
                  marginBottom: '1rem',
                }}
              >
                {t('transit.empty_day_route')}
              </div>
            )}

            {/* Inbound / Arrival Flight (Trip Start / Day Arrival) */}
            {(() => {
              const arrivalFlight =
                (dayObj as any).inbound_flight ||
                (dayObj.flight_info?.direction === 'arrival'
                  ? dayObj.flight_info
                  : dayIdx === 0 && dayObj.flight_info?.direction !== 'departure'
                  ? dayObj.flight_info
                  : null);

              if (!arrivalFlight) return null;

              const origin = arrivalFlight.origin_iata || 'DEP';
              const dest = arrivalFlight.destination_iata || 'ARR';
              const depTime = arrivalFlight.departure_time || '--:--';
              let arrTime = arrivalFlight.arrival_time;
              if (!arrTime && arrivalFlight.departure_time && arrivalFlight.flight_duration_minutes) {
                try {
                  const d = new Date(arrivalFlight.departure_time);
                  if (!isNaN(d.getTime())) {
                    arrTime = new Date(d.getTime() + arrivalFlight.flight_duration_minutes * 60000).toISOString();
                  }
                } catch {}
              }

              const formatT = (t?: string) => {
                if (!t || t === '--:--') return '--:--';
                if (t.includes('T')) return t.split('T')[1].substring(0, 5);
                if (t.includes(' ')) return t.split(' ')[1].substring(0, 5);
                return t.substring(0, 5);
              };

              return (
                <div style={{ display: 'flex', gap: '1rem', position: 'relative', marginBottom: '1rem' }}>
                  <div
                    style={{
                      position: 'absolute',
                      left: '7px',
                      top: '24px',
                      bottom: '-20px',
                      width: '2px',
                      background: 'var(--color-border)',
                    }}
                  />
                  <div
                    style={{
                      width: '16px',
                      height: '16px',
                      borderRadius: '50%',
                      background: 'var(--color-accent-primary)',
                      marginTop: '4px',
                      zIndex: 1,
                    }}
                  />
                  <div style={{ flex: 1 }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: '0.75rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span className="font-mono" style={{ fontWeight: 600 }}>
                          {t('transit.flight_to_arrival', { dest })}
                        </span>
                        <PoiCategoryBadge category="flight" name="Flight" size="xs" />
                      </div>
                      <span className="font-mono text-muted text-sm">
                        {formatT(arrTime || depTime)}
                      </span>
                    </div>
                    <p className="font-mono text-muted" style={{ fontSize: '0.75rem', marginTop: '0.25rem' }}>
                      {origin} → {dest} • {t('transit.flight_dep_arr', { dep: formatT(depTime), arr: formatT(arrTime) })}
                    </p>
                  </div>
                </div>
              );
            })()}

            {/* Waypoints & Inter-POI Transit Steps */}
            {displayPath.map((scheduledPoi: ScheduledPoi, pIdx: number) => {
              const name = scheduledPoi.poi?.name || t('transit.unknown_waypoint');
              const hotelStopTime = getHotelStopTime(path, pIdx, getScheduledPoiTimes(scheduledPoi), t);
              const time = hotelStopTime ?? (scheduledPoi.scheduled_start || scheduledPoi.arrival_time || '--:--');
              const duration = hotelStopTime === undefined && scheduledPoi.poi?.duration_mins ? `${scheduledPoi.poi.duration_mins}m` : '';
              const category = scheduledPoi.poi?.category;
              const isLast = pIdx === displayPath.length - 1;
              const transitFromPrev = scheduledPoi.transit_from_previous;
              const prevName = pIdx > 0 ? path[pIdx - 1].poi?.name || t('transit.previous_stop') : undefined;

              return (
                <React.Fragment key={pIdx}>
                  {/* Transit from previous POI (Turn-by-turn routing steps & fare) */}
                  {pIdx > 0 && transitFromPrev && (
                    <TransitLegView
                      transitLeg={transitFromPrev}
                      originName={prevName}
                      destinationName={name}
                      city={destinationCity}
                      tripId={tripId}
                      onInspectPoi={onInspectPoi}
                    />
                  )}

                  {/* Waypoint Node */}
                  <div
                    style={{
                      display: 'flex',
                      gap: '1rem',
                      position: 'relative',
                      marginBottom: isLast ? '0' : '0.5rem',
                    }}
                  >
                    {/* Timeline line connecting to next waypoint */}
                    {!isLast && (
                      <div
                        style={{
                          position: 'absolute',
                          left: '7px',
                          top: '24px',
                          bottom: '-16px',
                          width: '2px',
                          background: 'var(--color-border)',
                        }}
                      />
                    )}

                    {/* Node circle */}
                    <div
                      style={{
                        width: '16px',
                        height: '16px',
                        borderRadius: '50%',
                        background: 'var(--color-accent-primary)',
                        marginTop: '4px',
                        zIndex: 1,
                      }}
                    />

                    {/* Content */}
                    <div style={{ flex: 1 }}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start',
                          gap: '0.75rem',
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <span className="font-mono" style={{ fontWeight: 600 }}>
                            {name}
                          </span>
                          {scheduledPoi.poi?.tier && (
                            <span
                              style={{
                                fontSize: '0.65rem',
                                padding: '1px 5px',
                                borderRadius: '4px',
                                background: scheduledPoi.poi.tier === 1 ? 'var(--color-accent-warning-bg)' : 'rgba(15, 76, 92, 0.08)',
                                color: scheduledPoi.poi.tier === 1 ? 'var(--color-accent-warning)' : 'var(--color-text-muted)',
                                fontWeight: 700,
                              }}
                            >
                              T{scheduledPoi.poi.tier}
                            </span>
                          )}
                          <PoiCategoryBadge category={category} name={name} size="xs" />
                        </div>
                        <span className="font-mono text-muted text-sm" style={{ fontVariantNumeric: 'tabular-nums' }}>{time}</span>
                      </div>
                      {duration && (
                        <p className="font-mono text-muted" style={{ fontSize: '0.75rem', marginTop: '0.25rem' }}>
                          {t('transit.dwell_label', { duration })}
                        </p>
                      )}
                    </div>
                  </div>
                </React.Fragment>
              );
            })}

            {/* Outbound / Departure Flight (Trip End / Final Day Departure) */}
            {(() => {
              const departureFlight =
                (dayObj as any).outbound_flight ||
                (dayObj.flight_info?.direction === 'departure'
                  ? dayObj.flight_info
                  : dayIdx === days.length - 1 && dayObj.flight_info?.direction !== 'arrival' && dayIdx !== 0
                  ? dayObj.flight_info
                  : null);

              if (!departureFlight) return null;

              const origin = departureFlight.origin_iata || 'DEP';
              const dest = departureFlight.destination_iata || 'ARR';
              const depTime = departureFlight.departure_time || '--:--';
              let arrTime = departureFlight.arrival_time;
              if (!arrTime && departureFlight.departure_time && departureFlight.flight_duration_minutes) {
                try {
                  const d = new Date(departureFlight.departure_time);
                  if (!isNaN(d.getTime())) {
                    arrTime = new Date(d.getTime() + departureFlight.flight_duration_minutes * 60000).toISOString();
                  }
                } catch {}
              }

              const formatT = (t?: string) => {
                if (!t || t === '--:--') return '--:--';
                if (t.includes('T')) return t.split('T')[1].substring(0, 5);
                if (t.includes(' ')) return t.split(' ')[1].substring(0, 5);
                return t.substring(0, 5);
              };

              return (
                <div style={{ display: 'flex', gap: '1rem', position: 'relative', marginTop: '1rem' }}>
                  <div
                    style={{
                      width: '16px',
                      height: '16px',
                      borderRadius: '50%',
                      background: 'var(--color-accent-primary)',
                      marginTop: '4px',
                      zIndex: 1,
                    }}
                  />
                  <div style={{ flex: 1 }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: '0.75rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span className="font-mono" style={{ fontWeight: 600 }}>
                          {t('transit.flight_to_departure', { dest })}
                        </span>
                        <PoiCategoryBadge category="flight" name="Flight" size="xs" />
                      </div>
                      <span className="font-mono text-muted text-sm">
                        {formatT(depTime)}
                      </span>
                    </div>
                    <p className="font-mono text-muted" style={{ fontSize: '0.75rem', marginTop: '0.25rem' }}>
                      {origin} → {dest} • {t('transit.flight_dep_arr', { dep: formatT(depTime), arr: formatT(arrTime) })}
                    </p>
                  </div>
                </div>
              );
            })()}
          </div>
        );
      })}

      {/* Subtle disclaimer for public transit fares */}
      {hasPublicTransit && (
        <div
          data-testid="timeline-transit-disclaimer"
          style={{
            marginTop: '1.5rem',
            padding: '0.6rem 0.85rem',
            borderRadius: '6px',
            border: '1px solid var(--color-border)',
            background: 'var(--color-surface-card)',
            fontSize: '0.7rem',
            color: 'var(--color-text-muted)',
            fontFamily: 'var(--font-mono)',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          <InfoIcon size={14} style={{ opacity: 0.7 }} />
          <span>
            {t('transit.fare_disclaimer_timeline')}
          </span>
        </div>
      )}
    </div>
  );
}
