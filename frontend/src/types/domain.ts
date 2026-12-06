export interface PoiLocation {
    latitude: number;
    longitude: number;
}


export interface PoiScoring {
    google_rating?: number;
    reviews?: number;
}

export interface Poi {
    id?: string;
    name: string;
    city: string;
    category: string;
    cost_eur: number;
    duration_mins: number;
    cost_is_estimated?: boolean;
    cost_source?: string | null;
    open_time_mins_by_day?: number[];
    close_time_mins_by_day?: number[];
    open_time_mins?: number;
    close_time_mins?: number;
    osm_opening_hours?: string | null;
    location: PoiLocation;
    scoring?: PoiScoring;
    tier?: number;
    reason_code?: string;
}

export interface TransitStep {
    type: 'walk' | 'transit' | 'transit_board' | 'transit_alight' | 'transfer' | string;
    instruction: string;
    duration_mins: number;
    distance_km: number;
    transit_line?: string | null;
    headsign?: string | null;
    station_name?: string | null;
    geometry?: [number, number][];
    intermediate_stops?: string[];
    route_color?: string | null;
    route_text_color?: string | null;
    intermediate_stop_details?: Array<{
        name: string;
        lat: number;
        lon: number;
        arrival?: string;
        departure?: string;
    }>;
    departure_time?: string | null;
    arrival_time?: string | null;
}

export interface TransitLeg {
    duration_mins: number;
    cost_eur: number;
    cost_is_estimated: boolean;
    price_source?: string | null;
    mode: 'transit' | 'pedestrian' | 'multimodal' | string;
    steps: TransitStep[];
    airport_surcharge_eur?: number;
    geometry?: [number, number][];
}

export interface TransitRecommendation {
    type: '24H_PASS_RECOMMENDED' | 'SINGLE_TICKETS_OPTIMAL' | string;
    single_tickets_total_eur: number;
    pass_name?: string | null;
    pass_price_eur?: number | null;
    savings_eur: number;
    includes_airport: boolean;
    message?: string | null;
}

export interface ScheduledPoi {
    poi: Poi;
    arrival_time_mins?: number;
    departure_time_mins?: number;
    arrival_time?: string;
    departure_time?: string;
    scheduled_start?: string;
    scheduled_end?: string;
    travel_time_mins_from_prev?: number;
    cost_from_prev?: number;
    transit_from_previous?: TransitLeg | null;
}

export interface DailyItinerary {
    day_index?: number;
    path: ScheduledPoi[];
    total_cost_eur?: number;
    total_time_mins?: number;
    is_valid?: boolean;
    constraint_violations?: string[];
    transit_recommendation?: TransitRecommendation | null;
}

export interface FlightInfo {
    origin_iata: string;
    destination_iata: string;
    departure_time: string;
    arrival_time?: string;
    flight_duration_minutes?: number;
    direction?: 'arrival' | 'departure' | string;
    flight_number?: string;
    airline?: string;
}

export interface DayOutput {
    day: number;
    date?: string;
    itinerary: DailyItinerary;
    flight_info?: FlightInfo;
    inbound_flight?: FlightInfo;
    outbound_flight?: FlightInfo;
    theme?: string;
    anchor?: string;
}

interface HotelStay {
    name?: string | null;
    check_in_date?: string | null;
    check_in_time?: string | null;
    check_out_date?: string | null;
    check_out_time?: string | null;
}

interface HotelStayFields {
    hotel?: HotelStay | null;
    travel_constraints?: {
        start_date?: string;
        hotel?: HotelStay | null;
        booking_anchors?: { hotel?: HotelStay | null } | null;
    };
}

export interface OptimizationResult extends HotelStayFields {
    is_upgraded?: boolean;
    metadata: {
        engine: string;
        version: string;
        nodes_evaluated: number;
        transit_upgraded?: boolean;
        [key: string]: unknown;
    };
    travel_constraints?: HotelStayFields['travel_constraints'] & {
        origin_city?: string;
        destination_city?: string;
        end_date?: string;
        budget?: number;
        currency?: string;
        [key: string]: unknown;
    };
    days: DayOutput[];
    total_trip_cost: number;
}

export interface MealRequirement {
    meal_type: string;
    start_time: string;
    end_time: string;
}

export interface ManualConstraints {
    origin_city?: string;
    destination_city?: string;
    start_date?: string;
    end_date?: string;
    budget: number;
    currency?: string;
    meals: MealRequirement[];
    nodes?: Array<{ poi_id: string; mandatory?: boolean; min_duration_minutes?: number }>;
}

export interface RouteItineraryData extends HotelStayFields {
  metadata?: {
    engine?: string;
    version?: string;
    nodes_evaluated?: number;
    transit_upgraded?: boolean;
  };
  days?: Array<{
    day: number;
    date?: string;
    theme?: string;
    anchor?: string;
    flight_info?: {
      origin_iata?: string;
      destination_iata?: string;
      departure_time?: string;
      arrival_time?: string;
    };
    itinerary?: {
      day_index?: number;
      path?: Array<{
        poi?: {
          id?: string;
          name?: string;
          city?: string;
          category?: string;
          cost_eur?: number;
          duration_mins?: number;
          location?: { latitude?: number; longitude?: number };
          photo_url?: string;
        };
        arrival_time?: string;
        scheduled_start?: string;
        departure_time?: string;
        transit_from_previous?: TransitLeg | null;
      }>;
      total_cost_eur?: number;
      transit_recommendation?: TransitRecommendation | null;
    };
  }>;
  pois?: Array<{
    name?: string;
    lat?: number;
    lng?: number;
    location?: { latitude?: number; longitude?: number };
  }>;
  photos?: Array<string | TripPhotoItem>;
  tickets?: Array<{ title: string; subtitle: string }>;
  total_trip_cost?: number;
}

export interface TripPhotoItem {
  id: string;
  url: string;
  filename?: string;
  width?: number;
  height?: number;
  aspect_ratio?: number;
  size_bytes?: number;
  mime_type?: string;
  media_type?: 'image' | 'video' | string;
  created_at?: string;
}

export interface PoiPhotoItem {
  url: string;
  thumbnail_url: string;
  caption?: string | null;
  author?: string | null;
  license_name?: string | null;
  license_url?: string | null;
}

export interface PoiTransitInfo {
  type?: string;
  lines?: string[];
  line_colors?: Record<string, { color: string; text_color?: string | null }>;
  operator?: string | null;
  network?: string | null;
  station_type?: string | null;
  wheelchair?: string | null;
  zone?: string | null;
  schedule?: string | null;
  frequency?: string | null;
}

export interface PoiDetail {
  id: string;
  name: string;
  category: string;
  city: string;
  lat: number;
  lng: number;
  duration_mins: number;
  cost_eur: number;
  cost_is_estimated: boolean;
  cost_source?: string | null;
  source?: string | null;
  match_type?: string | null;
  scoring: {
    rating?: number | null;
    reviews?: number | null;
  };
  description?: string | null;
  description_lang?: string | null;
  description_source?: string | null;
  wikipedia_title?: string | null;
  wikidata_id?: string | null;
  website?: string | null;
  phone?: string | null;
  address?: string | null;
  email?: string | null;
  wheelchair_accessible?: boolean | null;
  reservation_required?: boolean | null;
  cuisine?: string | null;
  amenities?: string[];
  neighborhood?: string | null;
  doc_quality?: string;
  hours_known?: boolean;
  osm_opening_hours?: string | null;
  hours?: string[] | null;
  hours_summary?: string | null;
  daily_windows?: Array<Array<{ start: number; end: number }>>;
  photos: PoiPhotoItem[];
  transit_info?: PoiTransitInfo | null;
}
