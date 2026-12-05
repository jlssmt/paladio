"use client";

import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslation } from '@/hooks/useTranslation';
import { translate } from '@/stores/localeStore';
import { Trip } from '@/hooks/useTrips';
import { apiFetch, getApiErrorStatus, withNetworkOnlyQuery } from '@/utils/api';
import { isTripCompleted } from '@/utils/tripParser';
import { useAuth } from '@/contexts/AuthContext';
import {
  deleteOfflineTrip,
  getOfflineTripSnapshot,
  isOfflineSessionCurrent,
  OfflineSessionBinding,
  saveOfflineTrip,
} from '@/utils/offlineStore';
import { TripWorkspace } from '@/components/trip-workspace/TripWorkspace';
import { TripSnapshotPreview } from '@/components/trip-workspace/TripSnapshotPreview';
import { PaladioLoader } from '@/components/common/PaladioLoader';
import { ChevronLeftIcon } from '@/components/icons';

interface OfflineSnapshot {
  trip: Trip;
  syncedAt: string;
}

interface TripWorkspacePageContentProps {
  id: string;
  ownerId: string | null;
  token: string | null;
}

function TripWorkspacePageContent({ id, ownerId, token }: TripWorkspacePageContentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [trip, setTrip] = useState<Trip | null>(null);
  const [snapshot, setSnapshot] = useState<OfflineSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const snapshotBlockedRef = useRef(false);

  const forceWorkspace = searchParams?.get('workspace') === '1' || searchParams?.get('force') === '1';
  const binding = useMemo<OfflineSessionBinding | null>(
    () => (ownerId && token ? { ownerId, token } : null),
    [ownerId, token]
  );

  const applyLiveTrip = useCallback(
    (data: Trip, session: OfflineSessionBinding) => {
      if (!isOfflineSessionCurrent(session)) return;
      snapshotBlockedRef.current = true;
      void saveOfflineTrip(data, undefined, session);
      // If the trip has already ended, redirect directly to its Vault recap page
      if (isTripCompleted(data) && !forceWorkspace) {
        router.replace(`/vault/${data.id}`);
        return;
      }
      setTrip(data);
      setSnapshot(null);
      setError(null);
    },
    [forceWorkspace, router]
  );

  const handleLiveError = useCallback(
    async (err: unknown, session: OfflineSessionBinding) => {
      if (!isOfflineSessionCurrent(session)) return;
      const status = getApiErrorStatus(err);
      const msg = err instanceof Error ? err.message : translate('workspace.backend_connect_failed');

      if (status === 401 || status === 403 || status === 404) {
        snapshotBlockedRef.current = true;
        // Hide cached data immediately; deleting the owner-scoped row is async.
        setSnapshot(null);
        setTrip(null);
        setError(status === 404 ? null : msg);
        await deleteOfflineTrip(id, session);
        return;
      }

      setError(msg);
    },
    [id]
  );

  useEffect(() => {
    let cancelled = false;
    const session = binding;
    snapshotBlockedRef.current = false;

    if (!session || !isOfflineSessionCurrent(session)) return;

    getOfflineTripSnapshot(id, session)
      .then((record) => {
        if (cancelled || snapshotBlockedRef.current || !isOfflineSessionCurrent(session) || !record) {
          return;
        }
        setSnapshot({ trip: record.trip, syncedAt: record.syncedAt });
        setLoading(false);
      })
      .catch(() => {
        // A failed cache read must not block the live request.
      });

    async function fetchTrip() {
      try {
        const data = await apiFetch<Trip>(withNetworkOnlyQuery(`/trips/${id}`));
        if (cancelled || !isOfflineSessionCurrent(session)) return;
        applyLiveTrip(data, session);
      } catch (err: unknown) {
        if (cancelled || !isOfflineSessionCurrent(session)) return;
        await handleLiveError(err, session);
      } finally {
        if (!cancelled && isOfflineSessionCurrent(session)) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }

    fetchTrip();
    return () => {
      cancelled = true;
    };
  }, [id, binding, applyLiveTrip, handleLiveError]);

  const loadTrip = useCallback(async () => {
    const session = binding;
    if (!session || !isOfflineSessionCurrent(session)) return;
    setRefreshing(true);
    try {
      const data = await apiFetch<Trip>(withNetworkOnlyQuery(`/trips/${id}`));
      if (!isOfflineSessionCurrent(session)) return;
      applyLiveTrip(data, session);
    } catch (err) {
      if (!isOfflineSessionCurrent(session)) return;
      await handleLiveError(err, session);
    } finally {
      if (isOfflineSessionCurrent(session)) setRefreshing(false);
    }
  }, [id, binding, applyLiveTrip, handleLiveError]);

  if (!isOfflineSessionCurrent(binding)) {
    return <PaladioLoader variant="fullscreen" />;
  }

  if (trip) {
    return (
      <React.Suspense fallback={<PaladioLoader variant="fullscreen" />}>
        <TripWorkspace key={trip.id} trip={trip} onTripUpdated={loadTrip} />
      </React.Suspense>
    );
  }

  if (snapshot) {
    return (
      <TripSnapshotPreview
        trip={snapshot.trip}
        syncedAt={snapshot.syncedAt}
        refreshing={refreshing}
        refreshError={error}
        onRetry={loadTrip}
      />
    );
  }

  if (loading) {
    return <PaladioLoader variant="fullscreen" />;
  }

  if (error) {
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: 'var(--color-bg-main)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '2rem',
        }}
      >
        <div
          style={{
            maxWidth: '480px',
            textAlign: 'center',
            background: 'var(--color-surface-card)',
            border: '1px solid var(--color-danger)',
            borderRadius: '12px',
            padding: '2rem',
          }}
        >
          <h3 className="font-display" style={{ color: 'var(--color-danger)', margin: 0 }}>
            {t('workspace.mission_telemetry_error')}
          </h3>
          <p className="font-mono text-muted text-sm mt-2">{error}</p>
          <div style={{ marginTop: '1.5rem', display: 'flex', gap: '1rem', justifyContent: 'center' }}>
            <button
              onClick={loadTrip}
              style={{
                padding: '8px 16px',
                background: 'var(--color-accent-primary)',
                color: 'var(--color-text-on-accent, #FFFFFF)',
                border: 'none',
                borderRadius: '6px',
                fontFamily: 'var(--font-mono)',
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              {t('common.retry')}
            </button>
            <Link
              href="/dashboard"
              style={{
                padding: '8px 16px',
                background: 'var(--color-surface-card)',
                color: 'var(--color-text-main)',
                border: '1px solid var(--color-border-subtle)',
                borderRadius: '6px',
                fontFamily: 'var(--font-mono)',
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
              }}
            >
              <ChevronLeftIcon size={14} style={{ marginRight: '6px' }} /> {t('workspace.return_to_dashboard')}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--color-bg-main)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '2rem',
      }}
    >
      <div
        style={{
          maxWidth: '480px',
          textAlign: 'center',
          background: 'var(--color-surface-card)',
          border: '1px solid var(--color-border-subtle)',
          borderRadius: '12px',
          padding: '2rem',
        }}
      >
        <h3 className="font-display" style={{ color: 'var(--color-text-main)', margin: 0 }}>
          {t('workspace.mission_not_found')}
        </h3>
        <p className="font-mono text-muted text-sm mt-2">
          {t('workspace.mission_data_not_found', { id })}
        </p>
        <Link
          href="/dashboard"
          style={{
            marginTop: '1.5rem',
            display: 'inline-flex',
            alignItems: 'center',
            padding: '8px 16px',
            background: 'var(--color-accent-primary)',
            color: 'var(--color-text-on-accent, #FFFFFF)',
            border: 'none',
            borderRadius: '6px',
            fontFamily: 'var(--font-mono)',
            textDecoration: 'none',
            fontSize: '0.85rem',
            fontWeight: 600,
          }}
        >
          <ChevronLeftIcon size={14} style={{ marginRight: '6px' }} /> {t('workspace.return_to_dashboard')}
        </Link>
      </div>
    </div>
  );
}

export default function TripWorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = React.use(params);
  const { user, token } = useAuth();

  return (
    <TripWorkspacePageContent
      key={`${id}:${user?.id ?? 'anonymous'}:${token ?? ''}`}
      id={id}
      ownerId={user?.id ?? null}
      token={token}
    />
  );
}
