import { test, expect } from '@playwright/experimental-ct-react';
import { PoiDetailView } from '../../src/components/trip-workspace/PoiDetailView';

const plannedStop = {
  id: 'OSM-node-fast-fallback',
  name: 'Planned Tea House',
  category: 'cafe',
  city: 'Kyoto',
  lat: 35.0116,
  lng: 135.7681,
  duration_mins: 45,
  cost_eur: 12,
  description: 'Planned fallback description',
};

test.describe('PoiDetailView fast planned-stop fallback', () => {
  test('renders the planned stop immediately and merges delayed enrichment in place', async ({ mount, page }) => {
    let releaseRoute!: () => void;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });

    await page.route('**/api/pois/OSM-node-fast-fallback*', async (route) => {
      await routeGate;
      await route.fulfill({
        json: {
          ...plannedStop,
          name: 'Enriched Tea House',
          description: 'Enriched description from the place service.',
        },
      });
    });

    const component = await mount(
      <PoiDetailView
        key={`poi-detail-${plannedStop.id}`}
        poiId={plannedStop.id}
        fallbackPoi={plannedStop}
        city="Kyoto"
        onClose={() => {}}
      />
    );

    await expect(component.getByRole('heading', { name: 'Planned Tea House' })).toBeVisible();
    await expect(component.getByTestId('poi-detail-loading-extras')).toBeVisible();
    await expect(component.getByTestId('poi-overview-description')).toContainText('Planned fallback description');
    await expect(component.getByTestId('edit-poi-btn')).toBeDisabled();

    releaseRoute();

    await expect(component.getByRole('heading', { name: 'Enriched Tea House' })).toBeVisible();
    await expect(component.getByTestId('poi-overview-description')).toContainText(
      'Enriched description from the place service.'
    );
    await expect(component.getByTestId('poi-detail-loading-extras')).toHaveCount(0);
    await expect(component.getByTestId('edit-poi-btn')).toBeEnabled();
    await component.getByTestId('edit-poi-btn').click();
    await expect(component.getByTestId('edit-poi-name-input')).toBeVisible();
  });

  test('keeps the full loader when no planned details are available', async ({ mount, page }) => {
    let releaseRoute!: () => void;
    const routeGate = new Promise<void>((resolve) => {
      releaseRoute = resolve;
    });

    await page.route('**/api/pois/OSM-node-no-fallback*', async (route) => {
      await routeGate;
      await route.fulfill({
        json: {
          ...plannedStop,
          id: 'OSM-node-no-fallback',
          name: 'Resolved Tea House',
        },
      });
    });

    const component = await mount(<PoiDetailView poiId="OSM-node-no-fallback" city="Kyoto" onClose={() => {}} />);

    await expect(component.getByText('// RESOLVING PLACE DETAILS...')).toBeVisible();
    await expect(component.getByTestId('poi-detail-loading-extras')).toHaveCount(0);

    releaseRoute();

    await expect(component.getByRole('heading', { name: 'Resolved Tea House' })).toBeVisible();
    await expect(component.getByText('// RESOLVING PLACE DETAILS...')).toHaveCount(0);
  });

  test('keeps the planned fallback when enrichment fails', async ({ mount, page }) => {
    await page.route('**/api/pois/OSM-node-fast-failure*', async (route) => {
      await route.fulfill({ status: 500, json: { detail: 'enrichment unavailable' } });
    });

    const component = await mount(
      <PoiDetailView
        poiId="OSM-node-fast-failure"
        fallbackPoi={{ ...plannedStop, id: 'OSM-node-fast-failure' }}
        city="Kyoto"
        onClose={() => {}}
      />
    );

    await expect(component.getByTestId('poi-detail-loading-extras')).toHaveCount(0);
    await expect(component.getByRole('heading', { name: 'Planned Tea House' })).toBeVisible();
    await expect(component.getByTestId('poi-overview-description')).toContainText('Planned fallback description');
    await expect(component.getByTestId('poi-gps-coords')).toContainText('35.0116');
    await expect(component.getByTestId('poi-export-menu-btn')).toBeVisible();
  });

  test('keeps planned details without coordinates when enrichment is not found', async ({ mount, page }) => {
    await page.route('**/api/pois/OSM-node-missing-coords*', async (route) => {
      await route.fulfill({ status: 404, json: { detail: 'not found' } });
    });

    const component = await mount(
      <PoiDetailView
        poiId="OSM-node-missing-coords"
        fallbackPoi={{
          id: 'OSM-node-missing-coords',
          name: 'Unlocated Tea House',
          category: 'cafe',
          city: 'Kyoto',
          lat: undefined,
          lng: undefined,
          duration_mins: 45,
          cost_eur: 12,
          description: 'Planned stop without a map pin',
        }}
        city="Kyoto"
        onClose={() => {}}
      />
    );

    await expect(component.getByRole('heading', { name: 'Unlocated Tea House' })).toBeVisible();
    await expect(component.getByTestId('poi-overview-description')).toContainText('Planned stop without a map pin');
    await expect(component.getByTestId('poi-detail-loading-extras')).toHaveCount(0);
    await expect(component.getByTestId('poi-gps-coords')).toHaveCount(0);
    await expect(component.getByTestId('poi-export-menu-btn')).toHaveCount(0);
  });

  test('GTFS fallback shows station info while departure controls wait for the core load', async ({ mount, page }) => {
    let releaseStation!: () => void;
    const stationGate = new Promise<void>((resolve) => {
      releaseStation = resolve;
    });

    await page.route('**/api/transit/kyoto/stations/station-1*', async (route) => {
      if (new URL(route.request().url()).pathname.endsWith('/departures')) {
        await route.fulfill({ json: [] });
        return;
      }
      await stationGate;
      await route.fulfill({
        json: {
          id: 'station-1',
          name: 'Kyoto Station',
          original_name: '京都駅',
          lat: 34.9858,
          lon: 135.7588,
          wheelchair_boarding: 1,
          stop_count: 2,
          serving_lines: [
            {
              line_id: 'jr-kyoto',
              direction_id: 0,
              short_name: 'JR',
              long_name: 'JR Kyoto Line',
              mode: 'train',
              color: '#0072BC',
              text_color: '#FFFFFF',
            },
          ],
          service_summary: [],
        },
      });
    });

    const gtfsStop = {
      ...plannedStop,
      id: 'gtfs:kyoto:station-1',
      name: 'Kyoto Station',
      category: 'station',
      description: '',
      transit_info: { lines: ['JR'], station_type: 'station' },
    };

    const component = await mount(
      <PoiDetailView
        key={`poi-detail-${gtfsStop.id}`}
        poiId={gtfsStop.id}
        fallbackPoi={gtfsStop}
        city="Kyoto"
        onClose={() => {}}
      />
    );

    await expect(component.getByRole('heading', { name: 'Kyoto Station' })).toBeVisible();
    await expect(component.getByTestId('poi-detail-loading-extras')).toBeVisible();
    await expect(component.getByRole('button', { name: '09:00', exact: true })).toBeDisabled();

    releaseStation();

    await expect(component.getByText('JR Kyoto Line')).toBeVisible();
    await expect(component.getByRole('button', { name: '09:00', exact: true })).toBeEnabled();
    await expect(component.getByTestId('poi-detail-loading-extras')).toHaveCount(0);
  });

  test('a slow previous selection cannot replace the current one', async ({ mount, page }) => {
    const stopA = {
      ...plannedStop,
      id: 'OSM-node-stale-a',
      name: 'Stop A',
    };
    const stopB = {
      ...plannedStop,
      id: 'OSM-node-stale-b',
      name: 'Stop B',
    };

    let releaseA!: () => void;
    let releaseB!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });

    await page.route('**/api/pois/OSM-node-stale-a*', async (route) => {
      await gateA;
      await route.fulfill({ json: { ...stopA, name: 'Enriched Stop A' } });
    });
    await page.route('**/api/pois/OSM-node-stale-b*', async (route) => {
      await gateB;
      await route.fulfill({ json: { ...stopB, name: 'Enriched Stop B' } });
    });

    const component = await mount(
      <PoiDetailView
        key={`poi-detail-${stopA.id}`}
        poiId={stopA.id}
        fallbackPoi={stopA}
        city="Kyoto"
        onClose={() => {}}
      />
    );

    await expect(component.getByRole('heading', { name: 'Stop A' })).toBeVisible();

    await component.update(
      <PoiDetailView
        key={`poi-detail-${stopB.id}`}
        poiId={stopB.id}
        fallbackPoi={stopB}
        city="Kyoto"
        onClose={() => {}}
      />
    );
    await expect(component.getByRole('heading', { name: 'Stop B' })).toBeVisible();

    releaseA();
    await page.waitForTimeout(250);
    await expect(component.getByRole('heading', { name: 'Stop B' })).toBeVisible();
    await expect(component.getByRole('heading', { name: 'Enriched Stop A' })).toHaveCount(0);

    releaseB();
    await expect(component.getByRole('heading', { name: 'Enriched Stop B' })).toBeVisible();
  });
});
