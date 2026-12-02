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

const visionConfig = {
  provider: 'openai',
  model: 'gpt-6.2-sol',
  base_url: null,
  has_api_key: true,
  masked_api_key: 'sk...1234',
  supported_providers: {
    openai: {
      name: 'OpenAI',
      default_base_url: 'https://api.openai.com/v1',
      requires_key: true,
      recommended_models: ['gpt-6.2-sol'],
      default_model: 'gpt-6.2-sol',
    },
  },
  configured_providers: {
    openai: {
      provider: 'openai',
      name: 'OpenAI',
      is_active: true,
      active_model: 'gpt-6.2-sol',
      available_models: ['gpt-6.2-sol'],
      masked_key: 'sk...1234',
      requires_key: true,
    },
  },
  vision_destination: {
    id: 'dest_openai',
    origin: 'https://api.openai.com',
    host: 'api.openai.com',
    scope: 'cloud' as const,
    leaves_server: true,
  },
};

const changedDestinationConfig = {
  ...visionConfig,
  vision_destination: {
    id: 'dest_proxy',
    origin: 'https://vision-proxy.example.com',
    host: 'vision-proxy.example.com',
    scope: 'external' as const,
    leaves_server: true,
  },
};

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

    await component.locator('input[type=file]:not([capture])').setInputFiles(imageFile());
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

    await component.locator('input[type=file]:not([capture])').setInputFiles(imageFile('IMG_2.jpg'));
    await expect(component.getByAltText('IMG_2.jpg')).toBeVisible();
    await component.getByRole('button', { name: 'Remove IMG_2.jpg' }).click();
    await expect(component.getByAltText('IMG_2.jpg')).toHaveCount(0);
    await expect(component.getByTitle('Send Message (Enter)')).toBeDisabled();

    await component.locator('input[type=file]:not([capture])').setInputFiles(imageFile('IMG_3.jpg'));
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

    await component.locator('input[type=file]:not([capture])').setInputFiles([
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

  test('opens the attachment menu and closes it on Escape or an outside click', async ({ mount, page }) => {
    const component = await mount(
      <AgentComposer
        onSendMessage={() => {}}
        uploadAttachment={async () => 'upl_1'}
        onCancel={() => {}}
        isWorking={false}
      />
    );

    const trigger = component.getByRole('button', { name: 'Attach receipt photo' });
    await trigger.click();
    const menu = component.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(component.getByRole('menuitem', { name: 'Camera' })).toBeVisible();
    await expect(component.getByRole('menuitem', { name: 'Gallery' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();

    await trigger.click();
    await expect(menu).toBeVisible();
    await page.mouse.click(1100, 20);
    await expect(menu).toHaveCount(0);
  });

  test('uses the camera input for Camera and the multiple gallery input for Gallery', async ({ mount, page }) => {
    const component = await mount(
      <AgentComposer
        onSendMessage={() => {}}
        uploadAttachment={async () => 'upl_1'}
        onCancel={() => {}}
        isWorking={false}
      />
    );

    const cameraInput = component.locator('input[type=file][capture="environment"]');
    const galleryInput = component.locator('input[type=file]:not([capture])');
    await expect(cameraInput).toHaveAttribute('accept', 'image/*');
    expect(await cameraInput.getAttribute('multiple')).toBeNull();
    await expect(galleryInput).toHaveAttribute('multiple', '');

    await component.getByRole('button', { name: 'Attach receipt photo' }).click();
    const cameraChooserPromise = page.waitForEvent('filechooser');
    await component.getByRole('menuitem', { name: 'Camera' }).click();
    const cameraChooser = await cameraChooserPromise;
    expect(cameraChooser.isMultiple()).toBe(false);
    await cameraChooser.setFiles(imageFile('camera.jpg'));
    await expect(component.getByAltText('camera.jpg')).toBeVisible();
    await expect(component.getByRole('menu')).toHaveCount(0);

    await component.getByRole('button', { name: 'Attach receipt photo' }).click();
    const galleryChooserPromise = page.waitForEvent('filechooser');
    await component.getByRole('menuitem', { name: 'Gallery' }).click();
    const galleryChooser = await galleryChooserPromise;
    expect(galleryChooser.isMultiple()).toBe(true);
    await galleryChooser.setFiles([imageFile('IMG_1.jpg'), imageFile('IMG_2.jpg')]);
    await expect(component.getByAltText('IMG_1.jpg')).toBeVisible();
    await expect(component.getByAltText('IMG_2.jpg')).toBeVisible();
  });

  test('keeps the menu fully inside a 360px viewport', async ({ mount, page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await installSpeechMock(page);
    const component = await mount(
      <div style={{ width: 360, paddingTop: 300 }}>
        <AgentComposer
          onSendMessage={() => {}}
          uploadAttachment={async () => 'upl_1'}
          onCancel={() => {}}
          isWorking={false}
        />
      </div>
    );

    await component.getByRole('button', { name: 'Attach receipt photo' }).click();
    const menuBox = await component.getByRole('menu').boundingBox();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.y).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(360);
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(640);

    const trigger = component.getByRole('button', { name: 'Attach receipt photo' });
    const send = component.getByTitle('Send Message (Enter)');
    const mic = component.getByRole('button', { name: 'Start voice input' });
    expect((await trigger.boundingBox())!.x + 32).toBeLessThanOrEqual(360);
    expect((await mic.boundingBox())!.x + 32).toBeLessThanOrEqual(360);
    expect((await send.boundingBox())!.x + 32).toBeLessThanOrEqual(360);
  });

  test('defaults receipt photos to Paladio server OCR and sends explicit mode', async ({ mount }) => {
    const sent: Array<[string, string[] | undefined, unknown]> = [];
    const component = await mount(
      <AgentComposer
        onSendMessage={(message, ids, choice) => sent.push([message, ids, choice])}
        uploadAttachment={async () => 'upl_1'}
        onCancel={() => {}}
        isWorking={false}
        llmConfig={visionConfig}
      />
    );

    await component.locator('input[type=file]:not([capture])').setInputFiles(imageFile());
    await expect(component.getByRole('group', { name: 'Read photos with' })).toBeVisible();
    await expect(component.getByRole('button', { name: 'Paladio server OCR' })).toHaveAttribute('aria-pressed', 'true');
    await expect(component.getByText(/Runs locally on the Paladio server/)).toBeVisible();
    await expect(component.getByText(/Paladio deletes the photo after reading/)).toBeVisible();

    await component.getByRole('textbox').fill('Hier die Quittung');
    await component.getByTitle('Send Message (Enter)').click();

    expect(sent).toEqual([['Hier die Quittung', ['upl_1'], { mode: 'ocr' }]]);
  });

  test('shows provider identity before sending a photo to vision AI', async ({ mount }) => {
    const sent: Array<[string, string[] | undefined, unknown]> = [];
    const component = await mount(
      <AgentComposer
        onSendMessage={(message, ids, choice) => sent.push([message, ids, choice])}
        uploadAttachment={async () => 'upl_1'}
        onCancel={() => {}}
        isWorking={false}
        llmConfig={visionConfig}
      />
    );

    await component.locator('input[type=file]:not([capture])').setInputFiles([
      imageFile('IMG_1.jpg'),
      imageFile('IMG_2.jpg'),
    ]);
    await component.getByRole('button', { name: 'Vision AI' }).click();

    await expect(component.getByRole('button', { name: 'Vision AI' })).toHaveAttribute('aria-pressed', 'true');
    await expect(
      component.getByText(
        'Sends all 2 full photo(s) to OpenAI / gpt-6.2-sol (cloud provider) at https://api.openai.com. The photo leaves the Paladio server. Paladio deletes its copy after reading and does not add the photo to chat history. Data handling at the destination is outside Paladio\'s control.'
      )
    ).toBeVisible();

    await component.getByRole('textbox').fill('Bitte erfassen');
    await component.getByTitle('Send Message (Enter)').click();

    expect(sent).toEqual([
      [
        'Bitte erfassen',
        ['upl_1', 'upl_1'],
        {
          mode: 'vision',
          provider: 'openai',
          model: 'gpt-6.2-sol',
          destinationId: 'dest_openai',
        },
      ],
    ]);
  });

  test('requires explicit vision reselection when the destination changes', async ({ mount }) => {
    const sent: Array<[string, string[] | undefined, unknown]> = [];
    const component = await mount(
      <AgentComposer
        onSendMessage={(message, ids, choice) => sent.push([message, ids, choice])}
        uploadAttachment={async () => 'upl_1'}
        onCancel={() => {}}
        isWorking={false}
        llmConfig={visionConfig}
      />
    );

    await component.locator('input[type=file]:not([capture])').setInputFiles(imageFile());
    await component.getByRole('textbox').fill('Bitte erfassen');
    await component.getByRole('button', { name: 'Vision AI' }).click();

    await component.update(
      <AgentComposer
        onSendMessage={(message, ids, choice) => sent.push([message, ids, choice])}
        uploadAttachment={async () => 'upl_1'}
        onCancel={() => {}}
        isWorking={false}
        llmConfig={changedDestinationConfig}
      />
    );

    await expect(
      component.getByText('The model or destination changed. Select Vision AI again to confirm the new destination before sending.')
    ).toBeVisible();
    const send = component.getByTitle('Send Message (Enter)');
    await expect(send).toBeDisabled();

    await component.getByRole('button', { name: 'Vision AI' }).click();
    await expect(send).toBeEnabled();
    await send.click();

    expect(sent).toEqual([
      [
        'Bitte erfassen',
        ['upl_1'],
        {
          mode: 'vision',
          provider: 'openai',
          model: 'gpt-6.2-sol',
          destinationId: 'dest_proxy',
        },
      ],
    ]);
  });

  test('keeps the photo mode selector and vision disclosure inside 360px', async ({ mount, page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const component = await mount(
      <div style={{ width: 360 }}>
        <AgentComposer
          onSendMessage={() => {}}
          uploadAttachment={async () => 'upl_1'}
          onCancel={() => {}}
          isWorking={false}
          llmConfig={visionConfig}
        />
      </div>
    );

    await component.locator('input[type=file]:not([capture])').setInputFiles(imageFile());
    await component.getByRole('button', { name: 'Vision AI' }).click();

    const group = component.getByRole('group', { name: 'Read photos with' });
    const hint = component.getByText(/Sends all 1 full photo/);
    const groupBox = await group.boundingBox();
    const hintBox = await hint.boundingBox();
    expect(groupBox).not.toBeNull();
    expect(hintBox).not.toBeNull();
    expect(groupBox!.x + groupBox!.width).toBeLessThanOrEqual(360);
    expect(hintBox!.x + hintBox!.width).toBeLessThanOrEqual(360);
    expect(await component.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(false);
  });

  test('disables the attachment menu while the agent is working', async ({ mount }) => {
    const component = await mount(
      <AgentComposer
        onSendMessage={() => {}}
        uploadAttachment={async () => 'upl_1'}
        onCancel={() => {}}
        isWorking
      />
    );

    await expect(component.getByRole('button', { name: 'Attach receipt photo' })).toBeDisabled();
    await expect(component.getByRole('menu')).toHaveCount(0);
  });
});
