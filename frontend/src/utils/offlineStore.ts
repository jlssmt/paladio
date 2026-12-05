import { apiFetch, getApiBaseUrl, getAuthToken, withNetworkOnlyQuery } from '@/utils/api';
import type { Trip, TripExpense, TripSettlement } from '@/hooks/useTrips';
import type { AttractionSuggestion, TripTicket } from '@/hooks/useTripTickets';

const DB_NAME = 'paladio-offline-v1';
const DB_VERSION = 1;

export interface OfflineSessionBinding {
  ownerId: string;
  token: string;
}

let activeSession: OfflineSessionBinding | null = null;

export interface OfflineTripRecord {
  id: string;
  tripId?: string;
  trip: Trip;
  pinnedOffline: boolean;
  ownerId?: string | null;
  syncedAt: string;
}

/**
 * The session is set only after AuthContext has verified the token with the
 * backend. The stored token is checked again on every capture/use so a token
 * changed in another tab immediately invalidates cached access.
 */
export function setOfflineSession(session: OfflineSessionBinding | null): void {
  activeSession = session ? { ...session } : null;
}

export function captureOfflineSession(): OfflineSessionBinding | null {
  if (!activeSession || getAuthToken() !== activeSession.token) return null;
  return { ...activeSession };
}

export function isOfflineSessionCurrent(
  binding: OfflineSessionBinding | null
): binding is OfflineSessionBinding {
  return Boolean(
    binding &&
      activeSession &&
      activeSession.ownerId === binding.ownerId &&
      activeSession.token === binding.token &&
      getAuthToken() === binding.token
  );
}

function tripRecordKey(ownerId: string, tripId: string): string {
  return `${ownerId}:${tripId}`;
}

function isOwnedTripRecord(
  record: OfflineTripRecord | null,
  binding: OfflineSessionBinding,
  tripId: string
): record is OfflineTripRecord {
  return Boolean(
    record &&
      record.ownerId === binding.ownerId &&
      record.tripId === tripId &&
      record.id === tripRecordKey(binding.ownerId, tripId) &&
      record.trip?.id === tripId
  );
}

export interface OfflineTicketsRecord {
  trip_id: string;
  tickets: TripTicket[];
  suggestions: AttractionSuggestion[];
  has_drift: boolean;
  syncedAt: string;
}

export interface OfflineAttachmentRecord {
  attachment_id: string;
  trip_id: string;
  ticket_id: string;
  blob: Blob;
  mime_type: string;
  filename: string;
  syncedAt: string;
}

export interface OfflineExpensesRecord {
  trip_id: string;
  expenses: TripExpense[];
  settlement?: TripSettlement | null;
  syncedAt: string;
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('trips')) {
        db.createObjectStore('trips', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('tickets')) {
        db.createObjectStore('tickets', { keyPath: 'trip_id' });
      }
      if (!db.objectStoreNames.contains('attachments')) {
        db.createObjectStore('attachments', { keyPath: 'attachment_id' });
      }
      if (!db.objectStoreNames.contains('expenses')) {
        db.createObjectStore('expenses', { keyPath: 'trip_id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function idbPut<T>(storeName: string, value: T): Promise<boolean> {
  const db = await openOfflineDb();
  if (!db) return false;
  try {
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      const tx = db.transaction(storeName, 'readwrite');
      tx.oncomplete = () => finish(true);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);
      tx.objectStore(storeName).put(value);
    });
  } catch {
    return false;
  }
}

async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openOfflineDb();
  if (!db) return null;
  return new Promise<T | null>((resolve) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
    req.onerror = () => resolve(null);
  });
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openOfflineDb();
  if (!db) return [];
  return new Promise<T[]>((resolve) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[] | undefined) ?? []);
    req.onerror = () => resolve([]);
  });
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

/**
 * Writes a trip snapshot only for the captured, still-verified session.
 * Records are keyed by owner+trip, so two accounts can keep separate copies.
 * An ownerless legacy row may only contribute its pin flag after this fresh
 * write; its trip data is never read or copied.
 */
export async function saveOfflineTrip(
  trip: Trip,
  pinnedOffline: boolean | undefined,
  binding: OfflineSessionBinding | null
): Promise<boolean> {
  if (!trip.id || !isOfflineSessionCurrent(binding)) return false;

  const key = tripRecordKey(binding.ownerId, trip.id);
  const stored = await idbGet<OfflineTripRecord>('trips', key);
  if (!isOfflineSessionCurrent(binding)) return false;

  const existing = isOwnedTripRecord(stored, binding, trip.id) ? stored : null;
  let pinned = pinnedOffline ?? existing?.pinnedOffline ?? false;
  let legacyRowFound = false;

  if (!existing) {
    const legacy = await idbGet<OfflineTripRecord>('trips', trip.id);
    if (!isOfflineSessionCurrent(binding)) return false;
    if (legacy && legacy.id === trip.id) {
      // Only an ownerless legacy row may contribute its pin flag, and only
      // after this fresh write. Older owner-tagged rows are not trusted either.
      if (!legacy.ownerId && pinnedOffline === undefined) {
        pinned = Boolean(legacy.pinnedOffline);
      }
      legacyRowFound = true;
    }
  }

  const written = await idbPut<OfflineTripRecord>('trips', {
    id: key,
    tripId: trip.id,
    trip,
    pinnedOffline: pinned,
    ownerId: binding.ownerId,
    syncedAt: new Date().toISOString(),
  });
  if (!written || !isOfflineSessionCurrent(binding)) return false;

  if (legacyRowFound) {
    await idbDelete('trips', trip.id);
  }
  return true;
}

/**
 * Returns a pinned snapshot only for the captured, still-verified session.
 * Legacy ownerless rows and records owned by another account are ignored.
 */
export async function getOfflineTripSnapshot(
  tripId: string,
  binding: OfflineSessionBinding | null
): Promise<OfflineTripRecord | null> {
  if (!isOfflineSessionCurrent(binding)) return null;
  const rec = await idbGet<OfflineTripRecord>('trips', tripRecordKey(binding.ownerId, tripId));
  if (!isOfflineSessionCurrent(binding) || !isOwnedTripRecord(rec, binding, tripId)) return null;
  return rec.pinnedOffline ? rec : null;
}

export async function getOfflineTrip(
  tripId: string,
  binding: OfflineSessionBinding | null
): Promise<Trip | null> {
  if (!isOfflineSessionCurrent(binding)) return null;
  const rec = await idbGet<OfflineTripRecord>('trips', tripRecordKey(binding.ownerId, tripId));
  if (!isOfflineSessionCurrent(binding) || !isOwnedTripRecord(rec, binding, tripId)) return null;
  return rec.trip;
}

export async function listOfflineTrips(
  binding: OfflineSessionBinding | null
): Promise<Trip[]> {
  if (!isOfflineSessionCurrent(binding)) return [];
  const records = await idbGetAll<OfflineTripRecord>('trips');
  if (!isOfflineSessionCurrent(binding)) return [];
  return records
    .filter((record) => isOwnedTripRecord(record, binding, record.tripId || ''))
    .map((record) => record.trip);
}

export async function isTripPinnedOffline(
  tripId: string,
  binding: OfflineSessionBinding | null
): Promise<boolean> {
  if (!isOfflineSessionCurrent(binding)) return false;
  const rec = await idbGet<OfflineTripRecord>('trips', tripRecordKey(binding.ownerId, tripId));
  if (!isOfflineSessionCurrent(binding) || !isOwnedTripRecord(rec, binding, tripId)) return false;
  return rec.pinnedOffline;
}

export async function deleteOfflineTrip(
  tripId: string,
  binding: OfflineSessionBinding | null
): Promise<void> {
  if (!isOfflineSessionCurrent(binding)) return;
  const key = tripRecordKey(binding.ownerId, tripId);
  const rec = await idbGet<OfflineTripRecord>('trips', key);
  if (!isOfflineSessionCurrent(binding) || !isOwnedTripRecord(rec, binding, tripId)) return;
  await idbDelete('trips', key);
}

export async function saveOfflineTickets(
  tripId: string,
  tickets: TripTicket[],
  suggestions: AttractionSuggestion[] = [],
  hasDrift = false
): Promise<void> {
  await idbPut<OfflineTicketsRecord>('tickets', {
    trip_id: tripId,
    tickets,
    suggestions,
    has_drift: hasDrift,
    syncedAt: new Date().toISOString(),
  });
}

export async function getOfflineTickets(tripId: string): Promise<OfflineTicketsRecord | null> {
  return idbGet<OfflineTicketsRecord>('tickets', tripId);
}

export async function saveOfflineAttachment(record: Omit<OfflineAttachmentRecord, 'syncedAt'>): Promise<void> {
  await idbPut<OfflineAttachmentRecord>('attachments', {
    ...record,
    syncedAt: new Date().toISOString(),
  });
}

export async function getOfflineAttachment(attachmentId: string): Promise<OfflineAttachmentRecord | null> {
  return idbGet<OfflineAttachmentRecord>('attachments', attachmentId);
}

export async function saveOfflineExpenses(
  tripId: string,
  expenses: TripExpense[],
  settlement?: TripSettlement | null
): Promise<void> {
  const existing = await idbGet<OfflineExpensesRecord>('expenses', tripId);
  await idbPut<OfflineExpensesRecord>('expenses', {
    trip_id: tripId,
    expenses,
    settlement: settlement !== undefined ? settlement : existing?.settlement ?? null,
    syncedAt: new Date().toISOString(),
  });
}

export async function getOfflineExpenses(tripId: string): Promise<OfflineExpensesRecord | null> {
  return idbGet<OfflineExpensesRecord>('expenses', tripId);
}

export async function pinTripOffline(tripId: string): Promise<{
  tripCached: boolean;
  ticketsCached: number;
  attachmentsCached: number;
  expensesCached: number;
}> {
  const binding = captureOfflineSession();
  if (!binding) {
    throw new Error('A verified session is required to save a trip offline.');
  }
  const ensureCurrent = () => {
    if (!isOfflineSessionCurrent(binding)) {
      throw new Error('The account changed while saving the trip offline.');
    }
  };

  const trip = await apiFetch<Trip>(withNetworkOnlyQuery(`/trips/${tripId}`));
  ensureCurrent();
  if (!(await saveOfflineTrip(trip, true, binding))) {
    throw new Error('The account changed while saving the trip offline.');
  }

  let ticketsCached = 0;
  let attachmentsCached = 0;
  const ticketRes = await apiFetch<
    TripTicket[] | { tickets: TripTicket[]; suggestions: AttractionSuggestion[]; has_drift: boolean }
  >(`/trips/${tripId}/tickets?include=suggestions`);
  ensureCurrent();

  const ticketList = Array.isArray(ticketRes)
    ? ticketRes
    : Array.isArray(ticketRes?.tickets)
    ? ticketRes.tickets
    : [];
  const suggestionList = !Array.isArray(ticketRes) && Array.isArray(ticketRes?.suggestions)
    ? ticketRes.suggestions
    : [];
  const hasDrift = !Array.isArray(ticketRes) ? Boolean(ticketRes?.has_drift) : false;

  await saveOfflineTickets(tripId, ticketList, suggestionList, hasDrift);
  ticketsCached = ticketList.length;

  const baseUrl = getApiBaseUrl();
  for (const ticket of ticketList) {
    for (const att of ticket.attachments || []) {
      ensureCurrent();
      try {
        const res = await fetch(
          `${baseUrl}/trips/${tripId}/tickets/${ticket.id}/attachments/${att.id}`,
          { headers: { Authorization: `Bearer ${binding.token}` } }
        );
        if (res.ok) {
          const blob = await res.blob();
          ensureCurrent();
          await saveOfflineAttachment({
            attachment_id: att.id,
            trip_id: tripId,
            ticket_id: ticket.id,
            blob,
            mime_type: att.mime_type || blob.type || 'application/octet-stream',
            filename: att.original_filename || att.filename || 'attachment',
          });
          attachmentsCached += 1;
        }
      } catch {
        // Ignore individual attachment failures during bulk pin
      }
    }
  }

  let expensesCached = 0;
  try {
    const [expenses, settlement] = await Promise.all([
      apiFetch<TripExpense[]>(`/trips/${tripId}/expenses`),
      apiFetch<TripSettlement>(`/trips/${tripId}/settlement?simplify=true`).catch(() => null),
    ]);
    ensureCurrent();
    await saveOfflineExpenses(tripId, expenses, settlement);
    expensesCached = expenses.length;
  } catch {
    // Non-fatal if expenses fail
  }

  return {
    tripCached: true,
    ticketsCached,
    attachmentsCached,
    expensesCached,
  };
}
