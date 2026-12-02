"use client";

import React from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { useDeviceLocation } from '@/contexts/LocationContext';

export function LocationToggle() {
  const { t } = useTranslation();
  const { enabled, toggle } = useDeviceLocation();
  const label = enabled ? t('location.toggle_on') : t('location.toggle_off');

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={enabled}
      title={label}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '5px 10px',
        borderRadius: '9999px',
        border: `1px solid ${enabled ? 'var(--color-accent-primary)' : 'var(--color-border)'}`,
        background: enabled ? 'rgba(15, 76, 92, 0.12)' : 'var(--color-bg-main)',
        color: enabled ? 'var(--color-accent-primary)' : 'var(--color-text-muted)',
        fontFamily: 'inherit',
        fontSize: '11px',
        fontWeight: 600,
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        transition: 'all 0.15s ease',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: '6px',
          height: '6px',
          borderRadius: '50%',
          background: enabled ? 'var(--color-accent-primary)' : 'var(--color-text-muted)',
          opacity: enabled ? 1 : 0.5,
        }}
      />
      {label}
    </button>
  );
}
