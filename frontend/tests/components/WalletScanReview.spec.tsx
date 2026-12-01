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
  let confirmedDraft: TravelDocumentDraft | undefined;

  await mount(
    <ScanReviewModal
      isOpen
      onClose={() => {}}
      items={[{ draft }]}
      existingTickets={[]}
      onConfirmDraft={async (item) => { confirmedDraft = item.draft; }}
    />
  );

  const passwordInput = page.getByLabel('WIFI PASSWORD');
  await expect(passwordInput).toHaveAttribute('type', 'password');
  await expect(passwordInput).toHaveValue('TEST_ONLY_WIFI_VALUE');
  await passwordInput.fill('UPDATED_TEST_ONLY_VALUE');
  expect(confirmedDraft).toBeUndefined();

  await page.getByRole('button', { name: 'CONFIRM & ADD (1)' }).click();
  expect(confirmedDraft?.metadata.wifi_password).toBe('UPDATED_TEST_ONLY_VALUE');
});
