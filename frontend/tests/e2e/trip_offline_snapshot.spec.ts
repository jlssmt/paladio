import { test, expect, Page } from '@playwright/test';
import { getCorsHeaders, mockAuthenticatedUser } from './test-utils';

const TRIP_ID = 'trip-offline-159';
const SNAPSHOT_TIME = '2026-11-20T08:15:00.000Z';

const baseTrip = {
  id: TRIP_ID,
  destination: 'Snapshot Paris',
  start_date: '2027-05-10',
  end_date: '2027-05-14',
  status: 'confirmed',
  itinerary_data: {
    days: [
      {
        day: 1,
        theme: 'Arrival',
        itinerary: {
          path: [
            {
              poi: { id: 'poi-louvre', name: 'Louvre Museum', category: 'museum' },
              arrival_time: '09:00',
              departure_time: '11:30',
            },
          ],
        },
      },
    ],
  },
};

const liveTrip = { ...baseTrip, destination: 'Live Paris' };

interface TripRecord {
  id: string;
  tripId?: string;
  trip: typeof baseTrip;
  pinnedOffline: boolean;
  ownerId?: string | null;
  syncedAt: string;
}

async function mockUser(page: Page, userId: string) {
  await page.route(/.*\/api(\/v1)?\/(auth|users)\/me/, async (route) => {
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        id: userId,
        email: `${userId}@paladio.internal`,
        username: userId,
        role: 'user',
        is_active: true,
        preferences: {},
        has_embedding: false,
        created_at: new Date().toISOString(),
      }),
    });
  });
}

async function mockSetupStatus(page: Page) {
  await page.route(/.*\/api(\/v1)?\/auth\/setup-status/, async (route) => {
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({ setup_required: false, user_count: 1 }),
    });
  });
}

async function mockUnhandledApi(page: Page) {
  await page.route(/.*\/api\/.*/, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: getCorsHeaders(route) });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });
}

async function seedSnapshot(
  page: Page,
  record: Partial<TripRecord> = {},
  ownerId: string | null = 'user-a'
) {
  await page.goto('/logo-white.png');
  await page.evaluate(
    async ({ tripId, trip, syncedAt, ownerId }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('paladio-offline-v1', 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('trips')) db.createObjectStore('trips', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('tickets')) db.createObjectStore('tickets', { keyPath: 'trip_id' });
          if (!db.objectStoreNames.contains('attachments')) db.createObjectStore('attachments', { keyPath: 'attachment_id' });
          if (!db.objectStoreNames.contains('expenses')) db.createObjectStore('expenses', { keyPath: 'trip_id' });
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('trips', 'readwrite');
          tx.objectStore('trips').put({
            id: ownerId ? `${ownerId}:${tripId}` : tripId,
            tripId: ownerId ? tripId : undefined,
            trip,
            pinnedOffline: true,
            ownerId,
            syncedAt,
          });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    },
    {
      tripId: TRIP_ID,
      trip: record.trip ?? baseTrip,
      syncedAt: record.syncedAt ?? SNAPSHOT_TIME,
      ownerId,
    }
  );
}

async function readTripRecord(
  page: Page,
  ownerId: string | null = 'user-a'
): Promise<TripRecord | null> {
  const key = ownerId ? `${ownerId}:${TRIP_ID}` : TRIP_ID;
  return page.evaluate(
    (recordKey) =>
      new Promise<TripRecord | null>((resolve, reject) => {
        const request = indexedDB.open('paladio-offline-v1', 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('trips', 'readonly');
          const get = tx.objectStore('trips').get(recordKey);
          get.onsuccess = () => {
            db.close();
            resolve((get.result as TripRecord | undefined) ?? null);
          };
          get.onerror = () => reject(get.error);
        };
      }),
    key
  );
}

async function preparePage(page: Page, userId = 'user-a') {
  await mockAuthenticatedUser(page);
  await mockUnhandledApi(page);
  await mockSetupStatus(page);
  await mockUser(page, userId);
}

test.describe('Offline trip snapshot', () => {
  test('shows the saved snapshot before a slow response and replaces it when the server answers', async ({
    page,
  }) => {
    await preparePage(page);
    await seedSnapshot(page);

    let serverMode: 'slow' | 'fail' = 'slow';
    await page.route(/.*\/api(\/v1)?\/trips\/trip-offline-159(\?.*)?$/, async (route) => {
      if (serverMode === 'fail') {
        await route.abort('failed');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify(liveTrip),
      });
    });

    await page.goto(`/trips/${TRIP_ID}`);

    const preview = page.getByTestId('trip-snapshot-preview');
    await expect(preview).toBeVisible();
    await expect(preview.getByText('Snapshot Paris')).toBeVisible();
    await expect(preview.getByText('OFFLINE SNAPSHOT')).toBeVisible();
    await expect(preview.getByText(/Saved /)).toBeVisible();

    await expect(page.getByRole('heading', { name: 'Live Paris', level: 1 }).first()).toBeVisible({ timeout: 10000 });
    await expect(preview).toHaveCount(0);

    await expect
      .poll(async () => (await readTripRecord(page))?.trip.destination)
      .toBe('Live Paris');
    const refreshed = await readTripRecord(page);
    expect(refreshed?.ownerId).toBe('user-a');
    expect(refreshed?.syncedAt).not.toBe(SNAPSHOT_TIME);

    // The refreshed copy is what the next visit opens while the server is unreachable.
    serverMode = 'fail';
    await page.reload();
    await expect(page.getByTestId('trip-snapshot-preview')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Live Paris', level: 1 }).first()).toBeVisible();
    await expect(page.getByText('Could not refresh the live trip. Showing the saved copy.')).toBeVisible();
  });

  test('uses a unique network-only key for live trip refreshes', async ({ page }) => {
    await preparePage(page);
    await seedSnapshot(page);
    const keys: string[] = [];

    await page.route(/.*\/api(\/v1)?\/trips\/trip-offline-159(\?.*)?$/, async (route) => {
      const key = new URL(route.request().url()).searchParams.get('_paladio_live');
      if (key) keys.push(key);
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify(liveTrip),
      });
    });

    await page.goto(`/trips/${TRIP_ID}`);
    await expect(page.getByRole('heading', { name: 'Live Paris', level: 1 }).first()).toBeVisible();
    await expect.poll(() => keys.length).toBeGreaterThan(0);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Live Paris', level: 1 }).first()).toBeVisible();
    await expect.poll(() => keys.length).toBeGreaterThanOrEqual(2);

    expect(keys.every(Boolean)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('keeps the snapshot when the connection fails', async ({ page }) => {
    await preparePage(page);
    await seedSnapshot(page);
    await page.route(/.*\/api(\/v1)?\/trips\/trip-offline-159(\?.*)?$/, (route) => route.abort('failed'));

    await page.goto(`/trips/${TRIP_ID}`);

    const preview = page.getByTestId('trip-snapshot-preview');
    await expect(preview).toBeVisible();
    await expect(preview.getByText('Snapshot Paris')).toBeVisible();
    await expect(
      preview.getByText('Could not refresh the live trip. Showing the saved copy.')
    ).toBeVisible();

    const stored = await readTripRecord(page);
    expect(stored?.trip.destination).toBe('Snapshot Paris');
    expect(stored?.ownerId).toBe('user-a');
  });

  test('does not show another account snapshot', async ({ page }) => {
    await preparePage(page, 'user-b');
    await seedSnapshot(page);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/.*\/api(\/v1)?\/trips\/trip-offline-159(\?.*)?$/, async (route) => {
      await gate;
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify({ ...liveTrip, destination: 'Account B Paris' }),
      });
    });

    try {
      await page.goto(`/trips/${TRIP_ID}`);
      await page.waitForTimeout(300);
      await expect(page.getByTestId('trip-snapshot-preview')).toHaveCount(0);
    } finally {
      release();
    }

    await expect(page.getByRole('heading', { name: 'Account B Paris', level: 1 }).first()).toBeVisible();
  });

  test('does not persist a late A response after switching to B', async ({ page }) => {
    await preparePage(page, 'user-a');
    const snapshotA = { ...baseTrip, destination: 'Snapshot A Paris' };
    await seedSnapshot(page, { trip: snapshotA }, 'user-a');

    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });

    await page.route(/.*\/api(\/v1)?\/(auth|users)\/me/, async (route) => {
      const auth = route.request().headers()['authorization'] || '';
      const userId = auth.includes('token-b') ? 'user-b' : 'user-a';
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify({
          id: userId,
          email: `${userId}@paladio.internal`,
          username: userId,
          role: 'user',
          is_active: true,
          preferences: {},
          has_embedding: false,
          created_at: new Date().toISOString(),
        }),
      });
    });

    await page.route(/.*\/api(\/v1)?\/trips\/trip-offline-159(\?.*)?$/, async (route) => {
      const auth = route.request().headers()['authorization'] || '';
      if (auth.includes('token-b')) {
        await route.fulfill({
          status: 200,
          headers: getCorsHeaders(route),
          contentType: 'application/json',
          body: JSON.stringify({ ...liveTrip, destination: 'Live B Paris' }),
        });
        return;
      }
      await gateA;
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify({ ...liveTrip, destination: 'Late A Paris' }),
      });
    });

    try {
      await page.goto(`/trips/${TRIP_ID}`);
      const preview = page.getByTestId('trip-snapshot-preview');
      await expect(preview.getByText('Snapshot A Paris')).toBeVisible();

      await page.evaluate(() => {
        localStorage.setItem('paladio_token', 'token-b');
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: 'paladio_token',
            oldValue: 'mock-valid-token',
            newValue: 'token-b',
          })
        );
      });

      await expect(
        page.getByRole('heading', { name: 'Live B Paris', level: 1 }).first()
      ).toBeVisible({ timeout: 10000 });
    } finally {
      releaseA();
    }

    await page.waitForTimeout(300);
    await expect(page.getByText('Late A Paris')).toHaveCount(0);

    const recordA = await readTripRecord(page, 'user-a');
    expect(recordA?.ownerId).toBe('user-a');
    expect(recordA?.trip.destination).toBe('Snapshot A Paris');

    await expect
      .poll(async () => (await readTripRecord(page, 'user-b'))?.trip.destination)
      .toBe('Live B Paris');
  });

  test('keeps a new cross-tab token when verification is temporarily offline', async ({ page }) => {
    await preparePage(page, 'user-a');
    let bAttempts = 0;

    await page.route(/.*\/api(\/v1)?\/(auth|users)\/me/, async (route) => {
      const auth = route.request().headers()['authorization'] || '';
      if (auth.includes('token-b')) {
        bAttempts += 1;
        if (bAttempts === 1) {
          await route.abort('failed');
          return;
        }
        await route.fulfill({
          status: 200,
          headers: getCorsHeaders(route),
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'user-b',
            email: 'user-b@paladio.internal',
            username: 'user-b',
            role: 'user',
            is_active: true,
            preferences: {},
            has_embedding: false,
            created_at: new Date().toISOString(),
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'user-a',
          email: 'user-a@paladio.internal',
          username: 'user-a',
          role: 'user',
          is_active: true,
          preferences: {},
          has_embedding: false,
          created_at: new Date().toISOString(),
        }),
      });
    });

    await page.route(/.*\/api(\/v1)?\/trips\/trip-offline-159(\?.*)?$/, async (route) => {
      const auth = route.request().headers()['authorization'] || '';
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify({
          ...liveTrip,
          destination: auth.includes('token-b') ? 'Live B Paris' : 'Live A Paris',
        }),
      });
    });

    await page.goto(`/trips/${TRIP_ID}`);
    await expect(page.getByRole('heading', { name: 'Live A Paris', level: 1 }).first()).toBeVisible();

    await page.evaluate(() => {
      localStorage.setItem('paladio_token', 'token-b');
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'paladio_token',
          oldValue: 'mock-valid-token',
          newValue: 'token-b',
        })
      );
    });

    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('paladio_token')))
      .toBe('token-b');
    await expect(
      page.getByRole('heading', { name: 'Live B Paris', level: 1 }).first()
    ).toBeVisible({ timeout: 10000 });
    expect(await page.evaluate(() => localStorage.getItem('paladio_token'))).toBe('token-b');
  });

  for (const status of [401, 403]) {
    test(`clears the snapshot when access is denied with ${status}`, async ({ page }) => {
      await preparePage(page);
      await seedSnapshot(page);

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(/.*\/api(\/v1)?\/trips\/trip-offline-159(\?.*)?$/, async (route) => {
        await gate;
        await route.fulfill({
          status,
          headers: getCorsHeaders(route),
          contentType: 'application/json',
          body: JSON.stringify({ detail: 'Not allowed on this trip' }),
        });
      });

      try {
        await page.goto(`/trips/${TRIP_ID}`);
        await expect(page.getByTestId('trip-snapshot-preview')).toBeVisible();
      } finally {
        release();
      }

      await expect(page.getByText('MISSION TELEMETRY ERROR')).toBeVisible();
      await expect(page.getByTestId('trip-snapshot-preview')).toHaveCount(0);
      expect(await readTripRecord(page)).toBeNull();
    });
  }

  test('does not restore a revoked snapshot when the IndexedDB read resolves late', async ({ page }) => {
    await preparePage(page);
    await seedSnapshot(page);

    await page.addInitScript(() => {
      const originalOpen = IDBFactory.prototype.open;
      let delayed = false;
      IDBFactory.prototype.open = function (this: IDBFactory, name: string, version?: number) {
        const request = originalOpen.call(this, name, version);
        if (name !== 'paladio-offline-v1' || delayed) return request;
        delayed = true;
        return new Proxy(request, {
          get(target, prop) {
            const value = Reflect.get(target, prop);
            return typeof value === 'function' ? value.bind(target) : value;
          },
          set(target, prop, value) {
            if (prop === 'onsuccess') {
              target.onsuccess = (event) => setTimeout(() => value.call(target, event), 1200);
              return true;
            }
            return Reflect.set(target, prop, value);
          },
        });
      } as typeof IDBFactory.prototype.open;
    });

    await page.route(/.*\/api(\/v1)?\/trips\/trip-offline-159(\?.*)?$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await route.fulfill({
        status: 403,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify({ detail: 'Access revoked' }),
      });
    });

    await page.goto(`/trips/${TRIP_ID}`);
    await expect(page.getByText('MISSION TELEMETRY ERROR')).toBeVisible();

    // The cached lookup resolves after the denial; it must stay hidden.
    await page.waitForTimeout(1400);
    await expect(page.getByTestId('trip-snapshot-preview')).toHaveCount(0);
    expect(await readTripRecord(page)).toBeNull();
  });

  test('ignores legacy ownerless rows and re-saves the live copy under the account', async ({ page }) => {
    await preparePage(page);
    await seedSnapshot(page, {}, null);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/.*\/api(\/v1)?\/trips\/trip-offline-159(\?.*)?$/, async (route) => {
      await gate;
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify(liveTrip),
      });
    });

    try {
      await page.goto(`/trips/${TRIP_ID}`);
      await page.waitForTimeout(300);
      await expect(page.getByTestId('trip-snapshot-preview')).toHaveCount(0);
    } finally {
      release();
    }

    await expect(page.getByRole('heading', { name: 'Live Paris', level: 1 }).first()).toBeVisible();
    await expect.poll(async () => (await readTripRecord(page))?.ownerId).toBe('user-a');
    const stored = await readTripRecord(page);
    expect(stored?.trip.destination).toBe('Live Paris');
    expect(stored?.pinnedOffline).toBe(true);
    expect(await readTripRecord(page, null)).toBeNull();
  });

  test('clears the snapshot on an authoritative 404', async ({ page }) => {
    await preparePage(page);
    await seedSnapshot(page);
    await page.route(/.*\/api(\/v1)?\/trips\/trip-offline-159(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 404,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify({ detail: 'Trip not found' }),
      });
    });

    await page.goto(`/trips/${TRIP_ID}`);

    await expect(page.getByText('MISSION NOT FOUND')).toBeVisible();
    await expect(page.getByTestId('trip-snapshot-preview')).toHaveCount(0);
    expect(await readTripRecord(page)).toBeNull();
  });
});
