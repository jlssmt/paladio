import { test, expect } from '@playwright/experimental-ct-react';
import type { Page } from '@playwright/test';
import { AgentComposer } from '@/components/trip-agent/AgentComposer';

async function installSpeechMock(page: Page) {
  await page.evaluate(() => {
    class MockSpeechRecognition {
      lang = '';
      interimResults = false;
      continuous = false;
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {}
      stop() {
        this.onend?.();
      }
      abort() {
        this.onend?.();
      }
    }
    (window as unknown as { SpeechRecognition: typeof MockSpeechRecognition }).SpeechRecognition =
      MockSpeechRecognition;
    delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
  });
}

const imageFile = (name = 'IMG_1.jpg') => ({
  name,
  mimeType: 'image/jpeg',
  buffer: Buffer.from('fake-image'),
});

test.describe('AgentComposer receipt photos', () => {
  test('uploads a photo and sends its upload id', async ({ mount }) => {
    const sent: Array<[string, string[] | undefined]> = [];
    let resolveUpload: ((value: string) => void) | undefined;
    const uploadAttachment = () =>
      new Promise<string>((resolve) => {
        resolveUpload = resolve;
      });

    const component = await mount(
      <AgentComposer
        onSendMessage={(message, ids) => sent.push([message, ids])}
        uploadAttachment={uploadAttachment}
        onCancel={() => {}}
        isWorking={false}
      />
    );

    await component.locator('input[type=file]').setInputFiles(imageFile());
    await expect(component.getByAltText('IMG_1.jpg')).toBeVisible();
    resolveUpload?.('upl_1');

    await component.getByRole('textbox').fill('Hier die Quittung');
    await component.getByTitle('Send Message (Enter)').click();

    expect(sent).toEqual([['Hier die Quittung', ['upl_1']]]);
    await expect(component.getByAltText('IMG_1.jpg')).toHaveCount(0);
  });

  test('sends a photo without text and removes a chip before sending', async ({ mount }) => {
    const sent: Array<[string, string[] | undefined]> = [];
    const component = await mount(
      <AgentComposer
        onSendMessage={(message, ids) => sent.push([message, ids])}
        uploadAttachment={async () => 'upl_1'}
        onCancel={() => {}}
        isWorking={false}
      />
    );

    await component.locator('input[type=file]').setInputFiles(imageFile('IMG_2.jpg'));
    await expect(component.getByAltText('IMG_2.jpg')).toBeVisible();
    await component.getByRole('button', { name: 'Remove IMG_2.jpg' }).click();
    await expect(component.getByAltText('IMG_2.jpg')).toHaveCount(0);
    await expect(component.getByTitle('Send Message (Enter)')).toBeDisabled();

    await component.locator('input[type=file]').setInputFiles(imageFile('IMG_3.jpg'));
    await expect(component.getByAltText('IMG_3.jpg')).toBeVisible();
    await component.getByTitle('Send Message (Enter)').click();

    expect(sent).toEqual([['', ['upl_1']]]);
  });

  test('caps attachments at three photos', async ({ mount }) => {
    const component = await mount(
      <AgentComposer
        onSendMessage={() => {}}
        uploadAttachment={async () => 'upl_1'}
        onCancel={() => {}}
        isWorking={false}
      />
    );

    await component.locator('input[type=file]').setInputFiles([
      imageFile('IMG_1.jpg'),
      imageFile('IMG_2.jpg'),
      imageFile('IMG_3.jpg'),
      imageFile('IMG_4.jpg'),
    ]);

    await expect(component.getByAltText('IMG_1.jpg')).toBeVisible();
    await expect(component.getByAltText('IMG_3.jpg')).toBeVisible();
    await expect(component.getByAltText('IMG_4.jpg')).toHaveCount(0);
  });

  test('fits the photo, mic and send buttons at 360px', async ({ mount, page }) => {
    await installSpeechMock(page);
    const component = await mount(
      <div style={{ width: 360 }}>
        <AgentComposer
          onSendMessage={() => {}}
          uploadAttachment={async () => 'upl_1'}
          onCancel={() => {}}
          isWorking={false}
        />
      </div>
    );

    const photoBox = await component.getByRole('button', { name: 'Attach receipt photo' }).boundingBox();
    const micBox = await component.getByRole('button', { name: 'Start voice input' }).boundingBox();
    const sendBox = await component.getByTitle('Send Message (Enter)').boundingBox();
    expect(photoBox).not.toBeNull();
    expect(micBox).not.toBeNull();
    expect(sendBox).not.toBeNull();
    expect(photoBox!.width).toBe(32);
    expect(photoBox!.height).toBe(32);
    expect(micBox!.x + micBox!.width).toBeLessThanOrEqual(360);
    expect(sendBox!.x + sendBox!.width).toBeLessThanOrEqual(360);
    expect(await component.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(false);
  });
});
