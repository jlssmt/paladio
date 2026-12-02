"use client";

import React, { useState, useRef, useEffect, KeyboardEvent } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { notify } from '@/utils/notify';
import { LLMConfigResponse } from '@/utils/api';
import { AgentAttachmentChoice, PhotoMode } from './types/agent';
import { useSpeechInput } from './useSpeechInput';
import styles from './AgentDock.module.css';

interface AgentComposerProps {
  onSendMessage: (
    message: string,
    attachmentIds?: string[],
    attachmentChoice?: AgentAttachmentChoice
  ) => void;
  onCancel: () => void;
  isWorking: boolean;
  disabled?: boolean;
  uploadAttachment?: (file: File) => Promise<string>;
  llmConfig?: LLMConfigResponse | null;
}

interface PendingAttachment {
  id: string;
  file: File;
  previewUrl: string;
  uploadId?: string;
  error?: string;
}

const QUICK_PROMPTS = [
  { labelKey: 'trip_agent.quick_optimize_day', prompt: 'Optimize the current day route for minimum walking time and open hours.' },
  { labelKey: 'trip_agent.quick_fit_budget', prompt: 'Review our stops and recommend cheaper alternatives to fit our budget.' },
  { labelKey: 'trip_agent.quick_fix_issues', prompt: 'Check our itinerary for opening hour conflicts and pacing issues, then propose fixes.' },
  { labelKey: 'trip_agent.quick_rainy_day', prompt: 'Suggest indoor cultural stops for a rainy day.' },
  { labelKey: 'trip_agent.quick_add_dinner', prompt: 'Find an authentic local dinner spot near our last stop and add it to our schedule.' },
];

const MAX_ATTACHMENTS = 3;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_COMPOSER_HEIGHT = 120;

export function AgentComposer({
  onSendMessage,
  onCancel,
  isWorking,
  disabled,
  uploadAttachment,
  llmConfig,
}: AgentComposerProps) {
  const { t, locale } = useTranslation();
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [photoMode, setPhotoMode] = useState<PhotoMode>('ocr');
  const [visionDestinationId, setVisionDestinationId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const attachmentsRef = useRef(attachments);
  const { supported: speechSupported, listening: isListening, toggle: toggleListening, stop: stopListening } =
    useSpeechInput(locale, text, setText);

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  useEffect(() => {
    return () => {
      attachmentsRef.current.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl));
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;

    const handlePointerDown = (event: globalThis.PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [menuOpen]);

  const send = (
    message: string,
    attachmentIds?: string[],
    attachmentChoice?: AgentAttachmentChoice
  ) => {
    stopListening();
    onSendMessage(message, attachmentIds, attachmentChoice);
  };

  // Auto-grow textarea, scrolling only once the content exceeds the max height
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = 'auto';
      const contentHeight = textarea.scrollHeight;
      textarea.style.height = `${Math.min(contentHeight, MAX_COMPOSER_HEIGHT)}px`;
      textarea.style.overflowY = contentHeight > MAX_COMPOSER_HEIGHT ? 'auto' : 'hidden';
    }
  }, [text]);

  const isUploading = attachments.some((attachment) => !attachment.uploadId && !attachment.error);
  const readyIds = attachments
    .filter((attachment) => attachment.uploadId)
    .map((attachment) => attachment.uploadId as string);
  const destination = llmConfig?.vision_destination ?? null;
  const canUseVision = Boolean(destination?.id && destination.origin);
  const visionDestinationCurrent =
    photoMode === 'vision' &&
    canUseVision &&
    visionDestinationId === destination?.id;
  const canSend =
    !isWorking &&
    !disabled &&
    !isUploading &&
    attachments.every((attachment) => attachment.uploadId) &&
    (photoMode !== 'vision' || visionDestinationCurrent) &&
    (text.trim().length > 0 || readyIds.length > 0);
  const visionProviderName =
    llmConfig?.supported_providers?.[llmConfig.provider]?.name || llmConfig?.provider || '';
  const destinationKind = destination
    ? t(`trip_agent.photo_mode_destination_${destination.scope}`)
    : '';

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || !uploadAttachment) return;

    const files = Array.from(fileList);
    const room = MAX_ATTACHMENTS - attachments.length;
    if (room <= 0) {
      notify.info(t('trip_agent.attach_photo'), t('trip_agent.attachments_limit', { count: MAX_ATTACHMENTS }));
      return;
    }

    const accepted: File[] = [];
    for (const file of files.slice(0, room)) {
      if (!file.type.startsWith('image/')) {
        notify.warning(t('trip_agent.attach_photo'), t('trip_agent.attachment_unsupported'));
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        notify.warning(t('trip_agent.attach_photo'), t('trip_agent.attachment_too_large'));
        continue;
      }
      accepted.push(file);
    }
    if (files.length > room) {
      notify.info(t('trip_agent.attach_photo'), t('trip_agent.attachments_limit', { count: MAX_ATTACHMENTS }));
    }
    if (accepted.length === 0) return;
    if (attachments.length === 0) {
      setPhotoMode('ocr');
      setVisionDestinationId(null);
    }

    const pending = accepted.map((file, index) => ({
      id: `att_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 7)}`,
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    setAttachments((prev) => [...prev, ...pending]);

    await Promise.all(
      pending.map(async (attachment) => {
        try {
          const uploadId = await uploadAttachment(attachment.file);
          setAttachments((prev) =>
            prev.map((item) => (item.id === attachment.id ? { ...item, uploadId } : item))
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : t('trip_agent.attachment_upload_failed');
          setAttachments((prev) =>
            prev.map((item) => (item.id === attachment.id ? { ...item, error: message } : item))
          );
          notify.error(t('trip_agent.attachment_upload_failed'), message);
        }
      })
    );
  };

  const removeAttachment = (id: string) => {
    const attachment = attachments.find((item) => item.id === id);
    if (attachment) URL.revokeObjectURL(attachment.previewUrl);
    const remaining = attachments.filter((item) => item.id !== id);
    setAttachments(remaining);
    if (remaining.length === 0) {
      setPhotoMode('ocr');
      setVisionDestinationId(null);
    }
  };

  const clearAttachments = () => {
    attachments.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl));
    setAttachments([]);
    setPhotoMode('ocr');
    setVisionDestinationId(null);
  };

  const handleSend = () => {
    if (!canSend) return;

    const trimmed = text.trim();

    // Handle slash commands only for plain text messages.
    let finalMessage = trimmed;
    if (attachments.length === 0) {
      if (trimmed === '/optimize') {
        finalMessage = 'Optimize the route for the currently selected day.';
      } else if (trimmed === '/budget') {
        finalMessage = 'Analyze our budget and recommend stops to reduce overall cost.';
      } else if (trimmed === '/issues') {
        finalMessage = 'Validate the itinerary and report any timing or scheduling conflicts.';
      } else if (trimmed === '/undo') {
        finalMessage = 'Undo the last change made to the itinerary.';
      }
    }

    const attachmentChoice: AgentAttachmentChoice | undefined =
      readyIds.length > 0
        ? photoMode === 'vision' && llmConfig && visionDestinationCurrent
          ? {
              mode: 'vision',
              provider: llmConfig.provider,
              model: llmConfig.model,
              destinationId: visionDestinationId ?? undefined,
            }
          : { mode: 'ocr' }
        : undefined;

    send(finalMessage, readyIds.length > 0 ? readyIds : undefined, attachmentChoice);
    setText('');
    clearAttachments();
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === 'ArrowDown'
        ? (current + 1) % items.length
        : (current <= 0 ? items.length : current) - 1;
    items[next]?.focus();
  };

  const openPicker = (input: HTMLInputElement | null) => {
    setMenuOpen(false);
    input?.click();
  };

  return (
    <div className={styles.dockComposer}>
      <div className={styles.quickChipsRow}>
        {QUICK_PROMPTS.map((qp, idx) => (
          <button
            key={idx}
            type="button"
            className={styles.quickChip}
            onClick={() => send(qp.prompt)}
            disabled={isWorking || disabled}
          >
            {t(qp.labelKey)}
          </button>
        ))}
      </div>

      {attachments.length > 0 && (
        <div className={styles.attachmentRow}>
          {attachments.map((attachment) => (
            <div
              key={attachment.id}
              className={styles.attachmentChip}
              data-state={attachment.error ? 'error' : attachment.uploadId ? 'ready' : 'uploading'}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className={styles.attachmentThumb}
                src={attachment.previewUrl}
                alt={attachment.file.name}
              />
              {!attachment.uploadId && !attachment.error && (
                <span
                  className={styles.attachmentSpinner}
                  role="status"
                  aria-label={t('trip_agent.attachment_uploading')}
                />
              )}
              {attachment.error && (
                <span className={styles.attachmentError} title={attachment.error}>
                  !
                </span>
              )}
              <button
                type="button"
                className={styles.attachmentRemove}
                onClick={() => removeAttachment(attachment.id)}
                aria-label={t('trip_agent.attachment_remove', { name: attachment.file.name })}
                title={t('trip_agent.attachment_remove', { name: attachment.file.name })}
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                  <line x1="5" y1="5" x2="19" y2="19" />
                  <line x1="19" y1="5" x2="5" y2="19" />
                </svg>
              </button>
            </div>
          ))}
        </div>
      )}

      {attachments.length > 0 && (
        <div className={styles.attachmentModeRow}>
          <span className={styles.attachmentModeLabel}>
            {t('trip_agent.photo_mode_label')}
          </span>
          <div
            className={styles.attachmentModeToggle}
            role="group"
            aria-label={t('trip_agent.photo_mode_label')}
          >
            <button
              type="button"
              className={`${styles.attachmentModeBtn} ${photoMode === 'ocr' ? styles.attachmentModeBtnActive : ''}`}
              aria-pressed={photoMode === 'ocr'}
              onClick={() => setPhotoMode('ocr')}
              disabled={isWorking}
            >
              {t('trip_agent.photo_mode_ocr')}
            </button>
            <button
              type="button"
              className={`${styles.attachmentModeBtn} ${photoMode === 'vision' ? styles.attachmentModeBtnActive : ''}`}
              aria-pressed={photoMode === 'vision'}
              onClick={() => {
                setPhotoMode('vision');
                setVisionDestinationId(destination?.id ?? null);
              }}
              disabled={isWorking || !canUseVision}
              title={
                canUseVision && destination
                  ? t('trip_agent.photo_mode_vision_title', {
                      provider: visionProviderName,
                      model: llmConfig?.model || '',
                      destination: destination.origin,
                    })
                  : llmConfig
                    ? t('trip_agent.photo_mode_vision_unavailable')
                    : t('trip_agent.photo_mode_model_loading')
              }
            >
              {t('trip_agent.photo_mode_vision')}
            </button>
          </div>
          {photoMode === 'ocr' ? (
            <p className={styles.attachmentModeHint}>
              {t('trip_agent.photo_mode_ocr_hint')}
            </p>
          ) : visionDestinationCurrent && llmConfig && destination ? (
            <p className={styles.attachmentModeHint}>
              {t(
                destination.leaves_server
                  ? 'trip_agent.photo_mode_vision_hint'
                  : 'trip_agent.photo_mode_vision_local_hint',
                {
                  count: attachments.length,
                  provider: visionProviderName,
                  model: llmConfig.model,
                  destination: destination.origin,
                  kind: destinationKind,
                }
              )}
            </p>
          ) : (
            <p className={`${styles.attachmentModeHint} ${styles.attachmentModeHintWarning}`}>
              {t('trip_agent.photo_mode_vision_changed')}
            </p>
          )}
        </div>
      )}

      <div className={styles.composerInputWrap}>
        <textarea
          ref={textareaRef}
          className={styles.composerTextarea}
          value={text}
          onChange={(e) => {
            if (isListening) stopListening();
            setText(e.target.value);
          }}
          onKeyDown={handleKeyDown}
          placeholder={isWorking ? t('trip_agent.agent_working') : t('trip_agent.ask_placeholder')}
          rows={1}
          disabled={disabled}
        />

        {uploadAttachment && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              disabled={disabled || isWorking}
              onChange={(e) => {
                void handleFiles(e.target.files);
                e.target.value = '';
              }}
              style={{ display: 'none' }}
              tabIndex={-1}
              aria-hidden="true"
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              disabled={disabled || isWorking}
              onChange={(e) => {
                void handleFiles(e.target.files);
                e.target.value = '';
              }}
              style={{ display: 'none' }}
              tabIndex={-1}
              aria-hidden="true"
            />
            <div className={styles.photoMenuWrap} ref={menuRef}>
              <button
                ref={menuButtonRef}
                type="button"
                className={styles.micBtn}
                onClick={() => setMenuOpen((open) => !open)}
                disabled={disabled || isWorking}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={t('trip_agent.attach_photo')}
                title={t('trip_agent.attach_photo')}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <circle cx="8.5" cy="10.5" r="1.5" />
                  <path d="M21 15l-5-5L5 21" />
                </svg>
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  className={`paladio-popover ${styles.attachMenu}`}
                  data-origin="bottom-right"
                  aria-label={t('trip_agent.attach_photo')}
                  onKeyDown={handleMenuKeyDown}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.attachMenuItem}
                    onClick={() => openPicker(cameraInputRef.current)}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z" />
                      <circle cx="12" cy="13" r="3" />
                    </svg>
                    {t('trip_agent.attach_camera')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.attachMenuItem}
                    onClick={() => openPicker(fileInputRef.current)}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="3" y="5" width="18" height="14" rx="2" />
                      <circle cx="8.5" cy="10.5" r="1.5" />
                      <path d="M21 15l-5-5L5 21" />
                    </svg>
                    {t('trip_agent.attach_gallery')}
                  </button>
                </div>
              )}
            </div>
          </>
        )}

        {speechSupported && (
          <button
            type="button"
            className={`${styles.micBtn} ${isListening ? styles.micBtnActive : ''}`}
            onClick={toggleListening}
            disabled={disabled}
            aria-pressed={isListening}
            aria-label={isListening ? t('trip_agent.voice_stop') : t('trip_agent.voice_start')}
            title={isListening ? t('trip_agent.voice_stop') : t('trip_agent.voice_start')}
          >
            {isListening ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="9" y="2" width="6" height="12" rx="3" />
                <path d="M5 10v2a7 7 0 0 0 14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="22" />
              </svg>
            )}
          </button>
        )}

        {isWorking ? (
          <button
            type="button"
            className={styles.cancelBtn}
            onClick={onCancel}
            title={t('trip_agent.cancel_generation')}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <rect x="6" y="6" width="12" height="12" rx="2" />
            </svg>
          </button>
        ) : (
          <button
            type="button"
            className={styles.sendBtn}
            onClick={handleSend}
            disabled={!canSend}
            title={t('trip_agent.send_message')}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="12" y1="19" x2="12" y2="5" />
              <polyline points="5 12 12 5 19 12" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
