import { useState, useEffect, useCallback } from 'react';
import { apiFetch, getApiBaseUrl, getAuthToken } from '@/utils/api';
import { useNotificationStore } from '@/stores/notificationStore';
import { TicketType, TicketStatus } from '@/lib/wallet/ticketTypeConfig';
import { getOfflineTickets, saveOfflineTickets } from '@/utils/offlineStore';
import { useTranslation } from '@/hooks/useTranslation';
import type { SelectedScanTicketUpdate } from '@/lib/wallet/scanTicketUpdate';
export type { TicketType, TicketStatus };

const DUPLICATE_DOCUMENT = 'wallet_duplicate_document';

function isDuplicateDocument(error: unknown) {
  return error instanceof Error && error.message === DUPLICATE_DOCUMENT;
}

async function batchFileDigest(file: File) {
  // shortcut: skip this optimization without Web Crypto; the server still checks saved attachments.
  if (!globalThis.crypto?.subtle || file.size > 10 * 1024 * 1024) return;
  try {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return new Uint8Array(digest).join(',');
  } catch {
    return;
  }
}

export interface TicketAttachment {
  id: string;
  ticket_id: string;
  filename: string;
  original_filename?: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  created_at: string;
}

export type TripTicketCreateInput = TripTicketUpdateInput & {
  upload_id?: string | null;
  upload_ids?: string[];
};

export type TripTicketUpdateInput = Partial<Omit<TripTicket, 'booking_reference' | 'departure_tz' | 'arrival_tz'>>;

export interface TripTicket {
  id: string;
  trip_id: string;
  ticket_type: TicketType;
  title: string;
  provider?: string | null;
  reference_code?: string | null;
  booking_reference?: string | null;
  holder_name?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  start_tz?: string | null;
  end_tz?: string | null;
  departure_tz?: string | null;
  arrival_tz?: string | null;
  seat_or_room?: string | null;
  location_or_venue?: string | null;
  price?: number | null;
  currency?: string | null;
  expense_id?: string | null;
  status: TicketStatus;
  access_code?: string | null;
  barcode_value?: string | null;
  barcode_format?: 'qr' | 'aztec' | 'pdf417' | 'code128' | 'datamatrix' | null;
  metadata: Record<string, unknown>;
  notes?: string | null;
  source: string;
  source_ref?: string | null;
  user_modified: boolean;
  visibility: 'trip' | 'private';
  holder_user_id?: string | null;
  created_by?: string | null;
  pinned: boolean;
  drift: boolean;
  created_at: string;
  updated_at: string;
  attachments?: TicketAttachment[];
}

export interface AttractionSuggestion {
  poi_id: string;
  name: string;
  category: string;
  city: string;
  cost_eur: number;
  day?: number | null;
  suggested_time?: string | null;
}

export interface TravelDocumentDraft {
  ticket_type: TicketType;
  title: string;
  source_filename?: string;
  source_filenames?: string[];
  upload_id?: string | null;
  upload_ids?: string[];
  provider?: string | null;
  reference_code?: string | null;
  holder_name?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  start_tz?: string | null;
  end_tz?: string | null;
  seat_or_room?: string | null;
  location_or_venue?: string | null;
  price?: number | null;
  currency?: string | null;
  status: TicketStatus;
  access_code?: string | null;
  barcode_value?: string | null;
  barcode_format?: string | null;
  metadata: Record<string, unknown>;
  notes?: string | null;
  field_confidence: Record<string, number>;
  warnings: string[];
  scan_update_eligible?: boolean;
}

export interface ScanFileFailure {
  filename: string;
  message: string;
}

export interface ScanResponse {
  drafts: TravelDocumentDraft[];
  upload_id?: string | null;
  raw_text_excerpt?: string | null;
  failures?: ScanFileFailure[];
  ticket_suggestions?: { draft_index: number; ticket_id: string }[];
}

export function useTripTickets(tripId: string) {
  const { t } = useTranslation();
  const duplicateMessage = t('wallet.duplicate_document');
  const localizeDuplicate = useCallback((error: unknown) =>
    isDuplicateDocument(error) ? new Error(duplicateMessage) : error, [duplicateMessage]);
  const [tickets, setTickets] = useState<TripTicket[]>([]);
  const [suggestions, setSuggestions] = useState<AttractionSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasDrift, setHasDrift] = useState(false);

  const fetchTickets = useCallback(
    async (signal?: AbortSignal) => {
      if (!tripId) {
        setLoading(false);
        return;
      }
      try {
        const res = await apiFetch<TripTicket[] | { tickets: TripTicket[]; suggestions: AttractionSuggestion[]; has_drift: boolean }>(
          `/trips/${tripId}/tickets?include=suggestions`,
          { signal }
        );
        if (Array.isArray(res)) {
          setTickets(res);
          void saveOfflineTickets(tripId, res, [], false);
        } else if (res && Array.isArray(res.tickets)) {
          setTickets(res.tickets);
          const suggs = Array.isArray(res.suggestions) ? res.suggestions : [];
          if (Array.isArray(res.suggestions)) {
            setSuggestions(suggs);
          }
          const drift = Boolean(res.has_drift);
          setHasDrift(drift);
          void saveOfflineTickets(tripId, res.tickets, suggs, drift);
        }
        setLoading(false);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        const isForbidden =
          (err instanceof Error && err.message.toLowerCase().includes('not a collaborator')) ||
          (err as { status?: number })?.status === 403;
        if (!isForbidden) {
          const cached = await getOfflineTickets(tripId);
          if (cached) {
            setTickets(cached.tickets);
            setSuggestions(cached.suggestions);
            setHasDrift(cached.has_drift);
            setLoading(false);
            return;
          }
          console.error('Failed to load trip tickets:', err);
        }
        setTickets([]);
        setLoading(false);
      }
    },
    [tripId]
  );

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) {
        void fetchTickets(controller.signal);
      }
    });
    return () => controller.abort();
  }, [fetchTickets]);

  const createTicket = useCallback(
    async (data: TripTicketCreateInput): Promise<TripTicket | null> => {
      try {
        const newTicket = await apiFetch<TripTicket>(`/trips/${tripId}/tickets`, {
          method: 'POST',
          body: JSON.stringify(data),
        });
        setTickets((prev) => [newTicket, ...prev]);
        useNotificationStore.getState().addNotification({
          type: 'success',
          title: 'Pass Added',
          message: `Saved "${newTicket.title}" to trip wallet.`,
        });
        return newTicket;
      } catch (err: unknown) {
        console.error('Failed to create ticket:', err);
        useNotificationStore.getState().addNotification({
          type: 'error',
          title: 'Ticket Save Error',
          message: err instanceof Error ? err.message : 'Could not save ticket.',
        });
        return null;
      }
    },
    [tripId]
  );

  const updateTicket = useCallback(
    async (ticketId: string, data: TripTicketUpdateInput): Promise<TripTicket | null> => {
      // Optimistic update
      const prevTickets = [...tickets];
      setTickets((prev) =>
        prev.map((t) => (t.id === ticketId ? { ...t, ...data, user_modified: true } : t))
      );

      try {
        const updated = await apiFetch<TripTicket>(`/trips/${tripId}/tickets/${ticketId}`, {
          method: 'PUT',
          body: JSON.stringify(data),
        });
        setTickets((prev) => prev.map((t) => (t.id === ticketId ? updated : t)));
        useNotificationStore.getState().addNotification({
          type: 'success',
          title: 'Ticket Updated',
          message: `Updated "${updated.title}".`,
        });
        return updated;
      } catch (err: unknown) {
        // Rollback
        setTickets(prevTickets);
        useNotificationStore.getState().addNotification({
          type: 'error',
          title: 'Update Failed',
          message: err instanceof Error ? err.message : 'Could not update ticket.',
        });
        return null;
      }
    },
    [tripId, tickets]
  );

  const deleteTicket = useCallback(
    async (ticketId: string): Promise<boolean> => {
      const prevTickets = [...tickets];
      setTickets((prev) => prev.filter((t) => t.id !== ticketId));

      try {
        await apiFetch(`/trips/${tripId}/tickets/${ticketId}`, {
          method: 'DELETE',
        });
        useNotificationStore.getState().addNotification({
          type: 'info',
          title: 'Pass Removed',
          message: 'The ticket was removed from the wallet.',
        });
        return true;
      } catch (err: unknown) {
        setTickets(prevTickets);
        useNotificationStore.getState().addNotification({
          type: 'error',
          title: 'Deletion Failed',
          message: err instanceof Error ? err.message : 'Could not delete ticket.',
        });
        return false;
      }
    },
    [tripId, tickets]
  );

  const attachFile = useCallback(async (ticketId: string, file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const attachment = await apiFetch<TicketAttachment>(`/trips/${tripId}/tickets/${ticketId}/attachments`, {
      method: 'POST',
      body: formData,
    }).catch((error: unknown) => { throw localizeDuplicate(error); });
    setTickets((prev) => prev.map((ticket) => ticket.id === ticketId
      ? { ...ticket, attachments: [...(ticket.attachments ?? []), attachment] }
      : ticket));
  }, [tripId, localizeDuplicate]);

  const removeAttachment = useCallback(async (ticketId: string, attachmentId: string) => {
    await apiFetch(`/trips/${tripId}/tickets/${ticketId}/attachments/${attachmentId}`, {
      method: 'DELETE',
    });
    setTickets((prev) => prev.map((ticket) => ticket.id === ticketId
      ? { ...ticket, attachments: (ticket.attachments ?? []).filter((attachment) => attachment.id !== attachmentId) }
      : ticket));
  }, [tripId]);

  const applyScanUpdate = useCallback(async (
    { ticket, fields }: SelectedScanTicketUpdate, uploadId: string, expectedUpdatedAt: string,
  ) => {
    const updated = await apiFetch<TripTicket>(`/trips/${tripId}/tickets/${ticket.id}/scan-update`, {
      method: 'POST',
      body: JSON.stringify({ ...fields, upload_id: uploadId, expected_updated_at: expectedUpdatedAt }),
    }).catch((error: unknown) => { throw localizeDuplicate(error); });
    setTickets((prev) => prev.map((current) => current.id === ticket.id ? updated : current));
    return updated;
  }, [tripId, localizeDuplicate]);

  const syncFromItinerary = useCallback(async () => {
    try {
      const res = await apiFetch<{
        status: string;
        created_count: number;
        updated_count: number;
        has_drift: boolean;
        tickets: TripTicket[];
      }>(`/trips/${tripId}/tickets/sync`, {
        method: 'POST',
      });
      if (res && Array.isArray(res.tickets)) {
        setTickets(res.tickets);
        setHasDrift(Boolean(res.has_drift));
      }
      useNotificationStore.getState().addNotification({
        type: 'success',
        title: 'Itinerary Synced',
        message: `Synced with itinerary (${res.created_count} added, ${res.updated_count} updated).`,
      });
      return res;
    } catch (err: unknown) {
      useNotificationStore.getState().addNotification({
        type: 'error',
        title: 'Sync Failed',
        message: err instanceof Error ? err.message : 'Could not sync from itinerary.',
      });
      return null;
    }
  }, [tripId]);

  const scanDocumentRequest = useCallback(
    async (file?: File, rawText?: string, ticketId?: string): Promise<ScanResponse | null> => {
      const formData = new FormData();
      if (file) {
        formData.append('file', file);
      } else if (rawText) {
        formData.append('raw_text', rawText);
      } else {
        return null;
      }
      if (ticketId) formData.append('ticket_id', ticketId);

      const baseUrl = getApiBaseUrl();
      const token = getAuthToken();
      const response = await fetch(`${baseUrl}/trips/${tripId}/tickets/scan`, {
        method: 'POST',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: formData,
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || `Scan failed: HTTP ${response.status}`);
      }

      return (await response.json()) as ScanResponse;
    },
    [tripId]
  );

  const scanDocument = useCallback(
    async (file?: File, rawText?: string): Promise<ScanResponse | null> => {
      try {
        return await scanDocumentRequest(file, rawText);
      } catch (error: unknown) {
        const err = localizeDuplicate(error);
        useNotificationStore.getState().addNotification({
          type: 'error',
          title: 'Scan Error',
          message: err instanceof Error ? err.message : 'Failed to scan document.',
        });
        return null;
      }
    },
    [scanDocumentRequest, localizeDuplicate]
  );

  const scanForAttachment = useCallback(async (ticketId: string, file: File) => {
    try {
      return await scanDocumentRequest(file, undefined, ticketId);
    } catch (error: unknown) {
      if (isDuplicateDocument(error)) throw localizeDuplicate(error);
      return null;
    }
  }, [scanDocumentRequest, localizeDuplicate]);

  const scanFiles = useCallback(
    async (input: File[] | File | string): Promise<ScanResponse | null> => {
      if (typeof input === 'string') {
        return scanDocument(undefined, input);
      }

      const files = Array.isArray(input) ? input : [input];
      if (files.length === 0) return null;

      const drafts: TravelDocumentDraft[] = [];
      const failures: ScanFileFailure[] = [];
      const excerpts: string[] = [];
      const ticketSuggestions: NonNullable<ScanResponse['ticket_suggestions']> = [];
      const seen = new Set<string>();
      let singleFileResponse: ScanResponse | null = null;

      for (const file of files) {
        try {
          if (files.length > 1) {
            const digest = await batchFileDigest(file);
            if (digest) {
              if (seen.has(digest)) throw new Error(DUPLICATE_DOCUMENT);
              seen.add(digest);
            }
          }
          const response = await scanDocumentRequest(file);
          if (!response) {
            failures.push({ filename: file.name, message: 'No scan response received.' });
            continue;
          }
          if (files.length === 1) singleFileResponse = response;
          const draftOffset = drafts.length;
          drafts.push(...response.drafts.map((draft) => ({
            ...draft,
            source_filename: file.name,
            upload_id: draft.upload_id ?? response.upload_id ?? undefined,
          })));
          ticketSuggestions.push(...(response.ticket_suggestions ?? []).map((suggestion) => ({
            ...suggestion,
            draft_index: draftOffset + suggestion.draft_index,
          })));
          if (response.raw_text_excerpt) {
            excerpts.push(`${file.name}\n${response.raw_text_excerpt}`);
          }
        } catch (error: unknown) {
          const err = localizeDuplicate(error);
          failures.push({
            filename: file.name,
            message: err instanceof Error ? err.message : 'Failed to scan document.',
          });
        }
      }

      if (failures.length > 0) {
        useNotificationStore.getState().addNotification({
          type: 'error',
          title: 'Scan Error',
          message: failures.map(({ filename, message }) => `${filename}: ${message}`).join('\n'),
        });
      }

      if (files.length === 1 && singleFileResponse) {
        return {
          ...singleFileResponse,
          drafts,
          ticket_suggestions: ticketSuggestions,
          ...(failures.length > 0 ? { failures } : {}),
        };
      }
      return {
        drafts,
        ticket_suggestions: ticketSuggestions,
        raw_text_excerpt: excerpts.length > 0 ? excerpts.join('\n\n') : undefined,
        failures,
      };
    },
    [scanDocument, scanDocumentRequest, localizeDuplicate]
  );

  const setTicketExpenseLink = (ticketId: string, expenseId: string) => {
    setTickets((prev) => prev.map((ticket) => ticket.id === ticketId ? { ...ticket, expense_id: expenseId } : ticket));
  };

  return {
    tickets,
    suggestions,
    loading,
    isLoading: loading,
    hasDrift,
    fetchTickets,
    createTicket,
    updateTicket,
    setTicketExpenseLink,
    deleteTicket,
    attachFile,
    removeAttachment,
    applyScanUpdate,
    syncFromItinerary,
    syncItinerary: syncFromItinerary,
    scanDocument,
    scanForAttachment,
    scanFiles,
  };
}
