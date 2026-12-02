"use client";

import React from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { useDeviceLocation } from '@/contexts/LocationContext';
import { CrosshairIcon } from './icons';
import styles from './LocationToggle.module.css';

export function LocationToggle() {
  const { t } = useTranslation();
  const { enabled, toggle } = useDeviceLocation();
  const label = enabled ? t('location.toggle_on') : t('location.toggle_off');

  return (
    <button
      type="button"
      data-testid="location-toggle"
      onClick={toggle}
      aria-pressed={enabled}
      aria-label={label}
      title={label}
      className={styles.toggle}
      onMouseEnter={(e) => {
        if (!enabled) e.currentTarget.style.borderColor = 'var(--color-accent-teal-deep, #0F4C5C)';
      }}
      onMouseLeave={(e) => {
        if (!enabled) e.currentTarget.style.borderColor = 'var(--color-border)';
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '6px',
        minWidth: '32px',
        height: '32px',
        borderRadius: 'var(--radius-sm)',
        border: `1px solid ${enabled ? '#2563EB' : 'var(--color-border)'}`,
        background: enabled ? '#2563EB' : 'var(--color-bg-main)',
        color: enabled ? '#FFFFFF' : 'var(--color-text-primary)',
        fontFamily: 'var(--font-mono)',
        fontSize: '0.75rem',
        fontWeight: 600,
        boxShadow: 'var(--shadow-sm)',
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        flexShrink: 0,
        transition: 'all 0.2s ease',
      }}
    >
      <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
        <CrosshairIcon size={12} />
        {enabled && (
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              width: '4px',
              height: '4px',
              borderRadius: '50%',
              background: 'currentColor',
            }}
          />
        )}
      </span>
      <span className={styles.label}>{label}</span>
    </button>
  );
}
