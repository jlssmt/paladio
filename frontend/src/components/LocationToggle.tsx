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
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '6px',
        minWidth: '40px',
        minHeight: '40px',
        padding: '0 10px',
        borderRadius: '9999px',
        border: `1px solid ${enabled ? '#2563EB' : 'var(--color-border)'}`,
        background: enabled ? '#2563EB' : 'var(--color-bg-main)',
        color: enabled ? '#FFFFFF' : 'var(--color-text-muted)',
        fontFamily: 'inherit',
        fontSize: '11px',
        fontWeight: 600,
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        flexShrink: 0,
        transition: 'all 0.15s ease',
      }}
    >
      <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
        <CrosshairIcon size={18} />
        {enabled && (
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              width: '5px',
              height: '5px',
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
