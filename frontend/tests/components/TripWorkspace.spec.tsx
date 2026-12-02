import { test, expect } from '@playwright/experimental-ct-react';
import { TripWorkspaceHeader } from '../../src/components/trip-workspace/TripWorkspaceHeader';
import { TripSpeedDial } from '../../src/components/trip-workspace/TripSpeedDial';
import { TripUnifiedSidebar } from '../../src/components/trip-workspace/TripUnifiedSidebar';
import { LocationProvider } from '../../src/contexts/LocationContext';
import { DayOutput, OptimizationResult, ScheduledPoi } from '../../src/types/domain';
import type { TripTicket } from '../../src/hooks/useTripTickets';
import { getHotelStayLabels, isSyntheticHotelAnchorPath } from '../../src/utils/hotelTimeline';
import deDict from '../../public/locales/de.json';
import { TripWorkspaceHarness } from './TripWorkspaceHarness';

function scheduledStop(id: string, category: string, start: string, end = start): ScheduledPoi {
  return {
    poi: { id, name: id, category, city: 'Paris', duration_mins: 0, cost_eur: 0, location: { latitude: 48.85, longitude: 2.35 } },
    scheduled_start: start,
    scheduled_end: end,
  };
}

test('Plan keeps hotel departure and return separate from the configured stay dates', async ({ mount }) => {
  const days = Array.from({ length: 4 }, (_, idx) => ({
    day: idx + 1,
    itinerary: {
      path: [
        scheduledStop('Hotel (Start)', 'hotel', '07:00'),
        scheduledStop('Gallery', 'museum', '10:00', '11:30'),
        scheduledStop('Hotel (End)', 'hotel', '17:50', '17:51'),
      ],
    },
  }));
  const itinerary: OptimizationResult = {
    days,
    metadata: { engine: 'test', version: '1', nodes_evaluated: 0 },
    total_trip_cost: 0,
    travel_constraints: {
      booking_anchors: {
        hotel: { check_in_date: '2028-02-02', check_in_time: '15:30', check_out_date: '2028-02-03', check_out_time: '10:45' },
      },
    },
  };

  const component = await mount(
    <TripUnifiedSidebar
      isOpen
      onToggle={() => {}}
      tripStartDate="2028-02-01"
      days={days}
      selectedDay={2}
      onSelectDay={() => {}}
      itinerary={itinerary}
    />
  );

  await expect(component.getByText('Leave 07:00', { exact: true })).toBeVisible();
  await expect(component.getByText('Back 17:50', { exact: true })).toBeVisible();
  await expect(component.getByText('10:00 - 11:30', { exact: true })).toBeVisible();
  await expect(component.getByText('07:00 - 07:00', { exact: true })).toHaveCount(0);
  await expect(component.getByText('Check-in: 15:30', { exact: true })).toBeVisible();
  await expect(component.getByText('Check-out: 10:45', { exact: true })).toHaveCount(0);
});

test('Plan collapses generated hotel anchors into one hotel without departure or return times', async ({ mount }) => {
  const hotelStop = (start: string, id = 'hotel-base', name = 'Grand Hotel'): ScheduledPoi => ({
    poi: {
      id,
      name,
      category: 'hotel',
      city: 'Paris',
      duration_mins: 0,
      cost_eur: 0,
      location: { latitude: 48.85, longitude: 2.35 },
    },
    scheduled_start: start,
    scheduled_end: start,
  });
  const days: DayOutput[] = [{
    day: 1,
    itinerary: { path: [hotelStop('09:00'), hotelStop('09:01')] },
  }];

  const component = await mount(
    <TripUnifiedSidebar
      isOpen
      onToggle={() => {}}
      tripStartDate="2028-02-01"
      days={days}
      selectedDay={1}
      onSelectDay={() => {}}
    />
  );

  await expect(component.getByTestId('poi-stop-card-hotel-base')).toHaveCount(1);
  await expect(component.getByTestId('route-poi-connector')).toHaveCount(0);
  await expect(component.getByText('Grand Hotel', { exact: true })).toHaveCount(1);
  await expect(component.getByText('Leave 09:00', { exact: true })).toHaveCount(0);
  await expect(component.getByText('Back 09:01', { exact: true })).toHaveCount(0);
  await expect(component.getByText('09:00 - 09:01', { exact: true })).toHaveCount(0);
  expect(isSyntheticHotelAnchorPath([hotelStop('09:00'), hotelStop('21:00')])).toBe(true);
  expect(isSyntheticHotelAnchorPath([hotelStop('09:00', 'old-start'), hotelStop('09:01', 'old-end')])).toBe(true);
  expect(isSyntheticHotelAnchorPath([hotelStop('09:00'), hotelStop('09:01', 'hotel-base', 'Airport Inn')])).toBe(false);
  const lockedStop = { ...hotelStop('09:01'), locked: true };
  expect(isSyntheticHotelAnchorPath([hotelStop('09:00'), lockedStop])).toBe(false);
});

test('Plan keeps lower-half drops between collapsed hotel anchors', async ({ mount }) => {
  let updatedItinerary: OptimizationResult | null = null;
  const days: DayOutput[] = [{
    day: 1,
    itinerary: { path: [scheduledStop('hotel-base', 'hotel', '09:00'), scheduledStop('hotel-base', 'hotel', '09:01')] },
  }];

  const component = await mount(
    <TripUnifiedSidebar
      isOpen
      onToggle={() => {}}
      destinationCity="Paris"
      days={days}
      selectedDay={1}
      onSelectDay={() => {}}
      itinerary={{ days, metadata: { engine: 'test', version: '1', nodes_evaluated: 0 }, total_trip_cost: 0 }}
      onItineraryUpdate={(updated) => { updatedItinerary = updated; }}
    />
  );

  const hotelCard = component.getByTestId('poi-stop-card-hotel-base');
  await expect(hotelCard).toBeVisible();
  await expect(component.getByTestId('route-poi-connector')).toHaveCount(0);

  await hotelCard.evaluate((el) => {
    const payload = JSON.stringify({
      source: 'search',
      poi: {
        id: 'new-poi',
        name: 'New POI',
        category: 'attraction',
        duration_mins: 60,
        cost_eur: 0,
        lat: 48.85,
        lng: 2.35,
      },
    });
    const dt = new DataTransfer();
    dt.setData('application/paladio-poi', payload);
    dt.setData('text/plain', payload);
    const rect = el.getBoundingClientRect();
    el.dispatchEvent(new DragEvent('drop', {
      bubbles: true,
      cancelable: true,
      dataTransfer: dt,
      clientY: rect.bottom - 1,
    }));
  });

  await expect.poll(() => updatedItinerary?.days?.[0]?.itinerary?.path?.map((stop) => stop.poi?.id))
    .toEqual(['hotel-base', 'new-poi', 'hotel-base']);
});

test('Plan appends a POI dropped on the collapsed hotel day append target', async ({ mount, page }) => {
  let updatedItinerary: OptimizationResult | null = null;
  const days: DayOutput[] = [{
    day: 1,
    itinerary: { path: [scheduledStop('hotel-base', 'hotel', '09:00'), scheduledStop('hotel-base', 'hotel', '09:01')] },
  }];

  const component = await mount(
    <TripUnifiedSidebar
      isOpen
      onToggle={() => {}}
      destinationCity="Paris"
      days={days}
      selectedDay={1}
      onSelectDay={() => {}}
      itinerary={{ days, metadata: { engine: 'test', version: '1', nodes_evaluated: 0 }, total_trip_cost: 0 }}
      onItineraryUpdate={(updated) => { updatedItinerary = updated; }}
    />
  );

  const appendTarget = component.getByTestId('route-day-append-drop-1');
  await expect(appendTarget).toBeVisible();
  await expect(component.getByTestId('route-poi-connector')).toHaveCount(0);

  await appendTarget.evaluate((el) => {
    const payload = JSON.stringify({
      source: 'search',
      poi: {
        id: 'new-poi',
        name: 'New POI',
        category: 'attraction',
        duration_mins: 60,
        cost_eur: 0,
        lat: 48.85,
        lng: 2.35,
      },
    });
    const dt = new DataTransfer();
    dt.setData('application/paladio-poi', payload);
    dt.setData('text/plain', payload);
    el.dispatchEvent(new DragEvent('drop', {
      bubbles: true,
      cancelable: true,
      dataTransfer: dt,
    }));
  });

  await page.getByRole('button', { name: 'PROCEED' }).click();
  await expect.poll(() => updatedItinerary?.days?.[0]?.itinerary?.path?.map((stop) => stop.poi?.id))
    .toEqual(['hotel-base', 'hotel-base', 'new-poi']);
});

test('Plan shows both booking times once on a single day with an older wallet booking', async ({ mount, page }) => {
  const tripId = 'legacy-hotel-trip';
  await page.route(`**/trips/${tripId}/tickets?*`, (route) => route.fulfill({
    json: [{
      trip_id: tripId,
      ticket_type: 'hotel',
      title: 'Grand Hotel',
      status: 'confirmed',
      source: 'manual',
      start_time: '2028-02-02T05:15:00Z',
      start_tz: 'America/New_York',
      end_time: '2028-02-03T02:30:00Z',
      end_tz: 'America/New_York',
    }],
  }));
  const days = [{ day: 1, itinerary: { path: [scheduledStop('Grand Hotel', 'hotel', '12:00')] } }];
  const component = await mount(
    <TripUnifiedSidebar
      isOpen
      onToggle={() => {}}
      tripId={tripId}
      tripStartDate="2028-02-02"
      days={days}
      selectedDay="all"
      onSelectDay={() => {}}
    />
  );

  const hotelCard = component.getByTestId('poi-stop-card-Grand Hotel');
  await expect(hotelCard.getByText('12:00', { exact: true })).toBeVisible();
  await expect(component.getByText('Check-in: 00:15', { exact: true })).toHaveCount(1);
  await expect(component.getByText('Check-out: 21:30', { exact: true })).toHaveCount(1);
  await expect(hotelCard.getByText(/Leave|Back|12:00 - 12:00/)).toHaveCount(0);
});

test('Hotel labels ignore a lone ticket for a different named hotel but keep the unknown-hotel fallback', () => {
  const ticket: TripTicket = {
    id: 'airport-inn',
    trip_id: 'test-trip',
    ticket_type: 'hotel',
    title: 'Airport Inn',
    status: 'confirmed',
    source: 'manual',
    start_time: '2028-02-02T15:00:00',
    metadata: {},
    user_modified: false,
    visibility: 'trip',
    pinned: false,
    drift: false,
    created_at: '2028-02-01T10:00:00Z',
    updated_at: '2028-02-01T10:00:00Z',
  };
  const labelsFor = (hotelName: string, tickets = [ticket]) => getHotelStayLabels(
    null,
    [{ day: 1, itinerary: { path: [scheduledStop(hotelName, 'hotel', '12:00')] } }],
    '2028-02-02',
    tickets,
    (key) => key,
  );

  expect(labelsFor('Grand Hotel').size).toBe(0);
  expect(labelsFor('Hotel (Start)').get(1)).toEqual(['poi_detail.checkin_colon 15:00']);
  expect(labelsFor('Hotel (Start)', [ticket, { ...ticket, id: 'grand-hotel', title: 'Grand Hotel' }]).size).toBe(0);
});

test('Plan omits unconfigured booking times and keeps a known check-out on the only hotel day', async ({ mount }) => {
  const days: DayOutput[] = [
    { day: 1, itinerary: { path: [scheduledStop('Airport', 'airport', '09:00', '10:00')] } },
    { day: 2, itinerary: { path: [scheduledStop('Grand Hotel', 'hotel', '08:00')] } },
  ];
  const itinerary: OptimizationResult = {
    days,
    metadata: { engine: 'test', version: '1', nodes_evaluated: 0 },
    total_trip_cost: 0,
    hotel: { name: 'Grand Hotel', check_in_date: '2028-02-01', check_out_time: '11:30' },
  };
  const component = await mount(
    <TripUnifiedSidebar
      isOpen
      onToggle={() => {}}
      tripStartDate="2028-02-01"
      days={days}
      selectedDay={2}
      onSelectDay={() => {}}
      itinerary={itinerary}
    />
  );

  await expect(component.getByText('Check-out: 11:30', { exact: true })).toBeVisible();
  await expect(component.getByText(/Check-in:/)).toHaveCount(0);
});

test.describe('Trip Workspace Renovated Components', () => {
  test('TripWorkspaceHeader renders destination, tabs, and handles tab switching', async ({ mount }) => {
    let currentTab = 'plan';
    const component = await mount(
      <LocationProvider><TripWorkspaceHeader
        destination="Iceland: The Ring Road"
        startDate="2027-09-12"
        endDate="2027-09-18"
        activeTab={currentTab as any}
        onTabChange={(tab) => {
          currentTab = tab;
        }}
        />
      </LocationProvider>
    );

    await expect(component.getByText('Iceland: The Ring Road')).toBeVisible();
    await expect(component.getByText('Plan')).toBeVisible();
    await expect(component.getByText('Wallet')).toBeVisible();
    await expect(component.getByText('Costs')).toBeVisible();
    await expect(component.getByText('Photos')).toBeVisible();
    await expect(component.getByRole('button', { name: 'Plan' })).toBeVisible();
    await expect(component.getByRole('button', { name: 'Wallet' })).toBeVisible();
    await expect(component.getByRole('button', { name: 'Costs' })).toBeVisible();
    await expect(component.getByRole('button', { name: 'Photos' })).toBeVisible();
    await expect(component.getByRole('button', { name: 'Configuration' })).toBeVisible();

    // Ensure tabs contain no number badges
    const allTabSpans = await component.getByRole('tablist').locator('span').allInnerTexts();
    expect(allTabSpans.some((text) => /^\d+$/.test(text.trim()))).toBe(false);
  });



  test('TripWorkspaceHeader renders animated sliding pill indicator and transitions on tab click', async ({ mount }) => {
    let currentTab = 'plan';
    const component = await mount(
      <LocationProvider><TripWorkspaceHeader
        destination="Iceland: The Ring Road"
        activeTab={currentTab as any}
        onTabChange={(tab) => {
          currentTab = tab;
        }}
        />
      </LocationProvider>
    );

    const nav = component.getByRole('tablist');
    await expect(nav).toBeVisible();

    const indicator = nav.locator('div[aria-hidden="true"]');
    await expect(indicator).toBeVisible();

    // Click Costs tab
    const costsBtn = component.getByRole('button', { name: /Costs/i });
    await costsBtn.click();
    expect(currentTab).toBe('costs');

    // Click Configuration tab
    const configBtn = component.getByRole('button', { name: /Configuration/i });
    await configBtn.click();
    expect(currentTab).toBe('config');
  });

  test('TripSpeedDial renders circular FAB and pops up Edit Mode, Day Resolver, and View switch', async ({ mount }) => {
    let editMode = false;
    let resolved = false;
    let viewMode = 'simple';

    const component = await mount(
      <TripSpeedDial
        isEditMode={editMode}
        onToggleEditMode={() => {
          editMode = !editMode;
        }}
        onToggleDropWaypoint={() => {
          resolved = true;
        }}
        isReoptimizing={false}
        transitMode={viewMode as 'simple' | 'detailed'}
        onToggleTransitMode={() => {
          viewMode = viewMode === 'simple' ? 'detailed' : 'simple';
        }}
        selectedDay={1}
      />
    );

    // Initial state: trigger button visible with three-line menu icon
    const triggerBtn = component.getByTestId('speed-dial-trigger');
    await expect(triggerBtn).toBeVisible();

    // Click trigger to pop up action buttons
    await triggerBtn.click();

    // Check three action buttons are visible
    const editBtn = component.getByTestId('speed-dial-edit-mode');
    await expect(editBtn).toBeVisible();
    await expect(component.getByText('EDIT ROUTE')).toBeVisible();

    const waypointBtn = component.getByTestId('speed-dial-waypoint');
    await expect(waypointBtn).toBeVisible();
    await expect(component.getByText('DROP WAYPOINT')).toBeVisible();

    const viewBtn = component.getByTestId('speed-dial-view-toggle');
    await expect(viewBtn).toBeVisible();
    await expect(component.getByText('VIEW: SIMPLE')).toBeVisible();

    // Trigger edit mode click
    await editBtn.click();
    expect(editMode).toBe(true);

    // Reopen dial for waypoint action
    await triggerBtn.click();
    await waypointBtn.click();
    expect(resolved).toBe(true);

    // Reopen dial for view mode switch
    await triggerBtn.click();
    await viewBtn.click();
    expect(viewMode).toBe('detailed');
  });

  test('TripUnifiedSidebar renders unified floating card panel with Route, Search, and Saved tabs', async ({ mount }) => {
    const mockDays: DayOutput[] = [
      {
        day: 1,
        theme: 'Arrival & Old Town',
        itinerary: {
          path: [
            {
              poi: { id: 'p1', name: 'Sagrada Familia', category: 'monument', duration_mins: 90, cost_eur: 26 },
              arrival_time: 540,
              departure_time: 630,
            } as any,
            {
              poi: { id: 'p2', name: 'Park Guell', category: 'park', duration_mins: 75, cost_eur: 10 },
              arrival_time: 660,
              departure_time: 735,
            } as any,
          ],
        },
      },
      { day: 2, theme: 'Museums & Art', itinerary: { path: [] } },
      { day: 3, theme: 'Parks & Panorama', itinerary: { path: [] } },
    ];
    let selectedDay: number | 'all' = 1;
    let selectedCategory: string | null = null;

    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Barcelona"
        days={mockDays}
        selectedDay={selectedDay}
        onSelectDay={(day) => {
          selectedDay = day;
        }}
        categoryFilter={selectedCategory as any}
        onCategoryFilterChange={(cat) => {
          selectedCategory = cat;
        }}
      />
    );

    // Verify main unified card is visible
    const unifiedCard = component.getByTestId('trip-unified-sidebar');
    await expect(unifiedCard).toBeVisible();

    // Verify narrower width in route tab (380px)
    await expect(unifiedCard).toHaveCSS('width', '380px');

    // Verify dashed connector between route POIs
    const connector = component.getByTestId('route-poi-connector');
    await expect(connector.first()).toBeVisible();

    // Verify top navigation tabs: Route, Search, Transit, Weather, Saved, Agent
    const routeTab = component.getByTestId('tab-route');
    const searchTab = component.getByTestId('tab-search');
    const transitTab = component.getByTestId('tab-transit');
    const weatherTab = component.getByTestId('tab-weather');
    const savedTab = component.getByTestId('tab-saved');
    const agentTab = component.getByTestId('tab-agent');
    await expect(routeTab).toBeVisible();
    await expect(searchTab).toBeVisible();
    await expect(transitTab).toBeVisible();
    await expect(weatherTab).toBeVisible();
    await expect(savedTab).toBeVisible();
    await expect(agentTab).toBeVisible();

    // Verify only the active tab displays its name, others display only icons
    await expect(routeTab).toHaveText('Route');
    await expect(searchTab).not.toHaveText('Search');
    await expect(transitTab).not.toHaveText('Transit');
    await expect(weatherTab).not.toHaveText('Weather');
    await expect(savedTab).not.toHaveText('Saved');
    await expect(agentTab).not.toHaveText('Agent');

    // Route tab is active by default -> Days bar should be visible
    const daysBar = component.getByTestId('day-selector-tabs');
    await expect(daysBar).toBeVisible();
    await expect(component.getByTestId('day-tab-all')).toBeVisible();
    await expect(component.getByTestId('day-tab-1')).toBeVisible();
    await expect(component.getByTestId('day-tab-2')).toBeVisible();
    await expect(component.getByTestId('day-tab-3')).toBeVisible();

    // Switch to Search tab
    await searchTab.click();

    // Verify Search tab now displays its name while Route tab only displays its icon
    await expect(searchTab).toHaveText('Search');
    await expect(routeTab).not.toHaveText('Route');
    await expect(transitTab).not.toHaveText('Transit');
    await expect(weatherTab).not.toHaveText('Weather');
    await expect(savedTab).not.toHaveText('Saved');

    // Verify width animates/resizes to wider format (520px) in Search tab
    await expect(unifiedCard).toHaveCSS('width', '520px');

    // Verify header in "All" tab says "Recommended for you"
    await expect(component.getByText('Recommended for you')).toBeVisible();

    // Now categories bar should be visible
    const categoriesBar = component.getByTestId('category-selector-tabs');
    await expect(categoriesBar).toBeVisible();
    await expect(component.getByTestId('category-tab-all')).toBeVisible();
    await expect(component.getByTestId('category-tab-museum')).toBeVisible();
    await expect(component.getByTestId('category-tab-restaurant')).toBeVisible();

    // Verify Search input and button are visible
    const searchInput = component.getByTestId('unified-search-input');
    await expect(searchInput).toBeVisible();
    await expect(component.getByTestId('unified-search-btn')).toBeVisible();

    // Verify Custom Dropdowns in Search Tab (Sort Order)
    await expect(component.getByTestId('sort-order-dropdown')).toBeVisible();

    // Selecting a category
    await component.getByTestId('category-tab-museum').click();
    expect(selectedCategory).toBe('museum');

    // Switch back to Route tab -> width returns to 380px
    await routeTab.click();
    await expect(unifiedCard).toHaveCSS('width', '380px');

    // Switch to Saved/Collections tab
    await savedTab.click();
    await expect(component.getByText(/Collections|Saved/i).first()).toBeVisible();

    // Switch to Agent tab
    await agentTab.click();
    await expect(agentTab).toHaveText('Agent');
    await expect(unifiedCard).toHaveCSS('width', '520px');
  });

  test('TripUnifiedSidebar handles POI drag-and-drop into itinerary slots', async ({ mount }) => {
    let updatedItinerary: any = null;
    const mockDays: DayOutput[] = [
      {
        day: 1,
        theme: 'Discovery',
        itinerary: {
          path: [
            {
              poi: { id: 'p1', name: 'Existing Stop 1', category: 'attraction', duration_mins: 60, cost_eur: 15 },
              arrival_time: 600,
              departure_time: 660,
            } as any,
            {
              poi: { id: 'p2', name: 'Existing Stop 2', category: 'museum', duration_mins: 75, cost_eur: 20 },
              arrival_time: 680,
              departure_time: 755,
            } as any,
          ],
        },
      },
    ];

    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Tokyo"
        days={mockDays}
        selectedDay={1}
        onSelectDay={() => {}}
        itinerary={{ days: mockDays } as any}
        onItineraryUpdate={(newItin) => {
          updatedItinerary = newItin;
        }}
      />
    );

    // Initial stop is present
    await expect(component.getByText('Existing Stop 1')).toBeVisible();

    // Route tab button has onDragOver and onDragEnter
    const routeTab = component.getByTestId('tab-route');
    await routeTab.dispatchEvent('dragover');
    await expect(routeTab).toHaveText('Route');

    // Simulate drop of a new POI onto the connector drop zone
    const dropTarget = component.getByTestId('route-poi-connector').first();
    await dropTarget.evaluate((el) => {
      const dt = new DataTransfer();
      const payload = JSON.stringify({
        source: 'search',
        poi: {
          id: 'new-p2',
          name: 'Tokyo Tower',
          category: 'monument',
          duration_mins: 90,
          cost_eur: 20,
          lat: 35.6586,
          lng: 139.7454,
        },
      });
      dt.setData('application/paladio-poi', payload);
      dt.setData('text/plain', payload);
      const ev = new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      });
      el.dispatchEvent(ev);
    });

    // onItineraryUpdate was called and new stop is in itinerary
    expect(updatedItinerary).not.toBeNull();
    const day1Path = updatedItinerary.days[0].itinerary.path;
    expect(day1Path.some((s: any) => s.poi?.name === 'Tokyo Tower')).toBe(true);
  });

  test('TripUnifiedSidebar hides day add/remove buttons and POI blue outlines outside edit mode', async ({ mount }) => {
    const mockDays: DayOutput[] = [
      {
        day: 1,
        theme: 'Arrival & Old Town',
        itinerary: {
          path: [
            {
              poi: { id: 'hotel-1', name: 'Hotel Grand Central', category: 'hotel' },
              arrival_time: 540,
              departure_time: 600,
            } as any,
            {
              poi: { id: 'p1', name: 'Sagrada Familia', category: 'monument' },
              arrival_time: 620,
              departure_time: 700,
            } as any,
          ],
        },
      },
      { day: 2, theme: 'Museums & Art', itinerary: { path: [] } },
    ];

    // 1. Mount outside edit mode (isEditMode = false)
    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Barcelona"
        days={mockDays}
        selectedDay={1}
        onSelectDay={() => {}}
        onAddDay={() => {}}
        onRemoveDay={() => {}}
        hotelAnchor={{ name: 'Hotel Grand Central', lat: 41.3851, lng: 2.1734 }}
        isEditMode={false}
      />
    );

    // Verify + and - buttons are NOT rendered outside edit mode
    await expect(component.getByTestId('add-day-tab-btn')).toHaveCount(0);
    await expect(component.getByTestId('remove-day-tab-1')).toHaveCount(0);
    await expect(component.getByTestId('remove-day-tab-2')).toHaveCount(0);

    // Verify hotel stop card does not have blue outline (2px #2563EB) outside edit mode
    const hotelCard = component.getByTestId('poi-stop-card-hotel-1');
    await expect(hotelCard).toBeVisible();
    await expect(hotelCard).not.toHaveCSS('border-color', 'rgb(37, 99, 235)');

    // 2. Re-mount with isEditMode = true
    await component.update(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Barcelona"
        days={mockDays}
        selectedDay={1}
        onSelectDay={() => {}}
        onAddDay={() => {}}
        onRemoveDay={() => {}}
        hotelAnchor={{ name: 'Hotel Grand Central', lat: 41.3851, lng: 2.1734 }}
        isEditMode={true}
      />
    );

    // Verify + and - buttons are now visible in edit mode
    await expect(component.getByTestId('add-day-tab-btn')).toBeVisible();
    await expect(component.getByTestId('remove-day-tab-1')).toBeVisible();
    await expect(component.getByTestId('remove-day-tab-2')).toBeVisible();

    // Verify hotel stop card (anchor/fixed) now has blue outline (#2563EB) in edit mode
    await expect(hotelCard).toHaveCSS('border-color', 'rgb(37, 99, 235)');
  });

  test('TripUnifiedSidebar displays Download POIs Database button when city POI database is erased and shows spinner on click', async ({ mount, page }) => {
    test.setTimeout(30000);

    // Mock /pois/search to return city_total_pois: 0
    await page.route('**/api/pois/search*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          city: 'Bangkok',
          query: '',
          search_type: 'recommendations',
          exact_match_found: false,
          results: [],
          total: 0,
          city_total_pois: 0,
          is_hydrating: false,
        }),
      });
    });

    // Mock /pois/city/Bangkok/download
    await page.route('**/api/pois/city/*/download', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'initiated',
          city: 'Bangkok',
          task_id: 'test-download-task',
          message: 'POI database download initiated for Bangkok.',
        }),
      });
    });

    // Mock status endpoint
    await page.route('**/api/pois/city/*/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          city: 'Bangkok',
          poi_count: 0,
          is_hydrating: false,
        }),
      });
    });

    const mockDays: DayOutput[] = [
      {
        day: 1,
        theme: 'Arrival',
        itinerary: { path: [] },
      },
    ];

    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Bangkok"
        days={mockDays}
        selectedDay="all"
        onSelectDay={() => {}}
      />
    );

    // Switch to Search tab
    await component.getByRole('button', { name: 'Search', exact: true }).click();

    // Verify Download POI Database card and button appear
    const downloadCard = component.getByTestId('poi-database-download-card');
    await expect(downloadCard).toBeVisible();
    await expect(component.getByText('POI Database Required')).toBeVisible();

    const downloadBtn = component.getByTestId('download-pois-database-btn');
    await expect(downloadBtn).toBeVisible();
    await expect(downloadBtn).toHaveText(/Download POIs Database/i);

    // Click download button
    await downloadBtn.click();

    // Verify spinner and downloading state appear
    const spinnerState = component.getByTestId('download-pois-spinner');
    await expect(spinnerState).toBeVisible();
    await expect(spinnerState).toHaveText(/Downloading POIs? database for Bangkok/i);
  });

  test('TripUnifiedSidebar allows editing day name in edit mode and fires onRenameDay', async ({ mount }) => {
    let renamedDay: number | null = null;
    let renamedTitle: string | null = null;

    const mockDays: DayOutput[] = [
      {
        day: 1,
        theme: 'Fashion & Boutiques',
        itinerary: { path: [] },
      },
      {
        day: 2,
        theme: 'Temples & Riverside',
        itinerary: { path: [] },
      },
    ];

    // 1. Outside edit mode, input is not rendered
    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Bangkok"
        days={mockDays}
        selectedDay={1}
        onSelectDay={() => {}}
        isEditMode={false}
      />
    );

    await expect(component.getByTestId('edit-day-name-input-1')).toHaveCount(0);
    await expect(component.getByText(/Día 1 — Fashion & Boutiques|Day 1 — Fashion & Boutiques/i)).toBeVisible();

    // 2. In edit mode, input is rendered with current theme
    await component.update(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Bangkok"
        days={mockDays}
        selectedDay={1}
        onSelectDay={() => {}}
        isEditMode={true}
        onRenameDay={(day, newTheme) => {
          renamedDay = day;
          renamedTitle = newTheme;
        }}
      />
    );

    const input = component.getByTestId('edit-day-name-input-1');
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('Fashion & Boutiques');

    // 3. Edit the day name and press Enter
    await input.fill('Shopping & Night Markets');
    await input.press('Enter');

    expect(renamedDay).toBe(1);
    expect(renamedTitle).toBe('Shopping & Night Markets');
  });

  test('TripUnifiedSidebar switches day on hover during POI drag', async ({ mount, page }) => {
    let selectedDay: number | 'all' = 1;
    const mockDays: any[] = [
      {
        day: 1,
        theme: 'Historical Shrines',
        itinerary: {
          path: [
            {
              poi: {
                id: 'poi-1',
                name: 'Senso-ji Temple',
                category: 'attraction',
                lat: 35.7147,
                lng: 139.7966,
                duration_mins: 60,
                cost_eur: 0,
              },
              arrival_time: '09:00',
              departure_time: '10:00',
            },
          ],
        },
      },
      {
        day: 2,
        theme: 'Modern Architecture',
        itinerary: {
          path: [
            {
              poi: {
                id: 'poi-2',
                name: 'Tokyo Skytree',
                category: 'attraction',
                lat: 35.71,
                lng: 139.8107,
                duration_mins: 75,
                cost_eur: 18,
              },
              arrival_time: '11:00',
              departure_time: '12:15',
              visit_duration_minutes: 75,
            },
          ],
        },
      },
    ];

    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Tokyo"
        days={mockDays as DayOutput[]}
        selectedDay={selectedDay}
        onSelectDay={(d) => {
          selectedDay = d;
        }}
        isEditMode={false}
      />
    );

    // Set simulated active POI on window
    await page.evaluate(() => {
      (window as any).__paladioActivePoi = {
        source: 'map',
        poi: { id: 'poi-3', name: 'Ueno Park', category: 'park' },
      };
    });

    const day2Tab = component.getByTestId('day-tab-2');
    await expect(day2Tab).toBeVisible();

    // Trigger dragover on Day 2 tab with real DataTransfer object
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="day-tab-2"]');
      const dt = new DataTransfer();
      dt.setData('application/paladio-poi', 'test');
      const ev = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
      el?.dispatchEvent(ev);
    });

    // Wait for the hover dwell time (180ms)
    await page.waitForTimeout(250);

    expect(selectedDay).toBe(2);
  });

  test('cleanupCustomDragPreview applies fade-out animation and transition styles on drag end', async ({ mount, page }) => {
    const mockDays: DayOutput[] = [
      {
        day: 1,
        theme: 'Historical Shrines',
        itinerary: { path: [] },
      },
    ];

    await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Tokyo"
        days={mockDays}
        selectedDay={1}
        onSelectDay={() => {}}
        isEditMode={false}
      />
    );

    // Wait for useEffect listeners to register
    await page.waitForTimeout(100);

    await page.evaluate(() => {
      const el = document.createElement('div');
      el.setAttribute('data-paladio-custom-drag-preview', 'true');
      el.style.opacity = '1';
      document.body.appendChild(el);
      window.dispatchEvent(new CustomEvent('paladio:drag-ended'));
    });

    const isFading = await page.evaluate(() => {
      const el = document.querySelector('[data-paladio-custom-drag-preview]');
      return {
        fadingAttr: el?.getAttribute('data-paladio-fading-out'),
        opacity: (el as HTMLElement)?.style.opacity,
        transition: (el as HTMLElement)?.style.transition,
      };
    });

    expect(isFading.fadingAttr).toBe('true');
    expect(isFading.opacity).toBe('0');
    expect(isFading.transition).toContain('opacity 220ms');
  });

  test('custom drag preview card remains solid and tracks cursor during real mouse drag', async ({ mount, page }) => {
    const mockDays: DayOutput[] = [
      {
        day: 1,
        theme: 'Historical Shrines',
        itinerary: {
          path: [
            {
              poi: {
                id: 'poi-meiji',
                name: 'Meiji Jingu Shrine',
                city: 'Tokyo',
                category: 'shrine',
                location: { latitude: 35.6764, longitude: 139.6993 },
                duration_mins: 60,
                cost_eur: 0,
              },
              arrival_time: '09:00',
              departure_time: '10:00',
            },
          ],
        },
      },
    ];

    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Tokyo"
        days={mockDays}
        selectedDay={1}
        onSelectDay={() => {}}
        isEditMode={false}
      />
    );

    const card = component.locator('[data-testid^="poi-stop-card-"]').first();
    await expect(card).toBeVisible();
    const box = await card.boundingBox();
    expect(box).not.toBeNull();

    const startX = box!.x + box!.width / 2;
    const startY = box!.y + box!.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 40, startY + 30, { steps: 5 });
    await page.mouse.move(startX + 120, startY + 80, { steps: 8 });
    await page.waitForTimeout(200);

    const midDragState = await page.evaluate(() => {
      const previews = document.querySelectorAll<HTMLElement>('[data-paladio-custom-drag-preview]');
      const el = previews[0];
      return {
        count: previews.length,
        opacity: el?.style.opacity,
        fadingAttr: el?.getAttribute('data-paladio-fading-out'),
        text: el?.textContent || '',
        left: el ? parseFloat(el.style.left) : NaN,
        top: el ? parseFloat(el.style.top) : NaN,
      };
    });

    expect(midDragState.count).toBe(1);
    expect(midDragState.opacity).toBe('1');
    expect(midDragState.fadingAttr).toBeNull();
    expect(midDragState.text).toContain('Meiji Jingu Shrine');
    expect(midDragState.left).toBeGreaterThan(startX + 40);
    expect(midDragState.top).toBeGreaterThan(startY + 20);

    await page.mouse.up();
    await expect(page.locator('[data-paladio-custom-drag-preview]')).toHaveCount(0);
  });

  test('custom drag preview card survives blur/idle mousemove and Search tab switch during real drag', async ({ mount, page }) => {
    await page.route('**/pois/search*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          city: 'Tokyo',
          query: '',
          search_type: 'all',
          total: 1,
          city_total_pois: 1,
          results: [
            {
              id: 'poi-gallery',
              name: 'Meiji Memorial Picture Gallery',
              category: 'museum',
              lat: 35.6787,
              lng: 139.7176,
              duration_mins: 120,
              cost_eur: 12,
            },
          ],
        }),
      });
    });

    const mockDays: DayOutput[] = [
      {
        day: 1,
        theme: 'Historical Shrines',
        itinerary: { path: [] },
      },
    ];

    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Tokyo"
        days={mockDays}
        selectedDay={1}
        onSelectDay={() => {}}
        isEditMode={false}
      />
    );

    // 1. Verify Route card drag survives stray window blur and untrusted/single idle mousemove (buttons=0)
    await component.getByTestId('tab-search').click();
    const searchCard = component.getByTestId('poi-card-poi-gallery');
    await expect(searchCard).toBeVisible();

    const box = await searchCard.boundingBox();
    expect(box).not.toBeNull();
    const startX = box!.x + box!.width / 2;
    const startY = box!.y + box!.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 100, startY - 40, { steps: 10 });
    await page.waitForTimeout(300);

    // Simulate stray window blur and synthetic mousemove (buttons=0) mid-drag
    await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 0, clientX: 120, clientY: 120 }));
    });
    await page.waitForTimeout(100);

    const midDragState = await page.evaluate(() => {
      const previews = document.querySelectorAll<HTMLElement>('[data-paladio-custom-drag-preview]');
      const el = previews[0];
      const routeCardsVisible = Boolean(document.querySelector('[data-testid="tab-route"]'));
      const searchCardBox = document.querySelector('[data-testid="poi-card-poi-gallery"]')?.getBoundingClientRect();
      return {
        count: previews.length,
        opacity: el?.style.opacity,
        fadingAttr: el?.getAttribute('data-paladio-fading-out'),
        text: el?.textContent || '',
        routeCardsVisible,
        searchCardOffscreen: searchCardBox ? searchCardBox.left < -1000 : true,
      };
    });

    expect(midDragState.count).toBe(1);
    expect(midDragState.opacity).toBe('1');
    expect(midDragState.fadingAttr).toBeNull();
    expect(midDragState.text).toContain('Meiji Memorial Picture Gallery');
    expect(midDragState.routeCardsVisible).toBe(true);
    expect(midDragState.searchCardOffscreen).toBe(true);

    await page.mouse.up();
    await expect(page.locator('[data-paladio-custom-drag-preview]')).toHaveCount(0);
  });

  test('TripUnifiedSidebar auto-scrolls route content when dragging near top/bottom edges', async ({ mount, page }) => {
    // Generate 15 stops so the container is tall and scrollable
    const pathStops = Array.from({ length: 15 }, (_, i) => ({
      poi: {
        id: `stop-${i + 1}`,
        name: `Stop Venue #${i + 1}`,
        category: 'attraction',
        lat: 35.6 + i * 0.005,
        lng: 139.7 + i * 0.005,
        duration_mins: 45,
        cost_eur: 5,
      },
      arrival_time: `${9 + Math.floor(i / 2)}:${i % 2 === 0 ? '00' : '30'}`,
      departure_time: `${10 + Math.floor(i / 2)}:${i % 2 === 0 ? '00' : '30'}`,
      visit_duration_minutes: 45,
    }));

    const mockDays: any[] = [
      {
        day: 1,
        theme: 'Long Day of Exploration',
        itinerary: { path: pathStops },
      },
    ];

    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Tokyo"
        days={mockDays as DayOutput[]}
        selectedDay={1}
        onSelectDay={() => {}}
        isEditMode={false}
      />
    );

    // Set simulated active POI on window
    await page.evaluate(() => {
      (window as any).__paladioActivePoi = {
        source: 'map',
        poi: { id: 'poi-dragged', name: 'Floating Place', category: 'attraction' },
      };
    });

    // Make sure scroll container has overflow and measurable height in test runner
    const scrollContainer = component.locator('.no-scrollbar').first();
    await expect(scrollContainer).toBeVisible();

    await page.evaluate(() => {
      const el = document.querySelector('.no-scrollbar') as HTMLElement | null;
      if (el) {
        el.style.height = '300px';
        el.style.maxHeight = '300px';
        el.style.overflowY = 'auto';
      }
    });

    // Initial scrollTop is 0
    const initialScrollTop = await page.evaluate(() => {
      const el = document.querySelector('.no-scrollbar') as HTMLElement | null;
      return el?.scrollTop ?? 0;
    });
    expect(initialScrollTop).toBe(0);

    // Hover near the bottom edge of the scroll container
    await page.evaluate(() => {
      const el = document.querySelector('.no-scrollbar') as HTMLElement | null;
      if (el) {
        const rect = el.getBoundingClientRect();
        const dt = new DataTransfer();
        dt.setData('application/paladio-poi', 'test');
        // Dispatch dragover 15px from bottom
        const ev = new DragEvent('dragover', {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
          clientX: rect.left + rect.width / 2,
          clientY: rect.bottom - 15,
        });
        window.dispatchEvent(ev);
      }
    });

    // Let the rAF loop run for a few frames
    await page.waitForTimeout(200);

    const scrolledDownTop = await page.evaluate(() => {
      const el = document.querySelector('.no-scrollbar') as HTMLElement | null;
      return el?.scrollTop ?? 0;
    });

    // Must have scrolled down
    expect(scrolledDownTop).toBeGreaterThan(0);

    // Now hover near the top edge to scroll back up
    await page.evaluate(() => {
      const el = document.querySelector('.no-scrollbar') as HTMLElement | null;
      if (el) {
        const rect = el.getBoundingClientRect();
        const dt = new DataTransfer();
        dt.setData('application/paladio-poi', 'test');
        // Dispatch dragover 15px from top
        const ev = new DragEvent('dragover', {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + 15,
        });
        window.dispatchEvent(ev);
      }
    });

    // Let rAF scroll up
    await page.waitForTimeout(200);

    const scrolledUpTop = await page.evaluate(() => {
      const el = document.querySelector('.no-scrollbar') as HTMLElement | null;
      return el?.scrollTop ?? 0;
    });

    // Must have scrolled back towards 0
    expect(scrolledUpTop).toBeLessThan(scrolledDownTop);

    // Dispatch dragend to ensure animation loop terminates cleanly
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('paladio:drag-ended'));
    });
  });
});





test.describe('TripWorkspaceHeader at phone widths', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('fits 360px and 390px with back link, tabs and actions reachable', async ({ mount, page }, testInfo) => {
    let changedTab = '';
    const component = await mount(
      <LocationProvider><TripWorkspaceHeader
        destination="Iceland: The Ring Road"
        startDate="2027-09-12"
        endDate="2027-09-18"
        activeTab="plan"
        onTabChange={(tab) => {
          changedTab = tab;
        }}
        />
      </LocationProvider>
    );

    const header = page.locator('header');
    const expectFits = async (width: number) => {
      const { scrollWidth, clientWidth } = await header.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
      expect(clientWidth).toBe(width);
    };

    await expectFits(360);
    await expect(component.getByRole('link', { name: 'Control Center' })).toBeInViewport();
    await expect(component.getByRole('heading', { level: 1 })).toBeInViewport();
    for (const name of ['Plan', 'Wallet', 'Costs', 'Photos', 'Configuration']) {
      await expect(component.getByRole('button', { name })).toBeInViewport();
    }
    const share = component.getByTestId('trip-share-button');
    await expect(share).toBeInViewport();
    await share.click();
    await component.getByRole('button', { name: 'Costs' }).click();
    expect(changedTab).toBe('costs');

    await page.screenshot({ path: testInfo.outputPath('mobile-header-after-360.png') });

    await page.setViewportSize({ width: 390, height: 844 });
    await expectFits(390);
    await expect(component.getByRole('link', { name: 'Control Center' })).toBeInViewport();
    await expect(component.getByRole('heading', { level: 1 })).toBeInViewport();
    await expect(component.getByRole('button', { name: 'Configuration' })).toBeInViewport();
    await expect(share).toBeInViewport();

    await page.screenshot({ path: testInfo.outputPath('mobile-header-after-390.png') });

    await page.route('**/locales/de.json', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(deDict) });
    });
    await page.evaluate(async () => {
      const store = (window as any).__PALADIO_LOCALE_STORE__;
      await store.getState().setLocale('de');
    });
    await expect(component.getByRole('button', { name: 'Konfiguration' })).toBeInViewport();
    await expectFits(390);
    await expect(share).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('mobile-header-after-390-de.png') });

    await page.setViewportSize({ width: 360, height: 740 });
    await expectFits(360);
    await expect(share).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('mobile-header-after-360-de.png') });
  });
});

test.describe('TripWorkspaceHeader at desktop width', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('keeps text labels and fits at 1280px', async ({ mount, page }, testInfo) => {
    const component = await mount(
      <LocationProvider><TripWorkspaceHeader
        destination="Iceland: The Ring Road"
        startDate="2027-09-12"
        endDate="2027-09-18"
        activeTab="plan"
        onTabChange={() => {}}
        />
      </LocationProvider>
    );

    const header = page.locator('header');
    const { scrollWidth, clientWidth } = await header.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);

    for (const label of ['Plan', 'Wallet', 'Costs', 'Photos', 'Configuration', 'Share Expedition']) {
      await expect(component.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(component.getByRole('link', { name: 'Control Center' })).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath('mobile-header-after-1280.png') });

    await page.route('**/locales/de.json', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(deDict) });
    });
    await page.evaluate(async () => {
      const store = (window as any).__PALADIO_LOCALE_STORE__;
      await store.getState().setLocale('de');
    });
    await expect(component.getByText('Konfiguration', { exact: true })).toBeVisible();
    const deWidths = await header.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(deWidths.scrollWidth).toBeLessThanOrEqual(deWidths.clientWidth);
    await page.screenshot({ path: testInfo.outputPath('mobile-header-after-1280-de.png') });
  });
});


test.describe('TripUnifiedSidebar at phone widths', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('tool tabs and day pill fit 360px and 390px in en and de', async ({ mount, page }, testInfo) => {
    const days: DayOutput[] = [{ day: 1, theme: 'Old Town', itinerary: { path: [] } }];
    await mount(
      <LocationProvider>
        <TripUnifiedSidebar
          isOpen={true}
          onToggle={() => {}}
          destinationCity="Barcelona"
          days={days}
          selectedDay="all"
          onSelectDay={() => {}}
          categoryFilter={null}
          onCategoryFilterChange={() => {}}
          sidebarTab="search"
        />
      </LocationProvider>
    );

    await expect(page.getByTestId('trip-unified-sidebar')).toBeVisible();
    await expect(page.getByTestId('sidebar-top-bar')).toBeVisible();

    const expectFits = async (width: number) => {
      const state = await page.evaluate(() => {
        const get = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
        const top = get('sidebar-top-bar');
        const aside = get('trip-unified-sidebar');
        const pill = get('sidebar-day-indicator');
        const chevron = get('sidebar-collapse-btn');
        const tabs = Array.from(top.querySelectorAll('[data-testid^="tab-"]')) as HTMLElement[];
        const rect = (el: HTMLElement) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        };
        return {
          topFits: top.scrollWidth <= top.clientWidth,
          panel: rect(aside),
          pill: rect(pill),
          chevron: rect(chevron),
          tabs: tabs.map(rect),
        };
      });
      expect(state.topFits).toBe(true);
      expect(state.panel.right).toBeLessThanOrEqual(width);
      expect(state.pill.right).toBeLessThanOrEqual(state.panel.right);
      expect(state.chevron.right).toBeLessThanOrEqual(width);
      expect(state.chevron.left).toBeLessThan(state.panel.right);
      expect(state.chevron.right).toBeLessThanOrEqual(state.panel.right);
      for (const tab of state.tabs) {
        expect(tab.right).toBeLessThanOrEqual(state.panel.right);
        expect(tab.right).toBeLessThanOrEqual(state.chevron.left);
      }
    };

    const assertControlsReachable = async () => {
      for (const id of ['tab-route', 'tab-search', 'tab-transit', 'tab-weather', 'tab-saved', 'tab-agent']) {
        await expect(page.getByTestId(id)).toBeInViewport();
      }
      await expect(page.getByTestId('sidebar-day-indicator')).toBeInViewport();
      await expect(page.getByTestId('sidebar-collapse-btn')).toBeInViewport();
    };

    await expectFits(360);
    await assertControlsReachable();
    await page.screenshot({ path: testInfo.outputPath('sidebar-after-360-en.png') });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);
    await expectFits(390);
    await assertControlsReachable();
    await page.screenshot({ path: testInfo.outputPath('sidebar-after-390-en.png') });

    await page.route('**/locales/de.json', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(deDict) });
    });
    await page.evaluate(async () => {
      const store = (window as any).__PALADIO_LOCALE_STORE__;
      await store.getState().setLocale('de');
    });
    await expect(page.getByTestId('tab-saved')).toHaveAttribute('aria-label', 'Sammlungen');
    await expect(page.getByText('Suche', { exact: true })).toBeHidden();
    await expect(page.getByTestId('sidebar-day-indicator')).toHaveText('ALLE TAGE');

    await expectFits(390);
    await assertControlsReachable();
    await page.screenshot({ path: testInfo.outputPath('sidebar-after-390-de.png') });

    await page.setViewportSize({ width: 360, height: 740 });
    await page.waitForTimeout(350);
    await expectFits(360);
    await assertControlsReachable();
    await page.screenshot({ path: testInfo.outputPath('sidebar-after-360-de.png') });
  });
});

test.describe('TripWorkspace side panel handles at phone widths', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('left and right panel handles never overlap and stay tappable', async ({ mount, page }, testInfo) => {
    test.setTimeout(30000);
    const trip = {
      id: 'trip-1',
      destination: 'Barcelona',
      start_date: '2027-09-12',
      end_date: '2027-09-18',
      itinerary_data: {
        days: [{ day: 1, theme: 'Old Town', itinerary: { path: [] } }],
        metadata: { engine: 'test', version: '1', nodes_evaluated: 0 },
        total_trip_cost: 0,
      },
    };
    await mount(<TripWorkspaceHarness trip={trip} />);

    const assertTappable = async (id: string) => {
      const box = await page.getByTestId(id).boundingBox();
      expect(box).not.toBeNull();
      expect(Math.round(box!.width)).toBeGreaterThanOrEqual(36);
      expect(Math.round(box!.height)).toBeGreaterThanOrEqual(36);
      const hit = await page.evaluate((testId) => {
        const el = document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
        const r = el.getBoundingClientRect();
        const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return Boolean(target && (target === el || el.contains(target)));
      }, id);
      expect(hit).toBe(true);
    };

    const assertNoOverlap = async (leftId: string, rightId: string) => {
      const left = await page.getByTestId(leftId).boundingBox();
      const right = await page.getByTestId(rightId).boundingBox();
      expect(left && right).toBeTruthy();
      const intersects =
        left!.x < right!.x + right!.width &&
        right!.x < left!.x + left!.width &&
        left!.y < right!.y + right!.height &&
        right!.y < left!.y + left!.height;
      expect(intersects).toBe(false);
    };

    // Open a POI so the inspector tab exists: the phone layout keeps only the inspector open.
    await expect
      .poll(
        async () => {
          await page.evaluate(() => {
            window.dispatchEvent(
              new CustomEvent('paladio:inspect-poi', {
                detail: { id: 'poi-1', fallbackData: { name: 'Test POI', category: 'attraction', lat: 41.4, lng: 2.17 } },
              })
            );
          });
          return page.getByTestId('poi-inspector-close-arrow').count();
        },
        { timeout: 10000 }
      )
      .toBeGreaterThan(0);
    await expect(page.getByTestId('poi-inspector-close-arrow')).toBeVisible();
    await expect(page.getByTestId('sidebar-expand-btn')).toBeHidden();
    await page.waitForTimeout(400);
    await assertTappable('poi-inspector-close-arrow');
    await page.screenshot({ path: testInfo.outputPath('handles-after-360-inspector-open.png') });

    // Close inspector: left expand and right reopen handles are both visible.
    await page.getByTestId('poi-inspector-close-arrow').click();
    await expect(page.getByTestId('poi-inspector-reopen-arrow')).toBeVisible();
    await expect(page.getByTestId('sidebar-expand-btn')).toBeVisible();
    await page.waitForTimeout(400);
    await assertNoOverlap('sidebar-expand-btn', 'poi-inspector-reopen-arrow');
    await assertTappable('sidebar-expand-btn');
    await assertTappable('poi-inspector-reopen-arrow');
    await page.screenshot({ path: testInfo.outputPath('handles-after-360-both-closed.png') });

    // Left sidebar open, inspector closed: both handles visible and tappable.
    await page.getByTestId('sidebar-expand-btn').click();
    await expect(page.getByTestId('sidebar-collapse-btn')).toBeVisible();
    await expect(page.getByTestId('poi-inspector-reopen-arrow')).toBeVisible();
    await page.waitForTimeout(400);
    await assertNoOverlap('sidebar-collapse-btn', 'poi-inspector-reopen-arrow');
    await assertTappable('sidebar-collapse-btn');
    await assertTappable('poi-inspector-reopen-arrow');
    await page.screenshot({ path: testInfo.outputPath('handles-after-360-sidebar-open.png') });

    // Repeat the open state at 390.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);
    await expect(page.getByTestId('sidebar-collapse-btn')).toBeVisible();
    await expect(page.getByTestId('poi-inspector-reopen-arrow')).toBeVisible();
    await assertNoOverlap('sidebar-collapse-btn', 'poi-inspector-reopen-arrow');
    await assertTappable('sidebar-collapse-btn');
    await assertTappable('poi-inspector-reopen-arrow');
    await page.screenshot({ path: testInfo.outputPath('handles-after-390-sidebar-open.png') });

    // Reopening the inspector on a phone closes the left sidebar.
    await page.getByTestId('poi-inspector-reopen-arrow').click();
    await expect(page.getByTestId('poi-inspector-close-arrow')).toBeVisible();
    await expect(page.getByTestId('sidebar-expand-btn')).toBeHidden();
    await page.waitForTimeout(400);
    await assertTappable('poi-inspector-close-arrow');
    await page.screenshot({ path: testInfo.outputPath('handles-after-390-inspector-open.png') });

    // Closing it leaves both collapsed handles visible and separate.
    await page.getByTestId('poi-inspector-close-arrow').click();
    await expect(page.getByTestId('poi-inspector-reopen-arrow')).toBeVisible();
    await expect(page.getByTestId('sidebar-expand-btn')).toBeVisible();
    await page.waitForTimeout(400);
    await assertNoOverlap('sidebar-expand-btn', 'poi-inspector-reopen-arrow');
    await assertTappable('sidebar-expand-btn');
    await assertTappable('poi-inspector-reopen-arrow');
    await page.screenshot({ path: testInfo.outputPath('handles-after-390-both-closed.png') });
  });
});
