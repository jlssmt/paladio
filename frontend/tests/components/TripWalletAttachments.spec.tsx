import { expect, test } from '@playwright/experimental-ct-react';
import { TripWalletView } from '../../src/components/trip-workspace/wallet/TripWalletView';

test('Wallet retains the scan upload, retries only unsaved drafts, and attaches directly', async ({ mount, page }) => {
  const draft = {
    ticket_type: 'transit',
    title: 'FlixBus: Berlin → Hamburg',
    provider: 'FlixBus',
    reference_code: '3047261589',
    start_time: '2026-03-20T23:45:00',
    end_time: '2026-03-21T03:05:00',
    metadata: { origin_station: 'Berlin', destination_station: 'Hamburg' },
    field_confidence: {},
    warnings: [],
  };
  const original = { id: 'original', filename: 'flixbus.pdf', mime_type: 'application/pdf' };
  const posted: { title: string; upload_id?: string }[] = [];
  const scannedFiles: string[] = [];
  const scannedBodies: string[] = [];
  const uploadedAttachments: string[] = [];
  const deleted: string[] = [];
  let failNextDelete = true;
  const cors = { 'access-control-allow-origin': '*' };
  await page.route('**/api/trips/wallet-test/tickets**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, DELETE' },
      });
    }
    if (request.method() === 'DELETE') {
      deleted.push(path);
      if (failNextDelete) {
        failNextDelete = false;
        return route.fulfill({ status: 500, headers: cors, json: { detail: 'Temporary delete failure' } });
      }
      return route.fulfill({ status: 204, headers: cors });
    }
    if (path.endsWith('/scan')) {
      const body = request.postData() ?? '';
      const filename = /filename="([^"]+)"/.exec(body)?.[1] ?? '';
      scannedFiles.push(filename);
      scannedBodies.push(body);
      if (filename === 'duplicate.pdf') {
        return route.fulfill({ status: 409, headers: cors, json: { detail: 'wallet_duplicate_document' } });
      }
      if (filename === 'card.pdf') {
        return route.fulfill({ status: 422, headers: cors, json: { detail: 'Unreadable PDF' } });
      }
      return route.fulfill({
        headers: cors,
        json: { upload_id: 'staged-pdf', drafts: [draft, { ...draft, title: 'Return trip' }] },
      });
    }
    if (path.endsWith('/attachments')) {
      expect(path).toContain('/outbound/attachments');
      const name = /filename="([^"]+)"/.exec(request.postData() ?? '')?.[1] ?? 'upload.pdf';
      uploadedAttachments.push(name);
      return route.fulfill({ status: 201, headers: cors, json: { ...original, id: name, filename: name } });
    }
    if (path.endsWith('/attachments/original')) {
      // Headless Chromium downloads PDFs rather than rendering them, so serve text to exercise the new tab.
      return route.fulfill({ headers: cors, contentType: 'text/plain', body: 'original attachment' });
    }
    if (request.method() === 'POST') {
      const ticket = request.postDataJSON();
      posted.push(ticket);
      if (posted.length === 2) {
        return route.fulfill({ status: 500, headers: cors, json: { detail: 'Temporary save failure' } });
      }
      return route.fulfill({
        status: 201,
        headers: cors,
        json: {
          ...ticket,
          id: ticket.title === draft.title ? 'outbound' : 'return',
          trip_id: 'wallet-test',
          attachments: ticket.upload_id ? [original] : [],
        },
      });
    }
    return route.fulfill({ headers: cors, json: [] });
  });

  const wallet = await mount(<TripWalletView tripId="wallet-test" />);
  await wallet.locator('input[type=file]').setInputFiles({
    name: 'flixbus.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF'),
  });
  const review = page.getByRole('dialog');
  const outboundDraft = review.locator(`input[value="${draft.title}"]`);
  await expect(outboundDraft).toBeVisible();
  await review.getByRole('button', { name: 'CONFIRM & ADD (2)' }).click();
  await expect(review.getByText('Failed to import drafts to wallet')).toBeVisible();
  await expect(outboundDraft).toHaveCount(0);
  await review.getByRole('button', { name: 'CONFIRM & ADD (1)' }).click();
  await expect(review).toHaveCount(0);
  expect(posted).toMatchObject([
    {
      title: draft.title,
      upload_id: 'staged-pdf',
      start_time: draft.start_time,
      end_time: draft.end_time,
      reference_code: draft.reference_code,
    },
    { title: 'Return trip', upload_id: 'staged-pdf' },
    { title: 'Return trip', upload_id: 'staged-pdf' },
  ]);

  // Card-level: upload and open directly on the ticket card, without the detail modal.
  const outboundCard = wallet.getByRole('article', { name: /FlixBus: Berlin/ });
  await outboundCard.getByLabel('+ ATTACH DOC').setInputFiles({
    name: 'duplicate.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-duplicate'),
  });
  await expect(outboundCard.getByRole('alert')).toHaveText('Duplicate document skipped.');
  expect(uploadedAttachments).toEqual([]);
  expect(scannedFiles.at(-1)).toBe('duplicate.pdf');
  expect(scannedBodies.at(-1)).toContain('name="ticket_id"');
  expect(scannedBodies.at(-1)).toContain('\r\n\r\noutbound\r\n');

  await outboundCard.getByLabel('+ ATTACH DOC').setInputFiles({
    name: 'card.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF'),
  });
  const cardRow = outboundCard.getByRole('button', { name: 'card.pdf' });
  await expect(cardRow).toBeVisible();
  expect(uploadedAttachments).toContain('card.pdf');
  // The extension sits directly after a short stem rather than at the row's right edge.
  const stemBox = await cardRow.getByText('card', { exact: true }).boundingBox();
  const extBox = await cardRow.getByText('.pdf', { exact: true }).boundingBox();
  expect(Math.abs(extBox!.x - (stemBox!.x + stemBox!.width))).toBeLessThanOrEqual(2);
  const longName = 'Boarding-pass-with-a-very-long-filename-for-layout-check.pdf';
  await outboundCard.getByLabel('+ ATTACH DOC').setInputFiles({
    name: longName, mimeType: 'application/pdf', buffer: Buffer.from('%PDF'),
  });
  const longRow = outboundCard.getByRole('button', { name: longName });
  await expect(longRow).toHaveAttribute('title', longName);
  await expect(longRow.getByText('.pdf', { exact: true })).toBeVisible();
  const cardPopup = page.waitForEvent('popup');
  await outboundCard.getByRole('button', { name: 'flixbus.pdf', exact: true }).click();
  await expect(await cardPopup).toHaveURL(/^blob:/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Detail modal: the same attachment actions are available from the ticket's options menu.
  await outboundCard.getByRole('button', { name: 'Ticket options' }).click();
  await outboundCard.getByRole('button', { name: 'View Pass' }).click();
  const details = page.getByRole('dialog');
  const modalPopup = page.waitForEvent('popup');
  await details.getByRole('button', { name: 'flixbus.pdf', exact: true }).click();
  await expect(await modalPopup).toHaveURL(/^blob:/);
  await details.getByLabel('+ ATTACH DOC').setInputFiles({
    name: 'extra.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF'),
  });
  await expect(details.getByRole('button', { name: 'extra.pdf', exact: true })).toBeVisible();
  await expect(outboundCard.getByRole('button', { name: 'Remove attachment flixbus.pdf' })).toHaveCount(0);

  const removeOriginal = details.getByRole('button', {
    name: 'Remove attachment flixbus.pdf',
    exact: true,
  });
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('flixbus.pdf');
    await dialog.dismiss();
  });
  await removeOriginal.click();
  await expect(details.getByRole('button', { name: 'flixbus.pdf', exact: true })).toBeVisible();
  expect(deleted).toHaveLength(0);

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('flixbus.pdf');
    await dialog.accept();
  });
  await removeOriginal.click();
  await expect(details.getByRole('alert')).toContainText('Temporary delete failure');
  await expect(details.getByRole('button', { name: 'flixbus.pdf', exact: true })).toBeVisible();

  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('flixbus.pdf');
    await dialog.accept();
  });
  await removeOriginal.click();
  await expect(details.getByRole('button', { name: 'flixbus.pdf', exact: true })).toHaveCount(0);
  await expect(details.getByRole('button', { name: 'extra.pdf', exact: true })).toBeVisible();
  await expect(outboundCard.getByRole('button', { name: 'flixbus.pdf', exact: true })).toHaveCount(0);
  expect(deleted).toHaveLength(2);
});
