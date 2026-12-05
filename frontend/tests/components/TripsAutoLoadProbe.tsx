import React from 'react';
import { useTrips } from '../../src/hooks/useTrips';

export function TripsAutoLoadProbe({ autoLoad }: { autoLoad?: boolean }) {
  const { trips, loading } = useTrips(autoLoad === undefined ? undefined : { autoLoad });
  return (
    <div data-testid="trips-probe" data-loading={String(loading)}>
      {trips.length}
    </div>
  );
}
