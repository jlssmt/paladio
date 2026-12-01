import React from 'react';
import { expect, test } from '@playwright/experimental-ct-react';
import { ScanReviewModal } from '../../src/components/trip-workspace/wallet/modals/ScanReviewModal';
import type { TravelDocumentDraft } from '../../src/hooks/useTripTickets';

test('masks Wi-Fi password review and only confirms edits on explicit import', async ({ mount, page }) => {
  const draft: TravelDocumentDraft = {
    ticket_type: 'hotel',
    title: 'Synthetic Hotel',
    status: 'confirmed',
    metadata: {
      wifi_ssid: 'Synthetic Guest Network',
      wifi_password: 'TEST_ONLY_WIFI_VALUE',
    },
    field_confidence: {},
    warnings: [],
  };
  let confirmedDrafts: TravelDocumentDraft[] | undefined;

  await mount(
    <ScanReviewModal
      isOpen
      onClose={() => {}}
      drafts={[draft]}
      onConfirmDrafts={async (drafts) => { confirmedDrafts = drafts; }}
    />
  );

  const passwordInput = page.getByLabel('WIFI PASSWORD');
  await expect(passwordInput).toHaveAttribute('type', 'password');
  await expect(passwordInput).toHaveValue('TEST_ONLY_WIFI_VALUE');
  await passwordInput.fill('UPDATED_TEST_ONLY_VALUE');
  expect(confirmedDrafts).toBeUndefined();

  await page.getByRole('button', { name: /confirm/i }).click();
  expect(confirmedDrafts?.[0].metadata.wifi_password).toBe('UPDATED_TEST_ONLY_VALUE');
});
