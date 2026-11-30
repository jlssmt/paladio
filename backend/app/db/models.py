import enum

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    ARRAY,
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import relationship

from app.db.session import Base


class CityModel(Base):
    __tablename__ = "cities"

    id = Column(String, primary_key=True, index=True)
    name = Column(String, nullable=False, index=True)
    aliases = Column(ARRAY(String), default=list, nullable=False)
    country_code = Column(String(2), nullable=False, index=True)
    center_lat = Column(Float, nullable=False)
    center_lon = Column(Float, nullable=False)
    bbox = Column(ARRAY(Float), nullable=False)  # [south, west, north, east]
    radius_km = Column(Float, default=15.0, nullable=False)
    timezone = Column(String, default="UTC", nullable=False)
    currency = Column(String(3), default="EUR", nullable=False)
    profile = Column(JSONB, default=dict, nullable=False)
    ingested_at = Column(DateTime(timezone=True), nullable=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), onupdate=func.now(), server_default=func.now()
    )

    attractions = relationship(
        "AttractionModel",
        back_populates="city_rel",
        foreign_keys="[AttractionModel.city_id]",
    )


class AttractionModel(Base):
    __tablename__ = "attractions"

    # Core relational fields for fast querying
    id = Column(String, primary_key=True, index=True)
    city = Column(String, index=True, nullable=False)
    city_id = Column(
        String, ForeignKey("cities.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name = Column(String, nullable=False)
    category = Column(String, nullable=False)

    city_rel = relationship(
        "CityModel", back_populates="attractions", foreign_keys=[city_id]
    )

    # 768D semantic embedding for pgvector cosine retrieval
    embedding = Column(Vector(768), nullable=True)

    # Core operational & financial fields (normalized 7-day vectors & scalars)
    open_time_mins_by_day = Column(
        ARRAY(Integer), default=lambda: [480] * 7, nullable=False
    )
    close_time_mins_by_day = Column(
        ARRAY(Integer), default=lambda: [1320] * 7, nullable=False
    )
    duration_mins = Column(Integer, default=60, nullable=False)
    cost_eur = Column(Float, default=0.0, nullable=False)
    cost_is_estimated = Column(Boolean, default=True, nullable=False)
    cost_source = Column(String, nullable=True)
    osm_opening_hours = Column(String, nullable=True)

    # Itinerary v2 tiering and taxonomy fields
    tier = Column(Integer, default=3, server_default="3", nullable=False)
    tier_confidence = Column(
        String, default="low", server_default="low", nullable=False
    )
    tier_source = Column(
        String, default="heuristic", server_default="heuristic", nullable=False
    )
    iconicity_score = Column(Float, default=0.0, server_default="0.0", nullable=False)
    taxonomy_category = Column(
        String, default="art_culture", server_default="art_culture", nullable=False
    )
    category_id = Column(Integer, default=0, server_default="0", nullable=False)
    visit_mode = Column(String, default="full", server_default="full", nullable=False)

    # Relational JSONB fields
    location = Column(JSONB, nullable=False)
    scoring = Column(JSONB, nullable=False)
    metadata_field = Column(
        "metadata", JSONB, nullable=False
    )  # 'metadata' is a reserved attribute on Base

    # Multi-source enrichment & rich document attributes
    aliases = Column(ARRAY(String), default=list, nullable=False)
    neighborhood = Column(String, index=True, nullable=True)
    wikidata_id = Column(String(32), index=True, nullable=True)
    wikipedia_title = Column(String, nullable=True)
    website = Column(String, nullable=True)
    description = Column(Text, nullable=True)
    description_source = Column(String(32), nullable=True)
    doc_quality = Column(String(1), server_default="C", default="C", index=True)
    facets = Column(JSONB, default=dict, nullable=False)
    sitelinks_count = Column(Integer, default=0, nullable=False)
    pageviews_30d = Column(Integer, default=0, nullable=False)
    hours_known = Column(Boolean, default=False, nullable=False)
    daily_windows = Column(JSONB, default=list, nullable=False)
    has_split_hours = Column(Boolean, default=False, nullable=False)
    embedding_text = Column(Text, nullable=True)
    embedding_text_hash = Column(String(64), index=True, nullable=True)
    embedding_model = Column(String(64), nullable=True)
    embedding_version = Column(Integer, default=0, nullable=False)
    embedded_at = Column(DateTime(timezone=True), nullable=True)
    provenance = Column(JSONB, default=dict, nullable=False)
    hydration_status = Column(
        String(16), default="RAW", server_default="RAW", index=True
    )

    # Timestamps
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), onupdate=func.now(), server_default=func.now()
    )

    # Compound indices for common query patterns
    __table_args__ = (
        Index("idx_city_category", "city", "category"),
        Index("ix_attractions_city_tier", "city", "tier"),
        Index("ix_attractions_name", "name"),
        Index("ix_attractions_wikidata_id", "wikidata_id"),
        Index("ix_attractions_neighborhood", "neighborhood"),
        Index("ix_attractions_doc_quality", "doc_quality"),
        Index("ix_attractions_hydration_status", "hydration_status"),
        Index("ix_attractions_embedding_text_hash", "embedding_text_hash"),
    )


class PoiPriceCatalogModel(Base):
    __tablename__ = "poi_price_catalog"

    id = Column(String, primary_key=True, index=True)
    city_id = Column(
        String, ForeignKey("cities.id", ondelete="CASCADE"), nullable=True, index=True
    )
    normalized_name = Column(String, nullable=False, index=True)
    wikidata_id = Column(String(32), nullable=True, index=True)
    price_eur = Column(Float, nullable=False, default=0.0)
    is_free = Column(Boolean, nullable=False, default=False)
    source_url = Column(String, nullable=True)
    verified_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        Index("ix_poi_price_catalog_city_name", "city_id", "normalized_name"),
    )


class UserModel(Base):
    __tablename__ = "users"

    id = Column(String, primary_key=True, index=True)
    email = Column(String, unique=True, index=True, nullable=True)
    username = Column(String, unique=True, index=True, nullable=True)
    hashed_password = Column(String, nullable=True)
    role = Column(String, default="user", nullable=False)
    is_active = Column(Boolean, default=True, nullable=False)

    # Store the 768D semantic vector representing user preferences
    embedding = Column(Vector(768), nullable=True)

    # Structured preferences (e.g. pace, budget, categories)
    preferences = Column(JSONB, nullable=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), onupdate=func.now(), server_default=func.now()
    )


class TasteEventModel(Base):
    __tablename__ = "taste_events"

    id = Column(String(36), primary_key=True, index=True)
    user_id = Column(
        String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    trip_id = Column(
        String, ForeignKey("trips.id", ondelete="SET NULL"), nullable=True, index=True
    )
    entity_type = Column(String(32), nullable=False, index=True)
    entity_id = Column(String(256), nullable=False, index=True)
    event_type = Column(String(64), nullable=False, index=True)
    polarity = Column(Float, nullable=False, default=0.0)
    weight = Column(Float, nullable=False, default=1.0)
    inferred_reason = Column(String(64), nullable=True)
    context = Column(JSONB, nullable=True)
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )


class UserTasteProfileModel(Base):
    __tablename__ = "user_taste_profiles"

    user_id = Column(
        String, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    version = Column(Integer, default=1, nullable=False)
    event_count = Column(Integer, default=0, nullable=False)
    embedding = Column(Vector(768), nullable=True)
    category_posteriors = Column(JSONB, nullable=False, default=dict)
    poi_priors = Column(JSONB, nullable=False, default=dict)
    contextual_profiles = Column(JSONB, nullable=False, default=dict)
    behavioral_params = Column(JSONB, nullable=False, default=dict)
    economic_profile = Column(JSONB, nullable=False, default=dict)
    ranker_weights = Column(JSONB, nullable=True)
    last_event_at = Column(DateTime(timezone=True), nullable=True)
    updated_at = Column(
        DateTime(timezone=True),
        onupdate=func.now(),
        server_default=func.now(),
        nullable=False,
    )


class TripModel(Base):
    __tablename__ = "trips"

    id = Column(String, primary_key=True, index=True)
    user_id = Column(
        String, ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True
    )
    destination = Column(String, nullable=False)
    start_date = Column(String, nullable=False)
    end_date = Column(String, nullable=False)
    itinerary_data = Column(JSONB, nullable=False)
    status = Column(String, default="active", nullable=False)
    revision = Column(Integer, default=0, nullable=False)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), onupdate=func.now(), server_default=func.now()
    )

    participants = relationship(
        "TripParticipantModel",
        back_populates="trip",
        cascade="all, delete-orphan",
        lazy="selectin",
    )
    expenses = relationship(
        "TripExpenseModel",
        back_populates="trip",
        cascade="all, delete-orphan",
        lazy="selectin",
    )
    tickets = relationship(
        "TripTicketModel",
        back_populates="trip",
        cascade="all, delete-orphan",
        lazy="select",
    )
    collections = relationship(
        "TripCollectionModel",
        back_populates="trip",
        cascade="all, delete-orphan",
        lazy="selectin",
    )
    revisions = relationship(
        "TripRevisionModel",
        back_populates="trip",
        cascade="all, delete-orphan",
        lazy="select",
    )


class TripRevisionModel(Base):
    __tablename__ = "trip_revisions"

    id = Column(String(36), primary_key=True, index=True)
    trip_id = Column(
        String, ForeignKey("trips.id", ondelete="CASCADE"), nullable=False, index=True
    )
    revision = Column(Integer, nullable=False)
    actor = Column(String(32), nullable=False)  # 'user', 'agent', 'system'
    actor_detail = Column(JSONB, nullable=True)
    before = Column(JSONB, nullable=False)
    after = Column(JSONB, nullable=False)
    summary = Column(Text, nullable=False)
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    trip = relationship("TripModel", back_populates="revisions")


class TripGenerationJobModel(Base):
    __tablename__ = "trip_generation_jobs"

    id = Column(String(64), primary_key=True, index=True)
    user_id = Column(
        String, ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True
    )
    thread_id = Column(String(128), nullable=False, unique=True, index=True)
    destination = Column(String, nullable=False)
    title = Column(String, nullable=True)
    status = Column(
        String(32), nullable=False, default="running", index=True
    )  # running, awaiting_input, completed, aborted, failed, cancelled
    stage = Column(String(64), nullable=False, default="STARTING_INFERENCE")
    stage_message = Column(Text, nullable=True)
    prompt = Column(Text, nullable=False)
    request_payload = Column(JSONB, nullable=False, default=dict)
    interrupt_type = Column(String(64), nullable=True)
    interrupt_payload = Column(JSONB, nullable=True)
    guardrail_errors = Column(JSONB, nullable=True)
    error_message = Column(Text, nullable=True)
    trip_id = Column(
        String, ForeignKey("trips.id", ondelete="SET NULL"), nullable=True, index=True
    )
    acknowledged = Column(Boolean, nullable=False, default=False)
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at = Column(
        DateTime(timezone=True),
        onupdate=func.now(),
        server_default=func.now(),
        nullable=False,
    )
    completed_at = Column(DateTime(timezone=True), nullable=True)


class AgentActionModel(Base):
    __tablename__ = "agent_actions"

    id = Column(String(36), primary_key=True, index=True)
    user_id = Column(
        String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    trip_id = Column(
        String, ForeignKey("trips.id", ondelete="CASCADE"), nullable=True, index=True
    )
    tool = Column(String(64), nullable=False, index=True)
    args_hash = Column(String(64), nullable=True)
    outcome = Column(
        String(32), nullable=False
    )  # 'success', 'error', 'requires_confirmation'
    revision = Column(Integer, nullable=True)
    detail = Column(JSONB, nullable=True)
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class TripParticipantModel(Base):
    __tablename__ = "trip_participants"

    id = Column(String, primary_key=True, index=True)
    trip_id = Column(
        String, ForeignKey("trips.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id = Column(
        String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name = Column(String, nullable=False)
    email = Column(String, nullable=True)
    role = Column(String, default="traveler", nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    trip = relationship("TripModel", back_populates="participants")
    user = relationship("UserModel")


class TripExpenseModel(Base):
    __tablename__ = "trip_expenses"

    id = Column(String, primary_key=True, index=True)
    trip_id = Column(
        String, ForeignKey("trips.id", ondelete="CASCADE"), nullable=False, index=True
    )
    payer_id = Column(
        String,
        ForeignKey("trip_participants.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    description = Column(String, nullable=False)
    amount = Column(Float, nullable=False)
    currency = Column(String, default="EUR", nullable=False)
    category = Column(String, default="other", nullable=False)
    split_type = Column(String, default="equal", nullable=False)
    splits = Column(JSONB, default=list, nullable=False)
    expense_date = Column(String, nullable=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), onupdate=func.now(), server_default=func.now()
    )

    trip = relationship("TripModel", back_populates="expenses")
    payer = relationship("TripParticipantModel")


class TripCollectionModel(Base):
    __tablename__ = "trip_collections"

    id = Column(String, primary_key=True, index=True)
    trip_id = Column(
        String, ForeignKey("trips.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    color = Column(String, nullable=True, default="#0F4C5C")
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at = Column(
        DateTime(timezone=True),
        onupdate=func.now(),
        server_default=func.now(),
        nullable=False,
    )

    trip = relationship("TripModel", back_populates="collections")
    items = relationship(
        "TripCollectionItemModel",
        back_populates="collection",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="TripCollectionItemModel.order_index",
    )


class TripCollectionItemModel(Base):
    __tablename__ = "trip_collection_items"

    id = Column(String, primary_key=True, index=True)
    collection_id = Column(
        String,
        ForeignKey("trip_collections.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    poi_id = Column(String, nullable=False, index=True)
    notes = Column(Text, nullable=True)
    visit_status = Column(
        String, default="want_to_go", server_default="want_to_go", nullable=False
    )
    order_index = Column(Integer, default=0, nullable=False)
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    collection = relationship("TripCollectionModel", back_populates="items")

    __table_args__ = (
        UniqueConstraint("collection_id", "poi_id", name="uq_trip_collection_poi"),
    )


class TransitCacheStatus(str, enum.Enum):
    PENDING = "PENDING"
    QUEUED = "QUEUED"
    BUILDING = "BUILDING"
    READY = "READY"
    FAILED = "FAILED"
    UNAVAILABLE = "UNAVAILABLE"
    PARTIAL = "PARTIAL"
    STALE = "STALE"


class TransitCacheModel(Base):
    __tablename__ = "transit_cache"

    city = Column(String, primary_key=True, index=True)
    city_key = Column(String(128), index=True, nullable=True)
    status = Column(String, default=TransitCacheStatus.BUILDING.value, nullable=False)
    osm_status = Column(String, default="PENDING", nullable=False)
    gtfs_status = Column(String, default="PENDING", nullable=False)
    valid_until = Column(DateTime(timezone=True), nullable=True)
    gtfs_feed_name = Column(String, nullable=True)

    # Derived transit data extensions (PLAN.md Section 7)
    derived_status = Column(String(32), default="PENDING", nullable=False)
    derived_at = Column(DateTime(timezone=True), nullable=True)
    active_build_id = Column(String(36), nullable=True)
    capabilities = Column(JSONB, nullable=True)
    feed_valid_from = Column(DateTime(timezone=True), nullable=True)
    feed_valid_to = Column(DateTime(timezone=True), nullable=True)
    quality = Column(JSONB, nullable=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), onupdate=func.now(), server_default=func.now()
    )


class TransitCoverageModel(Base):
    """Global city transit coverage ledger tracking honest end-states and capabilities across T0-T5."""

    __tablename__ = "transit_coverage"

    city_key = Column(String(128), primary_key=True, index=True)
    city_name = Column(String(256), nullable=False)
    country_code = Column(String(2), nullable=False, index=True)
    tier = Column(String(16), nullable=False, index=True)  # T0, T1, T2, T3, T4, T5
    reason_code = Column(
        String(64), nullable=True
    )  # NO_FEED, LICENCE_BLOCKED, AUTH_REQUIRED, EXPIRED, TOO_SPARSE, etc.
    feed_ids = Column(ARRAY(String), default=list, nullable=False)
    stage_reached = Column(
        String(32), default="RESOLVED", nullable=False
    )  # RESOLVED, FETCHED, VALIDATED, NORMALIZED, PRUNED, DERIVED, ROUTABLE
    quality = Column(JSONB, default=dict, nullable=False)
    polygon = Column(JSONB, nullable=True)  # GeoJSON polygon or bounding hull
    population = Column(Integer, default=0, nullable=False)
    last_checked_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class TransitAgencyModel(Base):
    __tablename__ = "transit_agencies"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    agency_id = Column(String(128), primary_key=True)
    name = Column(String(256), nullable=False)
    url = Column(String(512), nullable=True)
    timezone = Column(String(64), nullable=True)
    phone = Column(String(64), nullable=True)
    fare_url = Column(String(512), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class TransitLineModel(Base):
    __tablename__ = "transit_lines"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    line_id = Column(String(128), primary_key=True)
    agency_id = Column(String(128), nullable=True)
    short_name = Column(String(64), nullable=True)
    long_name = Column(String(256), nullable=True)
    mode = Column(String(32), nullable=False, index=True)
    color = Column(String(16), nullable=False)
    text_color = Column(String(16), nullable=False)
    color_source = Column(String(16), default="gtfs", nullable=False)
    sort_order = Column(Integer, default=0, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class TransitStationModel(Base):
    __tablename__ = "transit_stations"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    station_id = Column(String(128), primary_key=True)
    name = Column(String(256), nullable=False, index=True)
    original_name = Column(String(256), nullable=True)
    lat = Column(Float, nullable=False)
    lon = Column(Float, nullable=False)
    wheelchair_boarding = Column(Integer, nullable=True)
    stop_count = Column(Integer, default=1, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (
        Index("idx_transit_stations_spatial_model", "build_id", "city", "lat", "lon"),
    )


class TransitPatternModel(Base):
    __tablename__ = "transit_patterns"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    pattern_id = Column(String(64), primary_key=True)
    line_id = Column(String(128), nullable=False, index=True)
    direction_id = Column(Integer, default=0, nullable=False)
    headsign = Column(String(256), nullable=True)
    is_primary = Column(Boolean, default=False, nullable=False)
    stop_count = Column(Integer, default=0, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class TransitPatternStopModel(Base):
    __tablename__ = "transit_pattern_stops"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    pattern_id = Column(String(64), primary_key=True)
    stop_sequence = Column(Integer, primary_key=True)
    station_id = Column(String(128), nullable=False, index=True)
    time_offset_seconds = Column(Integer, default=0, nullable=False)
    is_interpolated = Column(Boolean, default=False, nullable=False)


class TransitPatternTripModel(Base):
    __tablename__ = "transit_pattern_trips"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    pattern_id = Column(String(64), primary_key=True)
    service_id = Column(String(128), primary_key=True)
    departure_seconds = Column(Integer, primary_key=True)
    trip_id = Column(String(128), nullable=True)


class TransitStationLineModel(Base):
    __tablename__ = "transit_station_lines"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    station_id = Column(String(128), primary_key=True, index=True)
    line_id = Column(String(128), primary_key=True)
    direction_id = Column(Integer, primary_key=True, default=0)
    headsign = Column(String(256), nullable=True)


class TransitServiceSummaryModel(Base):
    __tablename__ = "transit_service_summary"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    station_id = Column(String(128), primary_key=True, index=True)
    line_id = Column(String(128), primary_key=True)
    direction_id = Column(Integer, primary_key=True, default=0)
    day_type = Column(
        String(16), primary_key=True
    )  # weekday, saturday, sunday, holiday
    first_departure_seconds = Column(Integer, nullable=True)
    last_departure_seconds = Column(Integer, nullable=True)
    headways_by_band = Column(JSONB, nullable=True)


class TransitServiceDayModel(Base):
    __tablename__ = "transit_service_days"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    service_id = Column(String(128), primary_key=True)
    start_date = Column(Integer, nullable=False)
    end_date = Column(Integer, nullable=False)
    monday = Column(Integer, default=0, nullable=False)
    tuesday = Column(Integer, default=0, nullable=False)
    wednesday = Column(Integer, default=0, nullable=False)
    thursday = Column(Integer, default=0, nullable=False)
    friday = Column(Integer, default=0, nullable=False)
    saturday = Column(Integer, default=0, nullable=False)
    sunday = Column(Integer, default=0, nullable=False)
    exception_dates = Column(JSONB, nullable=True)


class TransitShapeModel(Base):
    __tablename__ = "transit_shapes"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    shape_id = Column(String(128), primary_key=True)
    line_id = Column(String(128), nullable=True, index=True)
    coordinates = Column(JSONB, nullable=False)  # [[lat, lon], ...]


class TransitTransferModel(Base):
    __tablename__ = "transit_transfers"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    from_station_id = Column(String(128), primary_key=True)
    to_station_id = Column(String(128), primary_key=True)
    transfer_type = Column(Integer, default=0, nullable=False)
    min_transfer_time = Column(Integer, nullable=True)


class TransitFareModel(Base):
    __tablename__ = "transit_fares"

    build_id = Column(String(36), primary_key=True)
    city = Column(String(128), primary_key=True, index=True)
    fare_id = Column(String(128), primary_key=True)
    price = Column(Float, nullable=False)
    currency = Column(String(8), nullable=False)
    payment_method = Column(Integer, default=0, nullable=False)
    transfers = Column(Integer, nullable=True)
    transfer_duration = Column(Integer, nullable=True)
    agency_id = Column(String(128), nullable=True)
    fare_name = Column(String(256), nullable=True)


class TransitFareRuleModel(Base):
    __tablename__ = "transit_fare_rules"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    build_id = Column(String(36), nullable=False)
    city = Column(String(128), nullable=False, index=True)
    fare_id = Column(String(128), nullable=False, index=True)
    route_id = Column(String(128), nullable=True, index=True)
    origin_id = Column(String(128), nullable=True)
    destination_id = Column(String(128), nullable=True)
    contains_id = Column(String(128), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


class TransitFareQuoteModel(Base):
    __tablename__ = "transit_fare_quotes"

    id = Column(BigInteger, primary_key=True, autoincrement=True)
    city = Column(String(128), nullable=False, index=True)
    operator = Column(String(128), nullable=True)
    product_type = Column(String(64), nullable=False)  # single | day_pass | supplement
    rider = Column(String(32), nullable=False, default="adult")
    medium = Column(String(32), nullable=False, default="ticket")
    from_station_id = Column(String(128), nullable=True)
    to_station_id = Column(String(128), nullable=True)
    zone_from = Column(String(64), nullable=True)
    zone_to = Column(String(64), nullable=True)
    amount_minor = Column(Integer, nullable=False)
    currency = Column(String(8), nullable=False)
    tier = Column(
        Integer, nullable=False
    )  # 0: GTFS, 1: ODPT/API, 2: Official Web, 3: Grounded LLM, 4: Unknown
    source_url = Column(Text, nullable=True)
    fetched_at = Column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    valid_from = Column(DateTime(timezone=True), nullable=True)
    valid_to = Column(DateTime(timezone=True), nullable=True)
    evidence_hash = Column(String(64), nullable=False, index=True)
    evidence_quote = Column(Text, nullable=True)
    confidence = Column(Float, nullable=False, default=1.0)
    status = Column(
        String(32), nullable=False, default="active"
    )  # active | stale | superseded
    amount_eur_at_fetch = Column(Float, nullable=True)


class TransitFeedModel(Base):
    __tablename__ = "transit_feeds"

    id = Column(String(128), primary_key=True)
    city = Column(String(128), nullable=False, index=True)
    operator = Column(String(128), nullable=True)
    feed_name = Column(String(256), nullable=False)
    feed_url = Column(Text, nullable=False)
    auth_type = Column(String(32), nullable=False, default="none")
    bbox = Column(JSONB, nullable=True)
    is_active = Column(Boolean, nullable=False, default=True)
    last_fetched_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class TransitProviderHealthModel(Base):
    __tablename__ = "transit_provider_health"

    provider_id = Column(String(128), primary_key=True)
    provider_name = Column(String(128), nullable=False)
    success_count = Column(Integer, nullable=False, default=0)
    failure_count = Column(Integer, nullable=False, default=0)
    consecutive_failures = Column(Integer, nullable=False, default=0)
    circuit_open = Column(Boolean, nullable=False, default=False)
    circuit_opened_at = Column(DateTime(timezone=True), nullable=True)
    last_error = Column(Text, nullable=True)
    last_latency_ms = Column(Float, nullable=True)
    last_checked_at = Column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    created_at = Column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )


class PoiTravelCacheModel(Base):
    __tablename__ = "poi_travel_cache"

    origin_id = Column(
        String, ForeignKey("attractions.id", ondelete="CASCADE"), primary_key=True
    )
    destination_id = Column(
        String, ForeignKey("attractions.id", ondelete="CASCADE"), primary_key=True
    )
    mode = Column(String, primary_key=True, default="transit", server_default="transit")
    duration_mins = Column(Float, nullable=False)
    cost_eur = Column(Float, nullable=False, default=0.0, server_default="0.0")
    distance_km = Column(Float, nullable=False, default=0.0, server_default="0.0")
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        Index("idx_poi_travel_cache_pair", "origin_id", "destination_id"),
    )


class TripTicketModel(Base):
    __tablename__ = "trip_tickets"

    id = Column(String, primary_key=True, index=True)
    trip_id = Column(
        String, ForeignKey("trips.id", ondelete="CASCADE"), nullable=False, index=True
    )
    ticket_type = Column(String, nullable=False)
    title = Column(String(200), nullable=False)
    provider = Column(String(200), nullable=True)
    reference_code = Column(String(64), nullable=True)
    holder_name = Column(String(200), nullable=True)
    start_time = Column(DateTime(timezone=True), nullable=True)
    end_time = Column(DateTime(timezone=True), nullable=True)
    start_tz = Column(String(64), nullable=True)
    end_tz = Column(String(64), nullable=True)
    seat_or_room = Column(String(64), nullable=True)
    location_or_venue = Column(String(300), nullable=True)
    price = Column(Numeric(12, 2), nullable=True)
    currency = Column(String(3), nullable=True, default="EUR")
    expense_id = Column(
        String,
        ForeignKey(
            "trip_expenses.id", name="fk_trip_tickets_expense_id", ondelete="SET NULL"
        ),
        index=True,
    )
    status = Column(String, nullable=False, default="planned")
    access_code = Column(Text, nullable=True)
    barcode_value = Column(Text, nullable=True)
    barcode_format = Column(String, nullable=True)
    ticket_metadata = Column("metadata", JSONB, default=dict, nullable=False)
    notes = Column(Text, nullable=True)
    source = Column(String, nullable=False, default="manual")
    source_ref = Column(String, nullable=True)
    user_modified = Column(Boolean, nullable=False, default=False)
    visibility = Column(String, nullable=False, default="trip")
    holder_user_id = Column(
        String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    created_by = Column(
        String, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    pinned = Column(Boolean, nullable=False, default=False)

    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at = Column(
        DateTime(timezone=True),
        onupdate=func.now(),
        server_default=func.now(),
        nullable=False,
    )

    __table_args__ = (
        Index("idx_trip_tickets_trip_start", "trip_id", "start_time"),
        Index(
            "idx_trip_tickets_itinerary_unique",
            "trip_id",
            "source",
            "source_ref",
            unique=True,
            postgresql_where=Column("source") == "itinerary",
        ),
        CheckConstraint(
            "ticket_type IN ('flight', 'hotel', 'attraction', 'transit', 'other')",
            name="check_trip_ticket_type",
        ),
        CheckConstraint(
            "status IN ('planned', 'confirmed', 'used', 'cancelled')",
            name="check_trip_ticket_status",
        ),
        CheckConstraint(
            "end_time IS NULL OR end_time >= start_time",
            name="check_trip_ticket_time_range",
        ),
    )

    trip = relationship("TripModel", back_populates="tickets")
    attachments = relationship(
        "TripTicketAttachmentModel",
        back_populates="ticket",
        cascade="all, delete-orphan",
        lazy="selectin",
    )
    holder_user = relationship("UserModel", foreign_keys=[holder_user_id])
    creator = relationship("UserModel", foreign_keys=[created_by])


class TripTicketAttachmentModel(Base):
    __tablename__ = "trip_ticket_attachments"

    id = Column(String, primary_key=True, index=True)
    ticket_id = Column(
        String,
        ForeignKey("trip_tickets.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    filename = Column(String, nullable=False)
    mime_type = Column(String, nullable=False)
    size_bytes = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=False)
    storage_path = Column(String, nullable=False)
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    ticket = relationship("TripTicketModel", back_populates="attachments")


# ==============================================================================
# Paladio Deal Engine Storage Layer Models (Phase 1)
# ==============================================================================


class MarketPriceTickModel(Base):
    """
    Raw ingested price observation for flights or lodging.
    Backed by a TimescaleDB hypertable partitioned on observed_at.
    """

    __tablename__ = "market_price_ticks"

    id = Column(String, primary_key=True)
    observed_at = Column(DateTime(timezone=True), primary_key=True, nullable=False)
    asset_type = Column(String, nullable=False)  # 'flight' | 'lodging'
    origin_iata = Column(String(3), nullable=True)
    destination_code = Column(String, nullable=False, index=True)
    dest_airport_iata = Column(String(3), nullable=True)
    depart_date = Column(Date, nullable=False)
    return_date = Column(Date, nullable=True)
    nights = Column(Integer, nullable=True)
    trip_type = Column(String(16), nullable=False, default="one_way")
    lead_time_days = Column(Integer, nullable=False)
    market = Column(String(16), nullable=False, default="es")
    currency = Column(String(3), nullable=False, default="EUR")
    base_price_cents = Column(BigInteger, nullable=False)
    landed_price_cents = Column(BigInteger, nullable=True)
    original_price_cents = Column(BigInteger, nullable=True)
    original_currency = Column(String(3), nullable=True)
    fx_rate = Column(Float, nullable=True)
    fx_rate_date = Column(Date, nullable=True)
    stat = Column(String, nullable=False, default="single")
    sample_n = Column(Integer, nullable=True)
    quality_tier = Column(String, nullable=True)
    source = Column(String, nullable=False)
    source_class = Column(String, nullable=False, default="cache")
    is_aggregated = Column(Boolean, nullable=False, default=False)
    source_observed_at = Column(DateTime(timezone=True), nullable=True)
    last_seen_at = Column(DateTime(timezone=True), nullable=True)
    content_hash = Column(LargeBinary, nullable=False)
    ingest_run_id = Column(String, nullable=True)
    is_exploration = Column(Boolean, nullable=False, default=False)
    metadata_json = Column(JSONB, nullable=True)

    __table_args__ = (
        Index(
            "ix_ticks_route_date_desc",
            "asset_type",
            "origin_iata",
            "destination_code",
            "depart_date",
            observed_at.desc(),
        ),
        Index(
            "uq_ticks_content_hash_obs",
            "content_hash",
            "observed_at",
            unique=True,
        ),
    )


class PriceDailyModel(Base):
    """
    Rollup of daily minimum base prices per itinerary.
    Unit of observation for route statistical baselines.
    """

    __tablename__ = "price_daily"

    bucket = Column(Date, primary_key=True)
    asset_type = Column(String, primary_key=True)
    origin_iata = Column(String(3), primary_key=True, default="")
    destination_code = Column(String, primary_key=True)
    depart_date = Column(Date, primary_key=True)
    nights = Column(Integer, primary_key=True)
    source_class = Column(String, primary_key=True)
    source = Column(String, primary_key=True)
    currency = Column(String(3), primary_key=True, default="EUR")
    min_base = Column(BigInteger, nullable=False)
    n_ticks = Column(Integer, nullable=False)


class RouteBaselineModel(Base):
    """
    Statistical distribution baselines (quantiles) computed by nightly SQL rollup.
    """

    __tablename__ = "route_baselines"

    asset_type = Column(String, primary_key=True)
    origin_iata = Column(String(3), primary_key=True, default="")
    destination_code = Column(String, primary_key=True)
    depart_month = Column(Integer, primary_key=True, default=0)
    lead_bucket = Column(String, primary_key=True, default="all")
    source_class = Column(String, primary_key=True)
    currency = Column(String(3), primary_key=True, default="EUR")
    level = Column(String, primary_key=True)  # 'full', 'drop_lead', 'drop_month'
    n_rows = Column(Integer, nullable=False)
    n_obs_days = Column(Integer, nullable=False)
    n_depart_dates = Column(Integer, nullable=False)
    q02 = Column(BigInteger, nullable=False)
    q05 = Column(BigInteger, nullable=False)
    q10 = Column(BigInteger, nullable=False)
    q25 = Column(BigInteger, nullable=False)
    q50 = Column(BigInteger, nullable=False)
    q75 = Column(BigInteger, nullable=False)
    q90 = Column(BigInteger, nullable=True)
    confidence = Column(String(32), default="provisional", nullable=True)
    window_start = Column(Date, nullable=False)
    window_end = Column(Date, nullable=False)
    computed_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class RouteCorpusStatusModel(Base):
    """
    Tracks corpus health, departure date coverage, and baseline confidence
    for a monitored or pre-warmed route pair.
    """

    __tablename__ = "route_corpus_status"

    origin_iata = Column(String(3), primary_key=True)
    destination_code = Column(String, primary_key=True)
    status = Column(
        String(32), default="building", nullable=False
    )  # 'building', 'ready', 'failed'
    confidence = Column(
        String(32), default="provisional", nullable=False
    )  # 'building', 'provisional', 'established'
    ticks_ingested = Column(Integer, default=0, nullable=False)
    depart_dates_count = Column(Integer, default=0, nullable=False)
    min_price_cents = Column(BigInteger, nullable=True)
    max_price_cents = Column(BigInteger, nullable=True)
    median_price_cents = Column(BigInteger, nullable=True)
    last_backfill_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    error_message = Column(Text, nullable=True)


class FeeModel(Base):
    """Learned landed / base ratio from live verified ticks."""

    __tablename__ = "fee_models"

    asset_type = Column(String, primary_key=True)
    source = Column(String, primary_key=True)
    destination_code = Column(String, primary_key=True, default="ALL")
    provider = Column(String, nullable=False, default="all")
    ratio_p50 = Column(Numeric(5, 3), nullable=False)
    n = Column(Integer, nullable=False)
    n_pairs = Column(Integer, nullable=False, default=0)
    computed_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class DestinationAirportModel(Base):
    """Maps destination cities to airport IATA codes."""

    __tablename__ = "destination_airports"

    city_id = Column(
        String, ForeignKey("cities.id", ondelete="CASCADE"), primary_key=True
    )
    iata = Column(String(3), primary_key=True)
    is_primary = Column(Boolean, default=True, nullable=False)


class DealWatchAlertModel(Base):
    """User proactive deal watch alert parameters."""

    __tablename__ = "deal_watch_alerts"

    id = Column(String, primary_key=True, index=True)
    user_id = Column(
        String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    origin_iata = Column(String(3), nullable=False)
    destinations = Column(ARRAY(String), nullable=False)
    earliest_date = Column(Date, nullable=True)
    latest_date = Column(Date, nullable=True)
    min_nights = Column(Integer, default=1, nullable=False)
    max_nights = Column(Integer, default=30, nullable=False)
    travelers = Column(Integer, default=1, nullable=False)
    participants = Column(JSONB, nullable=True)
    bags_needed = Column(Integer, default=0, nullable=False)
    baggage_budget_cents = Column(BigInteger, nullable=True)
    max_budget_cents = Column(BigInteger, nullable=False)
    currency = Column(String(3), default="EUR", nullable=False)
    max_package_ratio = Column(Numeric(4, 2), nullable=True)
    is_active = Column(Boolean, default=True, nullable=False)
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at = Column(
        DateTime(timezone=True), onupdate=func.now(), server_default=func.now()
    )
    last_scanned_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        CheckConstraint(
            "earliest_date <= latest_date", name="ck_deal_watch_alerts_dates"
        ),
        CheckConstraint("min_nights <= max_nights", name="ck_deal_watch_alerts_nights"),
        CheckConstraint("max_budget_cents > 0", name="ck_deal_watch_alerts_budget"),
        CheckConstraint(
            "travelers >= 1 AND travelers <= 16", name="ck_deal_watch_alerts_travelers"
        ),
        Index("ix_deal_watch_alerts_gin_dest", "destinations", postgresql_using="gin"),
        Index(
            "ix_deal_watch_alerts_scan",
            "origin_iata",
            "is_active",
            "earliest_date",
            "latest_date",
        ),
    )


class DealCandidateModel(Base):
    """Candidate deal package identified by statistical detection."""

    __tablename__ = "deal_candidates"

    id = Column(String, primary_key=True, index=True)
    idempotency_key = Column(String, unique=True, nullable=False, index=True)
    asset_type = Column(String, default="package", nullable=False)
    origin_iata = Column(String(3), nullable=False)
    destination_code = Column(String, nullable=False)
    depart_date = Column(Date, nullable=False)
    return_date = Column(Date, nullable=False)
    currency = Column(String(3), default="EUR", nullable=False)
    cached_flight_base_cents = Column(BigInteger, nullable=False)
    lodging_estimate_cents = Column(BigInteger, nullable=False)
    est_total_cents = Column(BigInteger, nullable=False)
    est_savings_cents = Column(BigInteger, nullable=False)
    package_ratio = Column(Numeric(5, 3), nullable=False)
    baseline_level_used = Column(String, nullable=False)
    confidence = Column(String, default="medium", nullable=False)
    detector_version = Column(String, default="v3", nullable=False)
    status = Column(String, default="candidate", nullable=False)
    reject_reason = Column(String, nullable=True)
    live_queries_used = Column(Integer, default=0, nullable=False)
    live_cost_cents = Column(BigInteger, default=0, nullable=False)
    verification_json = Column(JSONB, nullable=True)
    is_exploration = Column(Boolean, default=False, nullable=False)
    detected_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    verified_at = Column(DateTime(timezone=True), nullable=True)


class DealEventModel(Base):
    """Event matching a deal candidate to an active user alert."""

    __tablename__ = "deal_events"

    id = Column(String, primary_key=True, index=True)
    candidate_id = Column(
        String, ForeignKey("deal_candidates.id", ondelete="CASCADE"), nullable=False
    )
    alert_id = Column(
        String, ForeignKey("deal_watch_alerts.id", ondelete="CASCADE"), nullable=False
    )
    user_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    status = Column(String, default="pending", nullable=False)
    package_json = Column(JSONB, nullable=False)
    alerted_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    user_feedback = Column(String, nullable=True)
    feedback_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        Index(
            "uq_deal_events_alert_candidate", "alert_id", "candidate_id", unique=True
        ),
        Index("ix_deal_events_status_alerted", "status", "alerted_at"),
    )


class LodgingOfferModel(Base):
    """
    Authentic individual scraped / partner hotel offer.
    Captures live property name, stars, review scores, coordinates, total price, and deep links.
    """

    __tablename__ = "lodging_offers"

    id = Column(String, primary_key=True)
    destination_code = Column(String, nullable=False, index=True)
    city = Column(String, nullable=False)
    provider = Column(String, nullable=False)  # 'booking', 'google_travel', etc.
    property_id = Column(String, nullable=False)
    name = Column(String, nullable=False)
    stars = Column(Float, nullable=True)
    review_score = Column(Float, nullable=True)
    review_count = Column(Integer, nullable=True)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    check_in = Column(Date, nullable=False)
    check_out = Column(Date, nullable=False)
    adults = Column(Integer, default=2, nullable=False)
    price_total_cents = Column(BigInteger, nullable=False)
    currency = Column(String(3), default="EUR", nullable=False)
    taxes_included = Column(Boolean, default=True, nullable=False)
    deep_link = Column(Text, nullable=True)
    observed_at = Column(DateTime(timezone=True), nullable=False)
    content_hash = Column(LargeBinary, nullable=False)
    is_live = Column(Boolean, default=True, nullable=False)
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        Index(
            "ix_lodging_offers_dest_dates",
            "destination_code",
            "check_in",
            "check_out",
            observed_at.desc(),
        ),
        Index(
            "uq_lodging_offers_hash_obs",
            "content_hash",
            "observed_at",
            unique=True,
        ),
    )


class ProviderHealthModel(Base):
    """
    Provider availability, breaker state, and error telemetry.
    """

    __tablename__ = "provider_health"

    provider = Column(String, primary_key=True)
    asset_type = Column(String, primary_key=True)  # 'flight' | 'lodging'
    status = Column(
        String, default="ok", nullable=False
    )  # 'ok', 'degraded', 'blocked', 'open_breaker'
    last_ok_at = Column(DateTime(timezone=True), nullable=True)
    failure_count = Column(Integer, default=0, nullable=False)
    consecutive_failures = Column(Integer, default=0, nullable=False)
    consecutive_failure_days = Column(Integer, default=0, nullable=False)
    last_failure_date = Column(Date, nullable=True)
    last_coverage = Column(Float, nullable=True)
    last_run_id = Column(String, nullable=True)
    last_error = Column(Text, nullable=True)
    updated_at = Column(
        DateTime(timezone=True),
        onupdate=func.now(),
        server_default=func.now(),
        nullable=False,
    )


class HotelPropertyModel(Base):
    """
    Canonical hotel/lodging property entity.
    Maintains stable identity across scans and multiple providers.
    """

    __tablename__ = "hotel_properties"

    id = Column(String, primary_key=True)
    destination_code = Column(String, nullable=False, index=True)
    name = Column(String, nullable=False)
    name_norm = Column(String, nullable=False)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    geohash7 = Column(String(12), nullable=True, index=True)
    stars = Column(Float, nullable=True)
    property_type = Column(String(32), default="hotel", nullable=False)
    osm_id = Column(String(64), nullable=True)
    address = Column(Text, nullable=True)
    photo_url = Column(Text, nullable=True)
    amenities = Column(ARRAY(String), nullable=True)
    first_seen = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_seen = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        Index("ix_hotel_properties_name_norm", "destination_code", "name_norm"),
    )


class HotelPropertySourceModel(Base):
    """
    Maps provider-specific hotel IDs and deep links to canonical hotel_properties.
    """

    __tablename__ = "hotel_property_sources"

    id = Column(String, primary_key=True)
    property_id = Column(
        String,
        ForeignKey("hotel_properties.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    provider = Column(String(32), nullable=False)
    provider_property_id = Column(String(128), nullable=False)
    deep_link = Column(Text, nullable=True)
    confidence = Column(Float, default=1.0, nullable=False)
    last_seen = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    __table_args__ = (
        Index(
            "uq_hotel_provider_source", "provider", "provider_property_id", unique=True
        ),
    )


class HotelRateObservationModel(Base):
    """
    Append-only time-series observation of hotel rates for a specific stay.
    """

    __tablename__ = "hotel_rate_observations"

    id = Column(String, primary_key=True)
    property_id = Column(
        String,
        ForeignKey("hotel_properties.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    destination_code = Column(String, nullable=False, index=True)
    provider = Column(String(32), nullable=False)
    scan_run_id = Column(String(64), nullable=False, index=True)
    check_in = Column(Date, nullable=False)
    check_out = Column(Date, nullable=False)
    nights = Column(Integer, nullable=False)
    adults = Column(Integer, default=2, nullable=False)
    price_total_cents = Column(BigInteger, nullable=False)
    price_nightly_cents = Column(BigInteger, nullable=False)
    currency = Column(String(3), default="EUR", nullable=False)
    taxes_included = Column(Boolean, default=True, nullable=False)
    free_cancellation = Column(Boolean, nullable=True)
    board = Column(String(32), nullable=True)
    room_type = Column(String(128), nullable=True)
    review_score = Column(Float, nullable=True)
    review_count = Column(Integer, nullable=True)
    available = Column(Boolean, default=True, nullable=False)
    deep_link = Column(Text, nullable=True)
    content_hash = Column(LargeBinary, nullable=False)
    confidence = Column(String(16), default="high", nullable=False)
    observed_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    __table_args__ = (
        Index(
            "ix_hotel_obs_dest_dates",
            "destination_code",
            "check_in",
            "nights",
            observed_at.desc(),
        ),
        Index("ix_hotel_obs_hash_obs", "content_hash", "observed_at"),
    )


class HotelScanRunModel(Base):
    """
    Tracks execution telemetry and coverage for a hotel stay scan.
    """

    __tablename__ = "hotel_scan_runs"

    id = Column(String(64), primary_key=True)
    destination_code = Column(String, nullable=False, index=True)
    check_in = Column(Date, nullable=False)
    check_out = Column(Date, nullable=False)
    stay_spec = Column(JSONB, nullable=True)
    started_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    finished_at = Column(DateTime(timezone=True), nullable=True)
    status = Column(String(32), default="running", nullable=False)
    provider_counts = Column(JSONB, nullable=True)
    properties_seen = Column(Integer, default=0, nullable=False)
    universe_size = Column(Integer, nullable=True)
    coverage_ratio = Column(Float, nullable=True)
    error_message = Column(Text, nullable=True)


class LodgingProviderModel(Base):
    """
    Registry and runtime configuration for lodging scrapers and quote providers.
    """

    __tablename__ = "lodging_providers"

    name = Column(String(32), primary_key=True)
    enabled = Column(Boolean, default=True, nullable=False)
    priority = Column(Integer, default=1, nullable=False)
    daily_budget = Column(Integer, default=1000, nullable=False)
    rate_limit_per_min = Column(Integer, default=30, nullable=False)
    min_parse_yield = Column(Float, default=0.5, nullable=False)
    last_yield = Column(Float, nullable=True)
    created_at = Column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class FXRateModel(Base):
    """
    Foreign exchange rate table (ECB reference rates).
    """

    __tablename__ = "fx_rates"

    base_currency = Column(String(3), primary_key=True)
    quote_currency = Column(String(3), primary_key=True)
    rate = Column(Numeric(18, 6), nullable=False)
    as_of = Column(Date, primary_key=True)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class SystemConfigModel(Base):
    """
    Sovereign system configuration key-value storage.
    Used for runtime cluster settings, auto-updater preferences, and system telemetry.
    """

    __tablename__ = "system_config"

    key = Column(String, primary_key=True, index=True)
    value = Column(JSONB, nullable=False, default=dict)
    updated_at = Column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class MarketSweepRunModel(Base):
    """
    Log of a scheduled or manual route sweep run across providers.
    """

    __tablename__ = "market_sweep_runs"

    run_id = Column(String, primary_key=True)
    started_at = Column(DateTime(timezone=True), nullable=False)
    finished_at = Column(DateTime(timezone=True), nullable=True)
    provider = Column(String, nullable=False)
    routes_total = Column(Integer, nullable=False, default=0)
    routes_ok = Column(Integer, nullable=False, default=0)
    calls_made = Column(Integer, nullable=False, default=0)
    calls_failed = Column(Integer, nullable=False, default=0)
    status = Column(String, nullable=False, default="running")


class RouteMonthCoverageModel(Base):
    """
    Daily audit record of flight price coverage per route and departure month.
    """

    __tablename__ = "route_month_coverage"

    id = Column(String, primary_key=True)
    run_date = Column(Date, nullable=False)
    origin = Column(String(3), nullable=False)
    dest = Column(String(3), nullable=False)
    month = Column(String(7), nullable=False)
    days_in_month = Column(Integer, nullable=False)
    days_with_price = Column(Integer, nullable=False)
    newest_found_at = Column(DateTime(timezone=True), nullable=True)
    oldest_found_at = Column(DateTime(timezone=True), nullable=True)
    source = Column(String, nullable=False)
    market = Column(String, nullable=False, default="es")

    __table_args__ = (
        Index(
            "ix_route_month_coverage_lookup",
            "origin",
            "dest",
            "month",
            "run_date",
        ),
    )
