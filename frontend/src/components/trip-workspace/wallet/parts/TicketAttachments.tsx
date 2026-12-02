"use client";

import React, { useState } from 'react';
import { TicketAttachment, TripTicket } from '@/hooks/useTripTickets';
import { DocumentIcon, TrashIcon, UploadIcon } from '@/components/icons';
import { useTranslation } from '@/hooks/useTranslation';
import { getApiBaseUrl, getAuthToken } from '@/utils/api';

const ACCENT: React.CSSProperties = {
  background: '#F0F9FF',
  border: '1px solid #BAE6FD',
  color: '#0284C7',
  borderRadius: '6px',
  padding: '8px 12px',
  fontSize: '11px',
  fontFamily: 'var(--font-mono)',
  fontWeight: 600,
};

const VISUALLY_HIDDEN: React.CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
};

// Splits "name.ext" so the extension survives truncation; null when there is no usable extension.
function splitExtension(filename: string): { stem: string; ext: string } | null {
  const dot = filename.lastIndexOf('.');
  const extLength = filename.length - dot - 1;
  if (dot <= 0 || extLength < 1 || extLength > 5) return null;
  return { stem: filename.slice(0, dot), ext: filename.slice(dot) };
}

function renderFilename(filename: string) {
  const ellipsis: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 };
  const parts = splitExtension(filename);
  if (!parts) {
    return <span style={{ ...ellipsis, flex: 1 }}>{filename}</span>;
  }
  return (
    <span style={{ display: 'flex', flex: 1, minWidth: 0 }}>
      <span style={{ ...ellipsis, flex: '0 1 auto' }}>{parts.stem}</span>
      <span style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>{parts.ext}</span>
    </span>
  );
}

interface TicketAttachmentsProps {
  ticket: TripTicket;
  onAttachFile: (ticketId: string, file: File) => Promise<unknown>;
  onDeleteAttachment?: (ticketId: string, attachmentId: string) => Promise<void>;
}

export function TicketAttachments({ ticket, onAttachFile, onDeleteAttachment }: TicketAttachmentsProps) {
  const { t } = useTranslation();
  const [isUploading, setIsUploading] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isFileFocused, setIsFileFocused] = useState(false);
  const [error, setError] = useState<{ ticketId: string; message: string } | null>(null);

  const uploadAttachment = async (file: File) => {
    setIsUploading(true);
    setError(null);
    try {
      await onAttachFile(ticket.id, file);
    } catch (err) {
      setError({ ticketId: ticket.id, message: err instanceof Error ? err.message : 'Upload failed.' });
    } finally {
      setIsUploading(false);
    }
  };

  const deleteAttachment = async (attachment: TicketAttachment) => {
    setError(null);
    setIsDeleting(true);
    try {
      await onDeleteAttachment?.(ticket.id, attachment.id);
    } catch (err) {
      setError({ ticketId: ticket.id, message: err instanceof Error ? err.message : t('wallet.err_delete_failed') });
    } finally {
      setIsDeleting(false);
    }
  };

  const openAttachment = async (attachment: TicketAttachment) => {
    setError(null);
    // Open synchronously in the click handler, before any await, or popup blockers reject it.
    const tab = window.open('', '_blank');
    try {
      const token = getAuthToken();
      const response = await fetch(
        `${getApiBaseUrl()}/trips/${ticket.trip_id}/tickets/${ticket.id}/attachments/${attachment.id}`,
        { headers: token ? { Authorization: `Bearer ${token}` } : {} }
      );
      if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}).`);
      const url = URL.createObjectURL(await response.blob());
      if (tab) {
        tab.location.href = url;
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = attachment.filename;
        link.click();
      }
      // The new tab needs the URL while it loads.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      tab?.close();
      setError({ ticketId: ticket.id, message: err instanceof Error ? err.message : 'Download failed.' });
    }
  };

  return (
    <div
      style={{ width: '100%', display: 'grid', gap: '8px' }}
      aria-busy={isUploading || isDeleting}
      // Cards are clickable containers; keep attachment clicks from reaching them.
      onClick={(e) => e.stopPropagation()}
    >
      {ticket.attachments?.map((attachment) => (
        <div key={attachment.id} style={{ display: 'flex', gap: '6px', minWidth: 0 }}>
          <button
            type="button"
            onClick={() => void openAttachment(attachment)}
            title={attachment.filename}
            aria-label={attachment.filename}
            style={{
              ...ACCENT,
              flex: 1,
              width: '100%',
              minWidth: 0,
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              textAlign: 'left',
              cursor: 'pointer',
            }}
          >
            <DocumentIcon size={14} color="#0284C7" style={{ flexShrink: 0 }} />
            {renderFilename(attachment.filename)}
          </button>
          {onDeleteAttachment && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm(t('wallet.confirm_remove_attachment', { filename: attachment.filename }))) {
                  void deleteAttachment(attachment);
                }
              }}
              disabled={isDeleting}
              aria-label={t('wallet.remove_attachment_aria', { filename: attachment.filename })}
              title={t('wallet.remove_attachment_aria', { filename: attachment.filename })}
              style={{ ...ACCENT, cursor: isDeleting ? 'wait' : 'pointer', padding: '8px' }}
            >
              <TrashIcon size={14} color="#B91C1C" />
            </button>
          )}
        </div>
      ))}
      <label
        style={{
          ...ACCENT,
          position: 'relative',
          boxSizing: 'border-box',
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '6px',
          cursor: isUploading ? 'wait' : 'pointer',
          opacity: isUploading ? 0.6 : 1,
          outline: isFileFocused ? '2px solid #0284C7' : 'none',
          outlineOffset: '2px',
        }}
      >
        <UploadIcon size={12} color="#0284C7" />
        {t('wallet.attach_doc_btn')}
        <input
          type="file"
          accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.pkpass"
          disabled={isUploading}
          onFocus={() => setIsFileFocused(true)}
          onBlur={() => setIsFileFocused(false)}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void uploadAttachment(file);
          }}
          style={VISUALLY_HIDDEN}
        />
      </label>
      {error?.ticketId === ticket.id && (
        <p role="alert" style={{ margin: 0, fontSize: '11px', color: 'var(--color-danger)' }}>
          {error.message}
        </p>
      )}
    </div>
  );
}
