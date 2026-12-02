const EARTH_RADIUS_M = 6_371_000;
const TRIP_NEARBY_RADIUS_M = 50_000;

export const DEVICE_NEARBY_RADIUS_M = 3000;

export interface GeoPoint {
  lat: number;
  lng: number;
}

export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function getDeviceNearbyCircleParam(
  position: GeoPoint | null,
  enabled: boolean,
  hasExplicitArea: boolean,
  query: string,
  tripPoints: GeoPoint[]
): string {
  if (!enabled || !position || hasExplicitArea || query.trim()) return '';
  const nearTrip = tripPoints.some(
    (point) => haversineMeters(position, point) <= TRIP_NEARBY_RADIUS_M
  );
  if (!nearTrip) return '';
  return `&circle_lat=${position.lat}&circle_lng=${position.lng}&circle_radius=${DEVICE_NEARBY_RADIUS_M}`;
}
