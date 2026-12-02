"use client";

import React from 'react';
import { LocationProvider, useDeviceLocation } from '@/contexts/LocationContext';
import { LocationToggle } from '@/components/LocationToggle';

function Probe() {
  const { enabled, position } = useDeviceLocation();
  return (
    <div data-testid="probe">
      {enabled ? 'on' : 'off'}:{position ? `${position.lat},${position.lng}` : 'no-position'}
    </div>
  );
}

export function LocationToggleHarness() {
  return (
    <LocationProvider>
      <LocationToggle />
      <Probe />
    </LocationProvider>
  );
}
