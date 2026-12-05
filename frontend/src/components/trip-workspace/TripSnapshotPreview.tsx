"use client";

import React from 'react';
import Link from 'next/link';
import { useTranslation } from '@/hooks/useTranslation';
import { Trip } from '@/hooks/useTrips';
import { RouteItineraryData } from '@/types/domain';
import { ChevronLeftIcon } from '@/components/icons';
import { formatTripCalendarDate, getTripDayCalendarDate } from '@/utils/date';

interface TripSnapshotPreviewProps {
  trip: Trip;
  syncedAt: string;
  refreshing: boolean;
  refreshError: string | null;
  onRetry: () => void;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const formatTripDate = (value: string | undefined, locale: string): string => {
  if (!value) return '';
  const dateOnly = DATE_ONLY.exec(value);
  const date = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(locale || undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

export function TripSnapshotPreview({
  trip,
  syncedAt,
  refreshing,
  refreshError,
  onRetry,
}: TripSnapshotPreviewProps) {
  const { t, locale, formatDate } = useTranslation();
  const rawDays = (trip.itinerary_data as RouteItineraryData | null | undefined)?.days;
  const days = Array.isArray(rawDays) ? rawDays : [];
  const startDate = formatTripDate(trip.start_date, locale);
  const endDate = formatTripDate(trip.end_date, locale);

  return (
    <div
      data-testid="trip-snapshot-preview"
      style={{
        position: 'fixed',
        inset: 0,
        overflowY: 'auto',
        background: 'var(--color-bg-main)',
        color: 'var(--color-text-main)',
      }}
    >
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 10,
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          flexWrap: 'wrap',
          padding: '12px 20px',
          background: 'var(--color-surface-card)',
          borderBottom: '1px solid var(--color-border)',
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        <Link
          href="/dashboard"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '4px 10px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--color-bg-main)',
            border: '1px solid var(--color-border)',
            color: 'var(--color-text-primary)',
            textDecoration: 'none',
            fontSize: '0.8rem',
            fontFamily: 'var(--font-mono)',
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          <ChevronLeftIcon size={14} style={{ marginRight: '2px' }} /> {t('nav.dashboard')}
        </Link>
        <span
          style={{
            padding: '4px 8px',
            borderRadius: 'var(--radius-sm)',
            fontSize: '0.7rem',
            fontFamily: 'var(--font-mono)',
            fontWeight: 700,
            background: 'rgba(227, 100, 20, 0.14)',
            color: '#E36414',
            border: '1px solid rgba(227, 100, 20, 0.35)',
          }}
        >
          {t('workspace.offline_snapshot_title')}
        </span>
        <span
          style={{
            marginLeft: 'auto',
            fontSize: '0.72rem',
            fontFamily: 'var(--font-mono)',
            color: 'var(--color-text-muted)',
          }}
        >
          {t('workspace.offline_snapshot_saved_at', {
            time: formatDate(syncedAt, { dateStyle: 'medium', timeStyle: 'short' }),
          })}
        </span>
      </header>

      <main style={{ maxWidth: '760px', margin: '0 auto', padding: '28px 20px 48px' }}>
        <h1 className="font-display" style={{ margin: 0, fontSize: '1.8rem', fontWeight: 300 }}>
          {trip.destination}
        </h1>
        {(startDate || endDate) && (
          <p
            className="font-mono"
            style={{ margin: '6px 0 0', fontSize: '0.82rem', color: 'var(--color-text-muted)' }}
          >
            {startDate}
            {startDate && endDate ? ' — ' : ''}
            {endDate}
          </p>
        )}

        <p style={{ margin: '20px 0 0', fontSize: '0.9rem', color: 'var(--color-text-muted)' }}>
          {t('workspace.offline_snapshot_read_only')}
        </p>

        <div role="status" aria-live="polite" style={{ marginTop: '14px', fontSize: '0.82rem' }}>
          {refreshing ? (
            <span className="font-mono" style={{ color: 'var(--color-text-muted)' }}>
              {t('workspace.offline_snapshot_refreshing')}
            </span>
          ) : refreshError ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                flexWrap: 'wrap',
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--color-border)',
                background: 'var(--color-surface-card)',
              }}
            >
              <span className="font-mono" style={{ color: 'var(--color-danger)' }}>
                {t('workspace.offline_snapshot_refresh_failed')}
              </span>
              <button
                type="button"
                onClick={onRetry}
                style={{
                  padding: '4px 10px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-border)',
                  background: 'var(--color-bg-main)',
                  color: 'var(--color-text-main)',
                  cursor: 'pointer',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                }}
              >
                {t('common.retry')}
              </button>
            </div>
          ) : null}
        </div>

        {days.length > 0 && (
          <div style={{ display: 'grid', gap: '12px', marginTop: '24px' }}>
            {days.map((day) => {
              const stops = day.itinerary?.path ?? [];
              const dayDate = formatTripCalendarDate(
                getTripDayCalendarDate(trip.start_date, day.day, day.date),
                locale
              );
              return (
                <section
                  key={day.day}
                  style={{
                    padding: '14px 16px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--color-border)',
                    background: 'var(--color-surface-card)',
                  }}
                >
                  <h2
                    className="font-mono"
                    style={{
                      margin: 0,
                      fontSize: '0.72rem',
                      letterSpacing: '0.08em',
                      color: 'var(--color-text-muted)',
                    }}
                  >
                    {t('map.day_upper', { day: day.day })}
                    {dayDate ? ` · ${dayDate}` : ''}
                  </h2>
                  {day.theme && (
                    <p className="font-display" style={{ margin: '4px 0 0', fontSize: '1.05rem' }}>
                      {day.theme}
                    </p>
                  )}
                  {stops.length > 0 && (
                    <ol style={{ margin: '10px 0 0', paddingLeft: '18px', display: 'grid', gap: '6px' }}>
                      {stops.map((stop, index) => (
                        <li key={`${stop.poi?.id || stop.poi?.name || 'stop'}-${index}`} style={{ fontSize: '0.88rem' }}>
                          {stop.poi?.name || t('sidebar.this_place')}
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
