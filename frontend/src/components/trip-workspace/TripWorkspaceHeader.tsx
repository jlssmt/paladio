"use client";

import React, { useState, useRef, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useTranslation } from '@/hooks/useTranslation';
import { ChevronLeftIcon, Spinner, CheckIcon } from '@/components/icons';
import { TripShareModal } from './TripShareModal';
import { LocationToggle } from '@/components/LocationToggle';
import { isTripPinnedOffline, pinTripOffline } from '@/utils/offlineStore';
import { notify } from '@/utils/notify';

export type WorkspaceTab = 'plan' | 'wallet' | 'costs' | 'photos' | 'config';

interface TripWorkspaceHeaderProps {
  tripId?: string;
  destination: string;
  startDate?: string;
  endDate?: string;
  itineraryData?: unknown;
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
}

const formatDateRange = (start?: string, end?: string, locale?: string): string => {
  if (!start) return '';
  try {
    const dStart = new Date(start);
    if (isNaN(dStart.getTime())) return start;
    const fmtLocale = locale && locale !== 'en' ? locale : undefined;
    const opt: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };
    const startStr = dStart.toLocaleDateString(fmtLocale, opt);
    if (!end) return startStr;
    const dEnd = new Date(end);
    if (isNaN(dEnd.getTime())) return startStr;
    const endStr = dEnd.toLocaleDateString(fmtLocale, opt);
    return `${startStr} — ${endStr}`;
  } catch {
    return start;
  }
};

export function TripWorkspaceHeader({
  tripId,
  destination,
  startDate,
  endDate,
  itineraryData,
  activeTab,
  onTabChange,
}: TripWorkspaceHeaderProps) {
  const { t, locale } = useTranslation();
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isOfflinePinned, setIsOfflinePinned] = useState(false);
  const [isPinningOffline, setIsPinningOffline] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!tripId) return;
    isTripPinnedOffline(tripId).then(setIsOfflinePinned).catch(() => {});
  }, [tripId]);

  const handlePinOffline = async () => {
    if (!tripId || isPinningOffline) return;
    setIsPinningOffline(true);
    try {
      const stats = await pinTripOffline(tripId);
      setIsOfflinePinned(true);
      notify.success(
        t('workspace.offline_ready'),
        t('workspace.offline_cached_summary', {
          tickets: stats.ticketsCached,
          attachments: stats.attachmentsCached,
          expenses: stats.expensesCached,
        })
      );
    } catch (err) {
      notify.error(
        t('workspace.offline_cache_failed'),
        err instanceof Error ? err.message : t('workspace.offline_cache_error')
      );
    } finally {
      setIsPinningOffline(false);
    }
  };
  const navRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Partial<Record<WorkspaceTab, HTMLButtonElement | null>>>({});
  const [pillStyle, setPillStyle] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    isReady: boolean;
  }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    isReady: false,
  });

  const updatePill = useCallback(() => {
    const nav = navRef.current;
    const activeBtn = tabRefs.current[activeTab];
    if (!nav || !activeBtn) return;

    const navRect = nav.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();

    setPillStyle({
      left: btnRect.left - navRect.left,
      top: btnRect.top - navRect.top,
      width: btnRect.width,
      height: btnRect.height,
      isReady: true,
    });
  }, [activeTab]);

  useEffect(() => {
    updatePill();
    window.addEventListener('resize', updatePill);

    const raf = requestAnimationFrame(updatePill);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && navRef.current) {
      resizeObserver = new ResizeObserver(() => updatePill());
      resizeObserver.observe(navRef.current);
    }

    return () => {
      window.removeEventListener('resize', updatePill);
      cancelAnimationFrame(raf);
      if (resizeObserver) resizeObserver.disconnect();
    };
  }, [updatePill]);

  const tabs: { id: WorkspaceTab; label: string; iconSvg: string }[] = [
    {
      id: 'plan',
      label: t('workspace.tabs.plan'),
      iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/><line x1="9" y1="3" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="21"/></svg>`,
    },
    {
      id: 'wallet',
      label: t('workspace.tabs.wallet'),
      iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="14" rx="2"/><path d="M2 10h20"/><circle cx="16" cy="14" r="1.5"/></svg>`,
    },
    {
      id: 'costs',
      label: t('workspace.tabs.costs'),
      iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>`,
    },
    {
      id: 'photos',
      label: t('workspace.tabs.photos'),
      iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
    },
    {
      id: 'config',
      label: t('workspace.tabs.config'),
      iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>`,
    },
  ];

  return (
    <header
      style={{
        height: '56px',
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 1.25rem',
        background: 'var(--color-surface-card)',
        borderBottom: '1px solid var(--color-border)',
        boxShadow: 'var(--shadow-sm)',
        zIndex: 1200,
        position: 'relative',
        flexShrink: 0,
      }}
    >
      {/* Left: Back Link & Title */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', minWidth: 0 }}>
        <Link
          href="/dashboard"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            color: 'var(--color-text-muted)',
            textDecoration: 'none',
            fontSize: '0.8rem',
            fontFamily: 'var(--font-mono)',
            padding: '4px 10px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--color-bg-main)',
            border: '1px solid var(--color-border)',
            transition: 'all 0.15s ease',
            whiteSpace: 'nowrap',
            fontWeight: 600,
          }}
        >
          <ChevronLeftIcon size={14} style={{ marginRight: '2px' }} /> {t('nav.dashboard')}
        </Link>

        <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', minWidth: 0, overflow: 'hidden' }}>
          <h1
            className="font-display"
            style={{
              fontSize: '1.45rem',
              fontWeight: 300,
              color: 'var(--color-text-primary)',
              margin: 0,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              letterSpacing: '-0.01em',
            }}
          >
            {destination}
          </h1>
          {startDate && (
            <span
              className="font-mono text-muted"
              style={{
                fontSize: '0.75rem',
                color: 'var(--color-text-muted)',
                whiteSpace: 'nowrap',
                display: 'none',
              }}
              data-dates-badge="true"
            >
              {formatDateRange(startDate, endDate, locale)}
            </span>
          )}
        </div>
      </div>

      {/* Center: Sliding Pill Tabs with Gold Selected Underline */}
      <nav
        ref={navRef}
        role="tablist"
        aria-label={t('workspace.trip_views')}
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          background: 'var(--color-bg-main)',
          padding: '3px',
          borderRadius: 'var(--radius-full)',
          border: '1px solid var(--color-border)',
          boxShadow: 'var(--shadow-sm)',
          gap: '2px',
        }}
      >
        {/* Animated Sliding Pill with gold selected underline */}
        <div
          aria-hidden="true"
          className="paladio-sliding-pill"
          data-animate={pillStyle.isReady ? 'true' : 'false'}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            transform: `translate3d(${pillStyle.left}px, ${pillStyle.top}px, 0)`,
            width: `${pillStyle.width}px`,
            height: `${pillStyle.height}px`,
            borderRadius: 'var(--radius-full)',
            background: 'var(--color-accent-primary)',
            borderBottom: '2px solid var(--color-accent-warning)',
            boxShadow: '0 2px 6px rgba(15, 76, 92, 0.25)',
            opacity: pillStyle.isReady ? 1 : 0,
            pointerEvents: 'none',
            zIndex: 1,
            transition: pillStyle.isReady
              ? 'transform var(--transition-snappy), width var(--transition-snappy), height var(--transition-snappy), opacity var(--duration-fast) var(--ease-snappy)'
              : 'none',
            willChange: 'transform, width',
          }}
        />

        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[tab.id] = el;
              }}
              type="button"
              onClick={() => onTabChange(tab.id)}
              aria-label={tab.label}
              style={{
                position: 'relative',
                zIndex: 2,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '5px 10px',
                borderRadius: 'var(--radius-full)',
                border: '1px solid transparent',
                background: 'transparent',
                color: isActive ? '#FFFFFF' : 'var(--color-text-muted)',
                cursor: 'pointer',
                fontFamily: 'inherit',
                fontSize: '0.82rem',
                fontWeight: isActive ? 600 : 500,
                transition: 'color var(--transition-fast), transform var(--transition-fast)',
                userSelect: 'none',
              }}
              onMouseEnter={(e) => {
                if (!isActive) {
                  e.currentTarget.style.color = 'var(--color-text-primary)';
                }
              }}
              onMouseLeave={(e) => {
                if (!isActive) {
                  e.currentTarget.style.color = 'var(--color-text-muted)';
                }
              }}
            >
              <span
                dangerouslySetInnerHTML={{ __html: tab.iconSvg }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  color: isActive ? '#FFFFFF' : 'currentColor',
                  transition: 'color var(--transition-fast)',
                }}
              />
              <span className="hidden sm:inline">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Right: Actions */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <LocationToggle />
        {!isOnline && (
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
            {t('workspace.offline_badge')}
          </span>
        )}
        {tripId && (
          <button
            type="button"
            disabled={isPinningOffline || !isOnline}
            onClick={handlePinOffline}
            title={
              isPinningOffline
                ? t('workspace.downloading_offline_title')
                : isOfflinePinned
                ? t('workspace.downloaded_offline_title')
                : t('workspace.download_offline_title')
            }
            aria-label={
              isPinningOffline
                ? t('workspace.downloading_offline_aria')
                : isOfflinePinned
                ? t('workspace.downloaded_offline_title')
                : t('workspace.download_offline_title')
            }
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '32px',
              height: '32px',
              borderRadius: '50%',
              background: isOfflinePinned ? 'rgba(15, 76, 92, 0.12)' : 'var(--color-bg-main)',
              color: isOfflinePinned ? 'var(--color-accent-primary, #0F4C5C)' : 'var(--color-text-primary)',
              border: isOfflinePinned
                ? '1px solid var(--color-accent-primary, #0F4C5C)'
                : '1px solid var(--color-border)',
              cursor: isPinningOffline ? 'wait' : !isOnline ? 'not-allowed' : 'pointer',
              transition: 'all 0.2s ease',
              boxShadow: 'var(--shadow-sm)',
              flexShrink: 0,
              padding: 0,
            }}
          >
            {isPinningOffline ? (
              <Spinner size={14} color="currentColor" />
            ) : isOfflinePinned ? (
              <CheckIcon size={14} color="currentColor" />
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            )}
          </button>
        )}
        <button
          type="button"
          onClick={() => setIsShareModalOpen(true)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '5px 12px',
            background: 'var(--color-bg-main)',
            color: 'var(--color-text-primary)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-sm)',
            fontSize: '0.75rem',
            fontFamily: 'var(--font-mono)',
            fontWeight: 600,
            cursor: 'pointer',
            boxShadow: 'var(--shadow-sm)',
            transition: 'all 0.2s ease',
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.borderColor = 'var(--color-accent-teal-deep, #0F4C5C)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.borderColor = 'var(--color-border)';
          }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="18" cy="5" r="3" />
            <circle cx="6" cy="12" r="3" />
            <circle cx="18" cy="19" r="3" />
            <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
            <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
          </svg>
          <span>{t('workspace.share_expedition')}</span>
        </button>
      </div>

      {tripId && (
        <TripShareModal
          isOpen={isShareModalOpen}
          onClose={() => setIsShareModalOpen(false)}
          tripId={tripId}
          destination={destination}
          startDate={startDate}
          endDate={endDate}
          itineraryData={itineraryData}
        />
      )}
    </header>
  );
}
