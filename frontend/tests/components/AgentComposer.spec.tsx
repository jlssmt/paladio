import { test, expect } from '@playwright/experimental-ct-react';
import type { Page } from '@playwright/test';
import { AgentComposer } from '@/components/trip-agent/AgentComposer';

async function installSpeechMock(page: Page) {
  await page.evaluate(() => {
    class MockSpeechRecognition {
      lang = '';
      interimResults = false;
      continuous = false;
      stopCalls = 0;
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;

      constructor() {
        (window as unknown as { __speechInstance: MockSpeechRecognition }).__speechInstance = this;
      }

      start() {}
      stop() {
        this.stopCalls += 1;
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

async function emitResult(page: Page, results: Array<{ isFinal: boolean; transcript: string }>) {
  await page.evaluate((items) => {
    const instance = (window as unknown as { __speechInstance: { onresult: ((event: unknown) => void) | null } })
      .__speechInstance;
    instance.onresult?.({
      results: items.map((item) => ({ isFinal: item.isFinal, 0: { transcript: item.transcript } })),
    });
  }, results);
}

test.describe('AgentComposer voice input', () => {
  test('inserts dictated text without sending and toggles listening', async ({ mount, page }) => {
    await installSpeechMock(page);
    const sent: string[] = [];
    const component = await mount(
      <AgentComposer onSendMessage={(message) => sent.push(message)} onCancel={() => {}} isWorking={false} />
    );

    const textarea = component.getByRole('textbox');
    await textarea.fill('Draft');

    await component.getByRole('button', { name: 'Start voice input' }).click();
    const activeMic = component.getByRole('button', { name: 'Stop voice input' });
    await expect(activeMic).toHaveAttribute('aria-pressed', 'true');

    const settings = await page.evaluate(() => {
      const instance = (window as unknown as {
        __speechInstance: { lang: string; interimResults: boolean; continuous: boolean };
      }).__speechInstance;
      return { lang: instance.lang, interimResults: instance.interimResults, continuous: instance.continuous };
    });
    expect(settings).toEqual({ lang: 'en-US', interimResults: true, continuous: true });

    await emitResult(page, [{ isFinal: false, transcript: 'Grab from' }]);
    await expect(textarea).toHaveValue('Draft Grab from');
    expect(sent).toEqual([]);

    await emitResult(page, [
      { isFinal: true, transcript: 'Grab from' },
      { isFinal: false, transcript: ' the airport' },
    ]);
    await expect(textarea).toHaveValue('Draft Grab from the airport');
    expect(sent).toEqual([]);

    await activeMic.click();
    await expect(component.getByRole('button', { name: 'Start voice input' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(
      await page.evaluate(
        () => (window as unknown as { __speechInstance: { stopCalls: number } }).__speechInstance.stopCalls
      )
    ).toBe(1);

    await component.getByTitle('Send Message (Enter)').click();
    expect(sent).toEqual(['Draft Grab from the airport']);
    await expect(textarea).toHaveValue('');
  });

  test('maps the app locale to a speech language', async ({ mount, page }) => {
    await installSpeechMock(page);
    await page.evaluate(async () => {
      const store = (
        window as unknown as {
          __PALADIO_LOCALE_STORE__: { getState: () => { setLocale: (code: string) => Promise<void> } };
        }
      ).__PALADIO_LOCALE_STORE__;
      await store.getState().setLocale('de');
    });

    const component = await mount(
      <AgentComposer onSendMessage={() => {}} onCancel={() => {}} isWorking={false} />
    );
    await component.getByRole('button', { name: 'Spracheingabe starten' }).click();

    expect(
      await page.evaluate(
        () => (window as unknown as { __speechInstance: { lang: string } }).__speechInstance.lang
      )
    ).toBe('de-DE');
    await expect(component.getByRole('button', { name: 'Spracheingabe stoppen' })).toBeVisible();
  });

  test('hides the microphone when speech recognition is unsupported', async ({ mount, page }) => {
    await page.evaluate(() => {
      delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
      delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    });

    const component = await mount(
      <AgentComposer onSendMessage={() => {}} onCancel={() => {}} isWorking={false} />
    );
    await expect(component.getByRole('textbox')).toBeVisible();
    await expect(component.getByRole('button', { name: /voice input/i })).toHaveCount(0);
  });

  test('notifies and resets when microphone permission is denied', async ({ mount, page }) => {
    await installSpeechMock(page);
    const component = await mount(
      <AgentComposer onSendMessage={() => {}} onCancel={() => {}} isWorking={false} />
    );

    await component.getByRole('button', { name: 'Start voice input' }).click();
    await page.evaluate(() => {
      const instance = (window as unknown as { __speechInstance: { onerror: ((event: { error: string }) => void) | null } })
        .__speechInstance;
      instance.onerror?.({ error: 'not-allowed' });
    });

    await expect(component.getByRole('button', { name: 'Start voice input' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    const notices = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('paladio_notifications_guest') || '[]')
    );
    const notice = notices.find((item: { message: string }) => item.message.includes('Microphone access'));
    expect(notice).toBeTruthy();
    expect(notice.title).toBe('Voice input');
  });

  test('fits the composer at 360px with a 40px touch target', async ({ mount, page }) => {
    await installSpeechMock(page);
    const component = await mount(
      <div style={{ width: 360 }}>
        <AgentComposer onSendMessage={() => {}} onCancel={() => {}} isWorking={false} />
      </div>
    );

    const micBox = await component.getByRole('button', { name: 'Start voice input' }).boundingBox();
    const sendBox = await component.getByTitle('Send Message (Enter)').boundingBox();
    expect(micBox).not.toBeNull();
    expect(sendBox).not.toBeNull();
    expect(micBox!.width).toBeGreaterThanOrEqual(40);
    expect(micBox!.height).toBeGreaterThanOrEqual(40);
    expect(micBox!.x + micBox!.width).toBeLessThanOrEqual(360);
    expect(sendBox!.x + sendBox!.width).toBeLessThanOrEqual(360);
    expect(await component.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(false);
  });
});
