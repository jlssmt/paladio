"use client";

import React, { useEffect, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { fetchDomainSettingsApi, updateDomainSettingsApi, type SwarmConfigData } from '@/utils/api';
import { notify } from '@/utils/notify';
import { LlmConfigCard } from '../LlmConfigCard';
import { SettingsCardFrame } from '../SettingsCardFrame';
import { SettingsHeader } from '../SettingsHeader';

interface IntelligenceSectionProps {
  onBackToOverview: () => void;
  subTab?: 'llm';
  isAdmin?: boolean;
}

export function IntelligenceSection({
  onBackToOverview,
  subTab = 'llm',
  isAdmin = false,
}: IntelligenceSectionProps) {
  const { t } = useTranslation();

  if (!isAdmin) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
      <SettingsHeader
        title={t('config.llm_header_title')}
        onBackToOverview={onBackToOverview}
      />

      {subTab === 'llm' && (
        <>
          <LlmConfigCard />
          <WalletImportSettings />
        </>
      )}
    </div>
  );
}

type ImportMode = SwarmConfigData['wallet_import_mode'];

function WalletImportSettings() {
  const { t } = useTranslation();
  const [mode, setMode] = useState<ImportMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let ignore = false;
    fetchDomainSettingsApi<SwarmConfigData>('swarm')
      .then(({ config }) => {
        if (!ignore) setMode(config.wallet_import_mode ?? 'rules');
      })
      .catch(() => {
        if (!ignore) setLoadFailed(true);
      });
    return () => {
      ignore = true;
    };
  }, []);

  const changeMode = async (next: ImportMode) => {
    setSaving(true);
    try {
      const { config } = await updateDomainSettingsApi<SwarmConfigData>('swarm', {
        wallet_import_mode: next,
      });
      setMode(config.wallet_import_mode);
    } catch {
      notify.error(t('config.wallet_import_title'), t('config.wallet_import_save_failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCardFrame title="config.wallet_import_title" subtitle="config.wallet_import_privacy">
      <select
        aria-label={t('config.wallet_import_title')}
        value={mode ?? ''}
        disabled={mode === null || saving}
        onChange={(event) => void changeMode(event.target.value === 'llm' ? 'llm' : 'rules')}
        style={{
          padding: '6px 12px',
          borderRadius: '8px',
          border: '1px solid var(--color-border)',
          backgroundColor: 'var(--color-surface-card)',
          color: 'var(--color-text-primary)',
          fontSize: '13px',
        }}
      >
        {mode === null && (
          <option value="">{loadFailed ? t('config.wallet_import_load_failed') : '…'}</option>
        )}
        <option value="rules">{t('config.wallet_import_rules')}</option>
        <option value="llm">{t('config.wallet_import_llm')}</option>
      </select>
    </SettingsCardFrame>
  );
}
