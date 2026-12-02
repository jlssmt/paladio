"use client";

import React, { useState, useMemo, useRef } from 'react';
import { RouteItineraryData } from '@/types/domain';
import {
  TripTicket,
  TicketType,
  useTripTickets,
  TripTicketCreateInput,
  TripTicketUpdateInput,
  ScanResponse,
} from '@/hooks/useTripTickets';
import { FlightBoardingPassCard } from './cards/FlightBoardingPassCard';
import { HotelAccessCard } from './cards/HotelAccessCard';
import { AttractionPassCard } from './cards/AttractionPassCard';
import { TransitTicketCard } from './cards/TransitTicketCard';
import { GenericTicketCard } from './cards/GenericTicketCard';
import { WalletSummaryBar } from './WalletSummaryBar';
import { WalletFilterBar, FilterCategory } from './WalletFilterBar';
import { WalletDropzone } from './WalletDropzone';
import { WalletUpNext } from './WalletUpNext';
import { TransitAdvisorySection } from './TransitAdvisorySection';
import { TicketFormModal } from './modals/TicketFormModal';
import { TicketDetailModal } from './modals/TicketDetailModal';
import { ScanReviewItem, ScanReviewModal } from './modals/ScanReviewModal';
import { EmptyState } from '@/components/EmptyState';
import { TICKET_TYPE_CONFIG } from '@/lib/wallet/ticketTypeConfig';
import {
  groupScanDrafts,
  matchScanTicket,
  planScanUpdates,
  proposeScanUpdate,
  selectScanTicketFields,
} from '@/lib/wallet/scanTicketUpdate';
import { useTranslation } from '@/hooks/useTranslation';

interface TripWalletViewProps {
  tripId: string;
  itinerary?: RouteItineraryData | null;
}

export function TripWalletView({ tripId, itinerary }: TripWalletViewProps) {
  const { t } = useTranslation();
  const {
    tickets,
    isLoading,
    createTicket,
    updateTicket,
    deleteTicket,
    attachFile,
    removeAttachment,
    applyScanUpdate,
    syncItinerary,
    scanFiles,
    scanForAttachment,
  } = useTripTickets(tripId);

  // Filter and search state
  const [category, setCategory] = useState<FilterCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Scanning state
  const [isScanning, setIsScanning] = useState(false);
  const [scanReview, setScanReview] = useState<{
    response: ScanResponse;
    items: ScanReviewItem[];
    allowTicketAssignment: boolean;
  }>();
  const [isScanReviewOpen, setIsScanReviewOpen] = useState(false);
  const confirmedScanTickets = useRef(new Map<string, TripTicket>());

  // Form modal state
  const [isFormModalOpen, setIsFormModalOpen] = useState(false);
  const [editingTicket, setEditingTicket] = useState<TripTicket | null>(null);
  const [formDefaultType, setFormDefaultType] = useState<TicketType>('flight');

  // Fullscreen detail modal state
  const [detailTicket, setDetailTicket] = useState<TripTicket | null>(null);

  // Handlers for scanning
  const handleImport = async (input: File[] | string) => {
    if (isScanning || isLoading || isScanReviewOpen) return;
    setIsScanning(true);
    try {
      const response = await scanFiles(input);
      if (response?.drafts.length) {
        const suggestions = new Map(
          (response.ticket_suggestions ?? []).map(({ draft_index, ticket_id }) => [draft_index, ticket_id]),
        );
        const groups = groupScanDrafts(response.drafts, tickets, new Set(suggestions.keys()));
        const updates = planScanUpdates(groups.map(({ draft }) => draft), tickets, response.upload_id);
        const items = groups.map(({ draft, sourceDraftIndexes }, index) => ({
          draft,
          update: updates[index],
          suggestedTicketId: suggestions.get(sourceDraftIndexes[0]),
        }));
        confirmedScanTickets.current.clear();
        setScanReview({ response, items, allowTicketAssignment: true });
        setIsScanReviewOpen(true);
      }
    } finally {
      setIsScanning(false);
    }
  };

  const handleAttachFile = async (ticketId: string, file: File) => {
    if (isScanning || isScanReviewOpen) throw new Error(t('wallet.scan_in_progress'));
    setIsScanning(true);
    try {
      const response = await scanForAttachment(ticketId, file);
      if (response) {
        const suitable = response.drafts.filter((draft) => matchScanTicket(draft, tickets)?.id === ticketId);
        const ticket = tickets.find((current) => current.id === ticketId);
        if (ticket && suitable.length === 1 && (suitable[0].upload_id ?? response.upload_id)) {
          const draft = { ...suitable[0], source_filename: file.name };
          const update = proposeScanUpdate(ticket, draft);
          if (update.changes.length > 0) {
            confirmedScanTickets.current.clear();
            setScanReview({ response, items: [{ draft, update }], allowTicketAssignment: false });
            setIsScanReviewOpen(true);
            return;
          }
        }
      }
      await attachFile(ticketId, file);
    } finally {
      setIsScanning(false);
    }
  };

  // Handlers for ticket actions
  const handleOpenCreate = (type?: TicketType) => {
    setEditingTicket(null);
    setFormDefaultType(type || (category !== 'all' ? (category as TicketType) : 'flight'));
    setIsFormModalOpen(true);
  };

  const handleEditTicket = (ticket: TripTicket) => {
    setEditingTicket(ticket);
    setFormDefaultType(ticket.ticket_type);
    setIsFormModalOpen(true);
  };

  const handleViewDetail = (ticket: TripTicket) => {
    setDetailTicket(ticket);
  };

  const handleSaveForm = async (data: TripTicketUpdateInput) => {
    const saved = editingTicket ? await updateTicket(editingTicket.id, data) : await createTicket(data);
    if (!saved) throw new Error(t('wallet.err_save_ticket'));
  };

  const handleConfirmScanDraft = async (
    { draft: d, update, manuallyAssigned }: ScanReviewItem,
    uploadId?: string,
    selectedFieldKeys: string[] = [],
  ) => {
    const draftUploadId = d.upload_id ?? uploadId;
    if (update) {
      if (!draftUploadId) throw new Error(t('wallet.err_save_ticket'));
      const { ticket } = update;
      const current = confirmedScanTickets.current.get(ticket.id) ?? ticket;
      if (!manuallyAssigned && !confirmedScanTickets.current.has(ticket.id)
        && !matchScanTicket(d, [current])) throw new Error(t('wallet.err_save_ticket'));
      const selectedUpdate = selectScanTicketFields(update, selectedFieldKeys);
      for (const uploadId of d.upload_ids ?? [draftUploadId]) {
        const latest = confirmedScanTickets.current.get(ticket.id) ?? current;
        const saved = await applyScanUpdate(
          selectedUpdate,
          uploadId,
          latest.updated_at,
        );
        confirmedScanTickets.current.set(ticket.id, saved);
      }
      return;
    }
    const uploadIds = d.upload_ids ?? (draftUploadId ? [draftUploadId] : []);
    const createPayload: TripTicketCreateInput = {
      ticket_type: d.ticket_type,
      title: d.title,
      status: 'confirmed',
      provider: d.provider || undefined,
      reference_code: d.reference_code || undefined,
      holder_name: d.holder_name || undefined,
      seat_or_room: d.seat_or_room || undefined,
      location_or_venue: d.location_or_venue || undefined,
      start_time: d.start_time || undefined,
      end_time: d.end_time || undefined,
      start_tz: d.start_tz || undefined,
      end_tz: d.end_tz || undefined,
      barcode_value: d.barcode_value || undefined,
      barcode_format: (d.barcode_format as TripTicket['barcode_format']) || undefined,
      access_code: d.access_code || undefined,
      price: d.price ?? undefined,
      currency: d.currency || undefined,
      notes: d.notes || undefined,
      metadata: d.metadata,
      source: 'scan',
      ...(uploadIds.length === 1
        ? { upload_id: uploadIds[0] }
        : uploadIds.length > 1 ? { upload_ids: uploadIds } : {}),
    };
    if (!(await createTicket(createPayload))) throw new Error(t('wallet.err_import_drafts'));
  };

  // Filter & Search Tickets
  const filteredTickets = useMemo(() => {
    return tickets.filter((tk) => {
      // Category match
      if (category !== 'all' && tk.ticket_type !== category) {
        return false;
      }
      // Search match
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        const matchesTitle = tk.title.toLowerCase().includes(query);
        const matchesRef = (tk.reference_code || '').toLowerCase().includes(query);
        const matchesProvider = (tk.provider || '').toLowerCase().includes(query);
        const matchesVenue = (tk.location_or_venue || '').toLowerCase().includes(query);
        const matchesCode = (tk.barcode_value || '').toLowerCase().includes(query);
        return matchesTitle || matchesRef || matchesProvider || matchesVenue || matchesCode;
      }
      return true;
    });
  }, [tickets, category, searchQuery]);

  // Section grouping
  const flightTickets = useMemo(() => filteredTickets.filter((tk) => tk.ticket_type === 'flight'), [filteredTickets]);
  const hotelTickets = useMemo(() => filteredTickets.filter((tk) => tk.ticket_type === 'hotel'), [filteredTickets]);
  const attractionTickets = useMemo(() => filteredTickets.filter((tk) => tk.ticket_type === 'attraction'), [filteredTickets]);
  const transitTickets = useMemo(() => filteredTickets.filter((tk) => tk.ticket_type === 'transit'), [filteredTickets]);
  const otherTickets = useMemo(() => filteredTickets.filter((tk) => tk.ticket_type === 'other'), [filteredTickets]);

  const counts: Record<string, number> = useMemo(() => {
    return {
      all: tickets.length,
      flight: tickets.filter((tk) => tk.ticket_type === 'flight').length,
      hotel: tickets.filter((tk) => tk.ticket_type === 'hotel').length,
      attraction: tickets.filter((tk) => tk.ticket_type === 'attraction').length,
      transit: tickets.filter((tk) => tk.ticket_type === 'transit').length,
      other: tickets.filter((tk) => tk.ticket_type === 'other').length,
    };
  }, [tickets]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '1.75rem',
        padding: '2rem',
        maxWidth: '1440px',
        margin: '0 auto',
        minHeight: '100%',
        position: 'relative',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: '1rem',
          paddingBottom: '1.25rem',
          borderBottom: '1px solid var(--color-border-subtle, rgba(0,0,0,0.08))',
        }}
      >
        <h2
          className="font-display"
          style={{
            margin: 0,
            fontSize: '1.45rem',
            color: 'var(--color-text-primary, #181614)',
            fontWeight: 600,
            textTransform: 'uppercase',
          }}
        >
          {t('workspace.tabs.wallet')}
        </h2>
      </div>

      {/* Summary Bar */}
      <WalletSummaryBar
        tickets={tickets}
        onSyncItinerary={async () => {
          await syncItinerary();
        }}
        onOpenCreateModal={() => handleOpenCreate()}
      />

      {/* Up Next Hero */}
      <WalletUpNext tickets={tickets} onViewDetail={handleViewDetail} />

      {/* Scanning Dropzone */}
      <WalletDropzone
        onFilesSelected={handleImport}
        onRawTextPasted={handleImport}
        isScanning={isScanning || isLoading}
      />

      {/* Filter and Search Bar */}
      <WalletFilterBar
        currentCategory={category}
        onSelectCategory={setCategory}
        counts={counts}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
      />

      {/* Loading Skeleton */}
      {isLoading && tickets.length === 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
            gap: '1rem',
          }}
        >
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="paladio-skeleton"
              style={{
                height: '180px',
                border: '1px solid var(--color-border, #E2E8F0)',
                borderRadius: '12px',
              }}
            />
          ))}
        </div>
      )}

      <div key={category} className="animate-tab-pane" style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* SECTION: FLIGHT BOARDING PASSES */}
      {(category === 'all' || category === 'flight') && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h3 className="font-mono text-xs" style={{ margin: 0, color: 'var(--color-text-primary, #1A2B32)', fontWeight: 700 }}>
              {t(TICKET_TYPE_CONFIG.flight.sectionTitleKey)}
            </h3>
            <button
              type="button"
              onClick={() => handleOpenCreate('flight')}
              className="font-mono"
              style={{
                fontSize: '11px',
                color: 'var(--color-accent-primary, #1E3A8A)',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              {t('wallet.add_flight_btn')}
            </button>
          </div>

          {flightTickets.length === 0 ? (
            <div
              style={{
                padding: '1.5rem',
                textAlign: 'center',
                background: 'var(--color-surface-card, #F8FAFC)',
                border: '1px dashed var(--color-border, #CBD5E1)',
                borderRadius: '8px',
                color: 'var(--color-text-muted, #64748B)',
                fontSize: '12px',
                fontFamily: 'var(--font-mono)',
              }}
            >
              {t('wallet.empty_flights')}
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
                gap: '1.25rem',
              }}
            >
              {flightTickets.map((tk) => (
                <FlightBoardingPassCard
                  key={tk.id}
                  ticket={tk}
                  onEdit={handleEditTicket}
                  onDelete={deleteTicket}
                  onViewDetail={handleViewDetail}
                  onAttachFile={handleAttachFile}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* SECTION: STAYS & DOOR CODES */}
      {(category === 'all' || category === 'hotel') && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h3 className="font-mono text-xs" style={{ margin: 0, color: 'var(--color-text-primary, #1A2B32)', fontWeight: 700 }}>
              {t(TICKET_TYPE_CONFIG.hotel.sectionTitleKey)}
            </h3>
            <button
              type="button"
              onClick={() => handleOpenCreate('hotel')}
              className="font-mono"
              style={{
                fontSize: '11px',
                color: 'var(--color-accent-primary, #1E3A8A)',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              {t('wallet.add_stay_btn')}
            </button>
          </div>

          {hotelTickets.length === 0 ? (
            <div
              style={{
                padding: '1.5rem',
                textAlign: 'center',
                background: 'var(--color-surface-card, #F8FAFC)',
                border: '1px dashed var(--color-border, #CBD5E1)',
                borderRadius: '8px',
                color: 'var(--color-text-muted, #64748B)',
                fontSize: '12px',
                fontFamily: 'var(--font-mono)',
              }}
            >
              {t('wallet.empty_hotels')}
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
                gap: '1.25rem',
              }}
            >
              {hotelTickets.map((tk) => (
                <HotelAccessCard
                  key={tk.id}
                  ticket={tk}
                  onEdit={handleEditTicket}
                  onDelete={deleteTicket}
                  onViewDetail={handleViewDetail}
                  onAttachFile={handleAttachFile}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* SECTION: MUSEUMS & ATTRACTIONS */}
      {(category === 'all' || category === 'attraction') && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h3 className="font-mono text-xs" style={{ margin: 0, color: 'var(--color-text-primary, #1A2B32)', fontWeight: 700 }}>
              {t(TICKET_TYPE_CONFIG.attraction.sectionTitleKey)}
            </h3>
            <button
              type="button"
              onClick={() => handleOpenCreate('attraction')}
              className="font-mono"
              style={{
                fontSize: '11px',
                color: 'var(--color-accent-primary, #1E3A8A)',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              {t('wallet.add_attraction_btn')}
            </button>
          </div>

          {attractionTickets.length === 0 ? (
            <div
              style={{
                padding: '1.5rem',
                textAlign: 'center',
                background: 'var(--color-surface-card, #F8FAFC)',
                border: '1px dashed var(--color-border, #CBD5E1)',
                borderRadius: '8px',
                color: 'var(--color-text-muted, #64748B)',
                fontSize: '12px',
                fontFamily: 'var(--font-mono)',
              }}
            >
              {t('wallet.empty_attractions')}
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
                gap: '1.25rem',
              }}
            >
              {attractionTickets.map((tk) => (
                <AttractionPassCard
                  key={tk.id}
                  ticket={tk}
                  onEdit={handleEditTicket}
                  onDelete={deleteTicket}
                  onViewDetail={handleViewDetail}
                  onAttachFile={handleAttachFile}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* SECTION: TRANSIT & RAIL TICKETS */}
      {(category === 'all' || category === 'transit') && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h3 className="font-mono text-xs" style={{ margin: 0, color: 'var(--color-text-primary, #1A2B32)', fontWeight: 700 }}>
              {t(TICKET_TYPE_CONFIG.transit.sectionTitleKey)}
            </h3>
            <button
              type="button"
              onClick={() => handleOpenCreate('transit')}
              className="font-mono"
              style={{
                fontSize: '11px',
                color: 'var(--color-accent-primary, #1E3A8A)',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              {t('wallet.add_transit_btn')}
            </button>
          </div>

          {transitTickets.length === 0 ? (
            <div
              style={{
                padding: '1.5rem',
                textAlign: 'center',
                background: 'var(--color-surface-card, #F8FAFC)',
                border: '1px dashed var(--color-border, #CBD5E1)',
                borderRadius: '8px',
                color: 'var(--color-text-muted, #64748B)',
                fontSize: '12px',
                fontFamily: 'var(--font-mono)',
              }}
            >
              {t('wallet.empty_transit')}
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
                gap: '1.25rem',
              }}
            >
              {transitTickets.map((tk) => (
                <TransitTicketCard
                  key={tk.id}
                  ticket={tk}
                  onEdit={handleEditTicket}
                  onDelete={deleteTicket}
                  onViewDetail={handleViewDetail}
                  onAttachFile={handleAttachFile}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* SECTION: OTHER VOUCHERS */}
      {(category === 'all' || category === 'other') && otherTickets.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h3 className="font-mono text-xs" style={{ margin: 0, color: 'var(--color-text-primary, #1A2B32)', fontWeight: 700 }}>
              {t(TICKET_TYPE_CONFIG.other.sectionTitleKey)}
            </h3>
            <button
              type="button"
              onClick={() => handleOpenCreate('other')}
              className="font-mono"
              style={{
                fontSize: '11px',
                color: 'var(--color-accent-primary, #1E3A8A)',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              {t('wallet.add_voucher_btn')}
            </button>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
              gap: '1.25rem',
            }}
          >
            {otherTickets.map((tk) => (
              <GenericTicketCard
                key={tk.id}
                ticket={tk}
                onEdit={handleEditTicket}
                onDelete={deleteTicket}
                onViewDetail={handleViewDetail}
                  onAttachFile={handleAttachFile}
              />
            ))}
          </div>
        </section>
      )}
      </div>

      {/* Transit Pass Cost Solver Advisory Component */}
      <TransitAdvisorySection
        itinerary={itinerary}
        onAddDayPass={(rec) => {
          createTicket({
            ticket_type: 'transit',
            title: t('wallet.day_pass_24h_title'),
            status: 'planned',
            provider: t('wallet.public_transport_authority'),
            price: rec.pass_price_eur != null ? rec.pass_price_eur : undefined,
            currency: 'EUR',
            notes: rec.message || undefined,
          });
        }}
      />

      {/* Global Empty State */}
      {tickets.length === 0 && !isLoading && (
        <EmptyState
          type="no-tickets"
          title={t('wallet.empty_wallet_title')}
          description={t('wallet.empty_wallet_desc')}
          action={
            <button
              type="button"
              onClick={() => handleOpenCreate()}
              style={{
                background: 'var(--color-accent-primary)',
                border: 'none',
                borderRadius: '6px',
                padding: '8px 18px',
                fontSize: '12px',
                color: 'var(--color-text-on-accent, #FFFFFF)',
                cursor: 'pointer',
                fontWeight: 700,
                boxShadow: 'var(--shadow-sm)',
              }}
            >
              {t('wallet.add_first_ticket_btn')}
            </button>
          }
        />
      )}

      {/* Modals */}
      <TicketFormModal
        tripId={tripId}
        isOpen={isFormModalOpen}
        onClose={() => setIsFormModalOpen(false)}
        onSubmit={handleSaveForm}
        initialTicket={editingTicket}
        defaultType={formDefaultType}
      />

      <TicketDetailModal
        isOpen={Boolean(detailTicket)}
        onClose={() => setDetailTicket(null)}
        ticket={tickets.find((ticket) => ticket.id === detailTicket?.id) ?? detailTicket}
        tickets={filteredTickets}
        onSelectTicket={setDetailTicket}
        onAttachFile={handleAttachFile}
        onDeleteAttachment={removeAttachment}
        reviewOpen={isScanReviewOpen}
      />

      <ScanReviewModal
        isOpen={isScanReviewOpen}
        onClose={() => setIsScanReviewOpen(false)}
        items={scanReview?.items ?? []}
        uploadId={scanReview?.response.upload_id ?? undefined}
        rawTextExcerpt={scanReview?.response.raw_text_excerpt ?? undefined}
        existingTickets={tickets}
        allowTicketAssignment={scanReview?.allowTicketAssignment}
        onConfirmDraft={handleConfirmScanDraft}
        failures={scanReview?.response.failures}
      />
    </div>
  );
}
