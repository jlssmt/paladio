import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { LocationProvider } from '../../src/contexts/LocationContext';
import { TripWorkspace } from '../../src/components/trip-workspace/TripWorkspace';
import type { Trip } from '../../src/hooks/useTrips';

export function TripWorkspaceHarness({ trip }: { trip: Trip }) {
  return (
    <LocationProvider>
      <SearchParamsContext.Provider value={new URLSearchParams()}>
        <TripWorkspace trip={trip} />
      </SearchParamsContext.Provider>
    </LocationProvider>
  );
}
