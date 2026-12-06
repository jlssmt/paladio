import type { PoiTransitInfo } from './domain';

export interface PlaceItem {
  id?: string;
  name: string;
  lat: number;
  lng: number;
  category?: string;
  day?: number;
  durationMins?: number;
  costEur?: number;
  similarity?: number;
  matchType?: string;
  description?: string;
  rating?: number | null;
  reviewCount?: number | null;
  source?: string;
  address?: string | null;
  hours?: string[] | null;
  hoursSummary?: string | null;
  costKnown?: boolean;
  durationKnown?: boolean;
}

export interface PoiApiItem {
  id: string;
  name: string;
  category: string;
  lat: number;
  lng: number;
  duration_mins: number;
  cost_eur: number;
  similarity: number;
  iconicity_score?: number;
  match_type?: string;
  description?: string;
  rating?: number;
  review_count?: number | null;
  scoring?: { rating?: number; reviews?: number };
  source?: string;
  metadata?: { source?: string; [key: string]: unknown };
  cost_source?: string | null;
  cost_known?: boolean;
  duration_known?: boolean;
  address?: string | null;
  hours?: string[] | null;
  hours_summary?: string | null;
  photo_url?: string;
  thumbnail_url?: string;
  transit_info?: PoiTransitInfo | null;
}
