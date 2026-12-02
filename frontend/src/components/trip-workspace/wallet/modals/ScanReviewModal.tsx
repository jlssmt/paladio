"use client";

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useIsMounted } from '@/hooks/useIsMounted';
import { useAnimatedMount } from '@/hooks/useAnimatedMount';
import { ScanFileFailure, TravelDocumentDraft, TicketType, TripTicket } from '@/hooks/useTripTickets';
import { TICKET_TYPE_CONFIG } from '@/lib/wallet/ticketTypeConfig';
import { ticketDateTimeToInput } from '@/lib/wallet/ticketDateTime';
import { proposeScanUpdate } from '@/lib/wallet/scanTicketUpdate';
import type { ScanTicketUpdate } from '@/lib/wallet/scanTicketUpdate';
import { CustomSelect } from '../parts/CustomSelect';
import { AlertTriangleIcon, CloseIcon } from '@/components/icons';
import { useTranslation } from '@/hooks/useTranslation';

export interface ScanReviewItem {
  draft: TravelDocumentDraft;
  update?: ScanTicketUpdate;
  manuallyAssigned?: boolean;
  suggestedTicketId?: string;
}

interface ScanReviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  items: ScanReviewItem[];
  uploadId?: string;
  rawTextExcerpt?: string;
  failures?: ScanFileFailure[];
  existingTickets: TripTicket[];
  allowTicketAssignment?: boolean;
  onConfirmDraft: (item: ScanReviewItem, uploadId?: string, selectedFieldKeys?: string[]) => Promise<void>;
}

export function ScanReviewModal({
  isOpen,
  onClose,
  items,
  uploadId,
  rawTextExcerpt,
  failures = [],
  existingTickets,
  allowTicketAssignment = false,
  onConfirmDraft,
}: ScanReviewModalProps) {
  const isMounted = useIsMounted();
  const { shouldRender, dataState } = useAnimatedMount(isOpen && items.length > 0, 150);

  // Lock body scroll while modal is open
  useEffect(() => {
    if (!isOpen) return;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, [isOpen]);

  if (!shouldRender || items.length === 0 || !isMounted) return null;

  return createPortal(
    <ScanReviewDialog
      key={items.map(({ draft, update }) => `${draft.upload_id || uploadId || ''}:${draft.title}:${update?.ticket.id || ''}`).join('|')}
      onClose={onClose}
      items={items}
      uploadId={uploadId}
      rawTextExcerpt={rawTextExcerpt}
      failures={failures}
      existingTickets={existingTickets}
      allowTicketAssignment={allowTicketAssignment}
      onConfirmDraft={onConfirmDraft}
      dataState={dataState}
    />,
    document.body
  );
}

function ScanReviewDialog({
  onClose,
  items,
  uploadId,
  rawTextExcerpt,
  failures,
  existingTickets,
  allowTicketAssignment,
  onConfirmDraft,
  dataState,
}: {
  onClose: () => void;
  items: ScanReviewItem[];
  uploadId?: string;
  rawTextExcerpt?: string;
  failures: ScanFileFailure[];
  existingTickets: TripTicket[];
  allowTicketAssignment: boolean;
  onConfirmDraft: ScanReviewModalProps['onConfirmDraft'];
  dataState: 'open' | 'closing';
}) {
  const { t } = useTranslation();
  const [editedItems, setEditedItems] = useState(items);
  const [assignedTicketIds, setAssignedTicketIds] = useState<(string | null)[]>(
    items.map(({ update }) => update?.ticket.id ?? null)
  );
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(
    new Set(items.map((_, idx) => idx))
  );
  const [selectedFieldKeys, setSelectedFieldKeys] = useState<string[][]>(
    items.map(({ update }) => update?.changes
      .filter(({ overwrite }) => !overwrite)
      .map(({ key }) => key) ?? [])
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const reviewItems = editedItems.map((item, index) => {
    if (!allowTicketAssignment) return item;
    const ticket = existingTickets.find((candidate) =>
      candidate.id === assignedTicketIds[index] && candidate.ticket_type === item.draft.ticket_type
    );
    if (!ticket) return { ...item, update: undefined, manuallyAssigned: false };
    if (ticket.id === item.update?.ticket.id) return item;
    return { ...item, update: proposeScanUpdate(ticket, item.draft), manuallyAssigned: true };
  });

  const toggleSelect = (index: number) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const toggleField = (index: number, key: string) => {
    setSelectedFieldKeys((prev) => prev.map((keys, itemIndex) => {
      if (itemIndex !== index) return keys;
      return keys.includes(key)
        ? keys.filter((current) => current !== key)
        : [...keys, key];
    }));
  };

  const handleFieldChange = (index: number, field: keyof TravelDocumentDraft, value: unknown) => {
    setEditedItems((prev) => {
      const updated = [...prev];
      updated[index] = { ...updated[index], draft: { ...updated[index].draft, [field]: value } };
      return updated;
    });
  };

  const handleMetadataChange = (index: number, key: string, value: string) => {
    const metadata = { ...(editedItems[index].draft.metadata || {}), [key]: value || null };
    handleFieldChange(index, 'metadata', metadata);
  };

  const handleConfirm = async () => {
    const toConfirm = [...selectedIndices].sort((a, b) => a - b);
    if (toConfirm.length === 0) {
      setErrorMsg(t('wallet.err_select_draft'));
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);
    const saved = new Set<number>();
    try {
      for (const index of toConfirm) {
        await onConfirmDraft(reviewItems[index], uploadId, selectedFieldKeys[index] ?? []);
        saved.add(index);
      }
      onClose();
    } catch (err: unknown) {
      const remainingIndices = editedItems.map((_, index) => index).filter((index) => !saved.has(index));
      setEditedItems(remainingIndices.map((index) => editedItems[index]));
      setAssignedTicketIds(remainingIndices.map((index) => assignedTicketIds[index]));
      setSelectedIndices(new Set(remainingIndices.flatMap((index, nextIndex) =>
        selectedIndices.has(index) ? [nextIndex] : []
      )));
      setSelectedFieldKeys(remainingIndices.map((index) => selectedFieldKeys[index] ?? []));
      setErrorMsg(err instanceof Error ? err.message : t('wallet.err_import_drafts'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const selectedUpdates = [...selectedIndices].filter((index) => reviewItems[index]?.update).length;
  const selectedFieldUpdates = [...selectedIndices].filter((index) =>
    reviewItems[index]?.update && (selectedFieldKeys[index]?.length ?? 0) > 0
  ).length;
  const confirmLabel = selectedUpdates === 0
    ? 'wallet.confirm_and_add_count'
    : selectedFieldUpdates === 0
      ? selectedUpdates === selectedIndices.size ? 'wallet.confirm_scan_attachments' : 'wallet.confirm_scan_review'
      : selectedFieldUpdates !== selectedUpdates
        ? 'wallet.confirm_scan_review'
        : selectedUpdates === selectedIndices.size
          ? 'wallet.confirm_scan_updates'
          : 'wallet.confirm_scan_changes';

  const typeOptions = (Object.keys(TICKET_TYPE_CONFIG) as TicketType[]).map((typeKey) => ({
    value: typeKey,
    label: t(TICKET_TYPE_CONFIG[typeKey].labelKey),
    badge: TICKET_TYPE_CONFIG[typeKey].renderIcon({ size: 13, color: TICKET_TYPE_CONFIG[typeKey].accentColor }),
  }));

  const inputStyle: React.CSSProperties = {
    width: '100%',
    background: 'var(--color-surface-card)',
    border: '1px solid var(--color-border-subtle)',
    borderRadius: '6px',
    padding: '6px 10px',
    color: 'var(--color-text-main)',
    fontSize: '12px',
    outline: 'none',
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: '10px',
    color: 'var(--color-text-muted)',
    marginBottom: '3px',
    fontWeight: 600,
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wallet-scan-review-title"
      className="paladio-modal-backdrop"
      data-state={dataState}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(0, 0, 0, 0.6)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
      }}
      onClick={(e) => {
        if (!isSubmitting && e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (!isSubmitting && e.key === 'Escape') onClose();
      }}
    >
      <div
        className="paladio-modal-panel"
        data-state={dataState}
        style={{
          background: 'var(--color-surface-card)',
          border: '1px solid var(--color-border-subtle)',
          borderRadius: '16px',
          width: '100%',
          maxWidth: '620px',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: 'var(--shadow-lg, 0 25px 60px rgba(0, 0, 0, 0.25))',
          overflow: 'hidden',
          fontFamily: 'var(--font-mono, monospace)',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '1.25rem 1.5rem',
            borderBottom: '1px solid var(--color-border-subtle)',
            background: 'var(--color-surface-subtle, var(--color-surface-card))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <div>
            <h3 id="wallet-scan-review-title" className="font-display" style={{ margin: 0, fontSize: '1.2rem', fontFamily: 'var(--font-display, "Jost", sans-serif)', color: 'var(--color-text-main)' }}>
              {t('wallet.review_scanned_title', { count: editedItems.length })}
            </h3>
            <p className="font-mono text-muted text-xs" style={{ margin: '3px 0 0 0', color: 'var(--color-text-muted)' }}>
              {t(reviewItems.some(({ update }) => update) ? 'wallet.review_scan_updates_subtitle' : 'wallet.review_scanned_subtitle')}
            </p>
          </div>
          <button
            type="button"
            autoFocus
            onClick={onClose}
            disabled={isSubmitting}
            aria-label={t('wallet.discard_scan_aria')}
            style={{
              background: 'var(--color-surface-card)',
              border: '1px solid var(--color-border-subtle)',
              borderRadius: '6px',
              color: 'var(--color-text-muted)',
              padding: '4px 8px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            <CloseIcon size={12} color="var(--color-text-muted)" />
          </button>
        </div>

        {/* Body List */}
        <div
          style={{
            padding: '1.5rem',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '1.25rem',
            flex: 1,
            minHeight: 0,
          }}
        >
          {errorMsg && (
            <div
              role="alert"
              style={{
                background: '#FEF2F2',
                border: '1px solid #FECACA',
                borderRadius: '6px',
                padding: '0.6rem 0.8rem',
                color: '#DC2626',
                fontSize: '12px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <AlertTriangleIcon size={14} color="#DC2626" />
              <span>{errorMsg}</span>
            </div>
          )}

          {failures.length > 0 && (
            <div
              role="alert"
              style={{
                background: '#FEF2F2',
                border: '1px solid #FECACA',
                borderRadius: '6px',
                padding: '0.6rem 0.8rem',
                color: '#B91C1C',
                fontSize: '12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
              }}
            >
              {failures.map((failure, index) => (
                <div key={`${failure.filename}-${index}`}>
                  {failure.filename}: {failure.message}
                </div>
              ))}
            </div>
          )}

          {reviewItems.map(({ draft, update }, idx) => {
            const isSelected = selectedIndices.has(idx);
            const typeConf = TICKET_TYPE_CONFIG[draft.ticket_type] || TICKET_TYPE_CONFIG.other;
            const confidenceMap = draft.field_confidence || {};
            const warnings = draft.warnings || [];
            const suggestedTicketId = editedItems[idx]?.suggestedTicketId;
            const suggestedTicket = existingTickets.find((ticket) =>
              ticket.id === suggestedTicketId && ticket.ticket_type === draft.ticket_type
            );

            return (
              <div
                key={idx}
                inert={isSubmitting}
                style={{
                  background: isSelected ? '#FFFFFF' : 'var(--color-surface-card, #F8FAFC)',
                  border: `1px solid ${isSelected ? typeConf.accentBorder : 'var(--color-border, #E2E8F0)'}`,
                  borderRadius: '10px',
                  padding: '1.25rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                  boxShadow: isSelected ? '0 2px 8px rgba(15, 23, 42, 0.06)' : 'none',
                  transition: 'all 0.15s ease',
                }}
              >
                {/* Draft Selection Checkbox & Custom Type Selector */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={isSubmitting}
                      onChange={() => toggleSelect(idx)}
                      style={{ cursor: 'pointer', accentColor: 'var(--color-accent-primary, #1E3A8A)' }}
                    />
                    <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--color-text-primary, #0F172A)' }}>
                      {t('wallet.include_draft', { number: idx + 1 })}
                    </span>
                    {(draft.source_filenames ?? (draft.source_filename ? [draft.source_filename] : [])).length > 0 && (
                      <span style={{ fontSize: '10px', color: 'var(--color-text-muted, #64748B)', overflowWrap: 'anywhere' }}>
                        {(draft.source_filenames ?? [draft.source_filename]).join(' · ')}
                      </span>
                    )}
                  </label>

                  {!update && <div style={{ width: '150px' }}>
                    <CustomSelect<TicketType>
                      value={draft.ticket_type}
                      onChange={(newT) => handleFieldChange(idx, 'ticket_type', newT)}
                      options={typeOptions}
                      label={t('wallet.ticket_type_aria')}
                    />
                  </div>}
                </div>

                {allowTicketAssignment && (
                  <>
                    {suggestedTicket && (
                      <p role="note" style={{ margin: 0, fontSize: '11px', color: 'var(--color-text-muted)' }}>
                        {t('wallet.scan_ai_suggestion', { title: suggestedTicket.title })}
                      </p>
                    )}
                    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px' }}>
                      <span>{t('wallet.scan_ticket_assignment', { number: idx + 1 })}</span>
                      <select
                        aria-label={t('wallet.scan_ticket_assignment', { number: idx + 1 })}
                        value={assignedTicketIds[idx] ?? ''}
                        disabled={isSubmitting}
                        onChange={(event) => {
                          const ticketId = event.target.value || null;
                          setAssignedTicketIds((prev) => prev.map((id, index) => index === idx ? ticketId : id));
                          const ticket = existingTickets.find((candidate) =>
                            candidate.id === ticketId && candidate.ticket_type === draft.ticket_type
                          );
                          const nextUpdate = ticket ? proposeScanUpdate(ticket, draft) : undefined;
                          setSelectedFieldKeys((prev) => prev.map((keys, index) =>
                            index === idx
                              ? nextUpdate?.changes
                                .filter(({ overwrite }) => !overwrite)
                                .map(({ key }) => key) ?? []
                              : keys
                          ));
                        }}
                        style={inputStyle}
                      >
                        <option value="">{t('wallet.scan_create_new_ticket')}</option>
                        {existingTickets
                          .filter((ticket) => ticket.ticket_type === draft.ticket_type)
                          .map((ticket) => <option key={ticket.id} value={ticket.id}>{ticket.title}</option>)}
                      </select>
                    </label>
                  </>
                )}

                {/* Warnings banner if any */}
                {warnings.length > 0 && (
                  <div
                    style={{
                      background: '#FFFBEB',
                      border: '1px solid #FDE68A',
                      borderRadius: '6px',
                      padding: '6px 10px',
                      fontSize: '11px',
                      color: '#B45309',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '2px',
                    }}
                  >
                    {warnings.map((w, wIdx) => (
                      <div key={wIdx} style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                        <AlertTriangleIcon size={12} color="#D97706" />
                        <span>{w === 'wallet.scan_conflicting_fields_omitted' ? t(w) : w}</span>
                      </div>
                    ))}
                  </div>
                )}

                {update ? (
                  <div className="text-xs" style={{ overflowWrap: 'anywhere' }}>
                    <strong>{t('wallet.scan_update_target', { title: update.ticket.title })}</strong>
                    <p>{[
                      update.ticket.holder_name,
                      ticketDateTimeToInput(update.ticket.start_time, update.ticket.start_tz || update.ticket.departure_tz).replace('T', ' '),
                      ].filter(Boolean).join(' · ')}</p>
                    {update.changes.length > 0 ? (
                      <>
                        <dl>
                          {update.changes.map(({ key, label, oldValue, newValue, overwrite }) => (
                            <div key={key} style={{ marginBottom: '0.5rem' }}>
                              <dt>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                                  <input
                                    type="checkbox"
                                    aria-label={t(label)}
                                    checked={selectedFieldKeys[idx]?.includes(key) ?? false}
                                    disabled={isSubmitting}
                                    onChange={() => toggleField(idx, key)}
                                    style={{ cursor: 'pointer', accentColor: 'var(--color-accent-primary, #1E3A8A)' }}
                                  />
                                  <strong>{t(label)}</strong>
                                </label>
                              </dt>
                              <dd style={{ margin: '0 0 0 22px' }}>
                                {overwrite && (
                                  <p style={{ margin: '2px 0', color: 'var(--color-text-muted)' }}>
                                    {t('wallet.scan_existing_value_warning')}
                                  </p>
                                )}
                                {oldValue} → {newValue}
                              </dd>
                            </div>
                          ))}
                        </dl>
                        {(selectedFieldKeys[idx]?.length ?? 0) === 0
                          && <p>{t('wallet.scan_attach_without_changes')}</p>}
                      </>
                    ) : <p>{t('wallet.scan_attach_without_changes')}</p>}
                  </div>
                ) : <>
                {/* Title */}
                <div>
                  <label style={labelStyle}>{t('wallet.field_title')}</label>
                  <input
                    type="text"
                    value={draft.title}
                    onChange={(e) => handleFieldChange(idx, 'title', e.target.value)}
                    style={inputStyle}
                  />
                </div>

                {/* Provider & Booking Reference */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '3px' }}>
                      <label style={labelStyle}>{t('wallet.field_provider')}</label>
                      {confidenceMap.provider != null && (
                        <span style={{ fontSize: '9px', color: '#059669', fontWeight: 600 }}>
                          {t('wallet.confidence_pct', { pct: Math.round(confidenceMap.provider * 100) })}
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      value={draft.provider || ''}
                      onChange={(e) => handleFieldChange(idx, 'provider', e.target.value)}
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '3px' }}>
                      <label style={labelStyle}>{t('wallet.field_reference_pnr')}</label>
                      {confidenceMap.reference_code != null && (
                        <span style={{ fontSize: '9px', color: '#059669', fontWeight: 600 }}>
                          {t('wallet.confidence_pct', { pct: Math.round(confidenceMap.reference_code * 100) })}
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      value={draft.reference_code || ''}
                      onChange={(e) => handleFieldChange(idx, 'reference_code', e.target.value)}
                      style={inputStyle}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <label style={labelStyle}>
                    {t('wallet.field_start_departure_checkin')}
                    <input
                      value={draft.start_time || ''}
                      onChange={(e) => handleFieldChange(idx, 'start_time', e.target.value)}
                      placeholder="YYYY-MM-DDTHH:mm"
                      style={inputStyle}
                    />
                  </label>
                  <label style={labelStyle}>
                    {t('wallet.field_end_arrival_checkout')}
                    <input
                      value={draft.end_time || ''}
                      onChange={(e) => handleFieldChange(idx, 'end_time', e.target.value)}
                      placeholder="YYYY-MM-DDTHH:mm"
                      style={inputStyle}
                    />
                  </label>
                </div>

                {/* Price & Currency */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <label style={labelStyle}>
                    {t('wallet.field_price_paid')}
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={draft.price ?? ''}
                      onChange={(e) =>
                        handleFieldChange(idx, 'price', e.target.value === '' ? null : Number(e.target.value))
                      }
                      style={inputStyle}
                    />
                  </label>
                  <label style={labelStyle}>
                    {t('wallet.field_currency')}
                    <input
                      type="text"
                      maxLength={3}
                      value={draft.currency || ''}
                      onChange={(e) => handleFieldChange(idx, 'currency', e.target.value.toUpperCase() || null)}
                      placeholder="EUR"
                      style={inputStyle}
                    />
                  </label>
                </div>

                {/* Seat/Room & Code */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '10px' }}>
                  <div>
                    <label style={labelStyle}>{t('wallet.field_seat_room')}</label>
                    <input
                      type="text"
                      value={draft.seat_or_room || ''}
                      onChange={(e) => handleFieldChange(idx, 'seat_or_room', e.target.value)}
                      style={inputStyle}
                    />
                  </div>

                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '3px' }}>
                      <label style={labelStyle}>
                        {draft.access_code ? t('wallet.field_door_access_code') : t('wallet.field_decoded_barcode')}
                      </label>
                      {draft.barcode_format && (
                        <span style={{ fontSize: '9px', color: '#0284C7', fontWeight: 600 }}>
                          {draft.barcode_format.toUpperCase()}
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      value={draft.access_code || draft.barcode_value || ''}
                      onChange={(e) =>
                        handleFieldChange(
                          idx,
                          draft.access_code ? 'access_code' : 'barcode_value',
                          e.target.value
                        )
                      }
                      style={{
                        ...inputStyle,
                        color: draft.access_code ? '#B45309' : 'var(--color-text-primary, #0F172A)',
                        fontWeight: draft.access_code ? 700 : 500,
                      }}
                    />
                  </div>
                </div>
                {draft.ticket_type === 'hotel' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                    <label style={labelStyle}>
                      {t('wallet.field_wifi_ssid')}
                      <input
                        type="text"
                        autoComplete="off"
                        value={String(draft.metadata?.wifi_ssid || '')}
                        onChange={(e) => handleMetadataChange(idx, 'wifi_ssid', e.target.value)}
                        style={inputStyle}
                      />
                    </label>
                    <label style={labelStyle}>
                      {t('wallet.field_wifi_password')}
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={String(draft.metadata?.wifi_password || '')}
                        onChange={(e) => handleMetadataChange(idx, 'wifi_password', e.target.value)}
                        style={inputStyle}
                      />
                    </label>
                  </div>
                )}
                </>}
              </div>
            );
          })}

          {/* Raw Text Excerpt Accordion if available */}
          {rawTextExcerpt && (
            <details
              style={{
                background: 'var(--color-surface-card, #F8FAFC)',
                border: '1px solid var(--color-border, #CBD5E1)',
                borderRadius: '8px',
                padding: '0.75rem',
              }}
            >
              <summary
                style={{
                  fontSize: '11px',
                  color: 'var(--color-text-muted, #64748B)',
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
              >
                {t('wallet.inspect_raw_excerpt')}
              </summary>
              <pre
                style={{
                  marginTop: '8px',
                  fontSize: '10px',
                  color: 'var(--color-text-muted, #64748B)',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                  maxHeight: '140px',
                  overflowY: 'auto',
                  background: '#FFFFFF',
                  padding: '8px',
                  borderRadius: '4px',
                  border: '1px solid var(--color-border, #E2E8F0)',
                }}
              >
                {rawTextExcerpt}
              </pre>
            </details>
          )}
        </div>

        {/* Modal Footer Controls */}
        <div
          style={{
            padding: '1rem 1.5rem',
            borderTop: '1px solid var(--color-border, #E2E8F0)',
            background: 'var(--color-surface-card, #F8FAFC)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: '11px', color: 'var(--color-text-muted, #64748B)' }}>
            {t('wallet.drafts_selected_count', { selected: selectedIndices.size, total: editedItems.length })}
          </span>

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              style={{
                background: 'transparent',
                border: '1px solid var(--color-border, #CBD5E1)',
                borderRadius: '6px',
                color: 'var(--color-text-muted, #64748B)',
                padding: '6px 14px',
                fontSize: '11px',
                cursor: 'pointer',
              }}
            >
              {t('wallet.cancel_upper')}
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={isSubmitting || selectedIndices.size === 0}
              style={{
                background: 'var(--color-accent-primary, #1E3A8A)',
                border: 'none',
                borderRadius: '6px',
                color: '#FFFFFF',
                padding: '6px 18px',
                fontSize: '11px',
                fontWeight: 700,
                cursor: isSubmitting || selectedIndices.size === 0 ? 'not-allowed' : 'pointer',
                boxShadow: '0 2px 6px rgba(30, 58, 138, 0.25)',
              }}
            >
              {isSubmitting ? t('wallet.persisting_to_wallet') : t(confirmLabel, { count: selectedIndices.size })}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
