import React from 'react';
import { expect, test } from '@playwright/experimental-ct-react';
import { WalletDropzone } from '../../src/components/trip-workspace/wallet/WalletDropzone';

test.describe('WalletDropzone text import', () => {
test('waits for explicit scan and ignores whitespace-only text', async ({ mount, page }) => {
    let scannedText: string | undefined;
    const component = await mount(
      <WalletDropzone
        onFilesSelected={() => {}}
        onRawTextPasted={(text) => { scannedText = text; }}
        isScanning={false}
      />
    );

    const textInput = component.getByRole('textbox');
    const scanButton = component.getByRole('button', { name: 'Scan and review text' });
    let filePickerOpened = false;
    page.on('filechooser', () => { filePickerOpened = true; });
    await expect(textInput).toBeVisible();
    await textInput.click();
    expect(filePickerOpened).toBe(false);
    await expect(scanButton).toBeDisabled();

    await textInput.fill(' \n\t ');
    await expect(scanButton).toBeDisabled();
    expect(scannedText).toBeUndefined();

    await textInput.fill('x');
    await expect(scanButton).toBeEnabled();
    expect(scannedText).toBeUndefined();
    await scanButton.click();
    expect(scannedText).toBe('x');
  });

  test('imports dropped text but gives dropped files priority', async ({ mount, page }) => {
    let scannedText: string | undefined;
    let selectedFileCount = 0;
    const component = await mount(
      <WalletDropzone
        onFilesSelected={(files) => { selectedFileCount = files.length; }}
        onRawTextPasted={(text) => { scannedText = text; }}
        isScanning={false}
      />
    );

    await page.getByTestId('wallet-dropzone').evaluate((target) => {
      const transfer = new DataTransfer();
      transfer.setData('text/plain', 'short');
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    expect(scannedText).toBe('short');

    scannedText = undefined;
    await page.getByTestId('wallet-dropzone').evaluate((target) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['synthetic file'], 'synthetic.txt', { type: 'text/plain' }));
      transfer.setData('text/plain', 'text must not win');
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    expect(selectedFileCount).toBe(1);
    expect(scannedText).toBeUndefined();
  });

  test('pastes short text, gives pasted files priority, and leaves textarea paste alone', async ({ mount, page }) => {
    let scannedText: string | undefined;
    let selectedFileCount = 0;
    const component = await mount(
      <WalletDropzone
        onFilesSelected={(files) => { selectedFileCount = files.length; }}
        onRawTextPasted={(text) => { scannedText = text; }}
        isScanning={false}
      />
    );

    await page.getByTestId('wallet-dropzone').evaluate((target) => {
      const transfer = new DataTransfer();
      transfer.setData('text/plain', 'x');
      target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
    });
    expect(scannedText).toBe('x');

    scannedText = undefined;
    await page.getByTestId('wallet-dropzone').evaluate((target) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['synthetic file'], 'pasted.txt', { type: 'text/plain' }));
      transfer.setData('text/plain', 'text must not win');
      target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
    });
    expect(selectedFileCount).toBe(1);
    expect(scannedText).toBeUndefined();

    const textInput = component.getByRole('textbox');
    await textInput.fill('edit this text');
    await textInput.evaluate((target) => {
      const transfer = new DataTransfer();
      transfer.setData('text/plain', 'pasted into editor');
      target.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer })
      );
    });
    expect(scannedText).toBeUndefined();
    await expect(textInput).toHaveValue('edit this text');
  });

  test('keeps multi-file picking available', async ({ mount }) => {
    let selectedFileCount = 0;
    const component = await mount(
      <WalletDropzone
        onFilesSelected={(files) => { selectedFileCount = files.length; }}
        onRawTextPasted={() => {}}
        isScanning={false}
      />
    );

    await component.locator('input[type="file"]').setInputFiles([
      { name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic one') },
      { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic two') },
    ]);
    expect(selectedFileCount).toBe(2);
  });
});
