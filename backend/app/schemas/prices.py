"""Price sync status and refresh schemas (ADR-0022 rules 15 and 17).

Instants are naive UTC ``datetime`` like every other schema (rule 22). Nothing here carries
raw upstream error text: a host problem is one of the ``PriceErrorCategoryStr`` values.
"""

from __future__ import annotations

from datetime import date as date_t
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, SecretStr

from app.models.instrument import PricingModeStr
from app.models.market_pricing import (
    PriceErrorCategoryStr,
    PriceSyncOutcomeStr,
    PriceSyncTriggerStr,
)
from app.models.price_provider import PriceProviderStr


class PriceSyncRunRead(BaseModel):
    trigger: PriceSyncTriggerStr
    started_at: datetime
    finished_at: datetime | None  # null while the run goes on, or when it was killed
    outcome: PriceSyncOutcomeStr | None
    keys_due: int
    keys_fetched: int
    rows_written: int
    error_categories: list[PriceErrorCategoryStr]


class UnmatchedSplitRead(BaseModel):
    """A split the feed reports and the user has no bonus transaction for."""

    date: date_t  # the ex-date
    ratio: float  # numerator / denominator: 2.0 for a 2-for-1 split


class PriceInstrumentStatus(BaseModel):
    instrument_id: int
    symbol: str
    pricing_mode: PricingModeStr
    price_key: str | None  # null when no feed exists for the instrument's class
    as_of: date_t | None  # the newest stored close; null when nothing is stored
    error_category: PriceErrorCategoryStr | None
    dead: bool  # the source no longer serves it
    scheme_code: str | None  # a mutual fund's AMFI scheme code
    unmatched_split: UnmatchedSplitRead | None


class PriceStatus(BaseModel):
    """Response of ``GET /prices/status``."""

    mode: Literal["auto", "manual", "off"]
    running: bool
    next_slot_at: datetime | None  # auto mode only
    refresh_available_at: datetime | None  # end of the manual-refresh cooldown, if any
    last_run: PriceSyncRunRead | None
    instruments: list[PriceInstrumentStatus]


class PriceRefreshAccepted(BaseModel):
    """Response of ``POST /prices/refresh`` (202)."""

    accepted: Literal[True] = True


class PriceProviderConfigRead(BaseModel):
    """One equity price provider entry returned by ``GET/PUT /prices/providers``."""

    provider: PriceProviderStr
    priority: int
    enabled: bool
    has_api_key: bool
    api_key_hint: str | None
    has_system_key: bool
    needs_reentry: bool


class PriceProvidersRead(BaseModel):
    """Response of ``GET/PUT /prices/providers``."""

    can_manage: bool
    providers: list[PriceProviderConfigRead]


class PriceProviderUpdateItem(BaseModel):
    """Single provider update item inside ``PUT /prices/providers``."""

    model_config = ConfigDict(extra="forbid")

    provider: PriceProviderStr
    enabled: bool = True
    api_key: SecretStr | None = None
    clear_api_key: bool = False


class PriceProvidersUpdate(BaseModel):
    """Request body for ``PUT /prices/providers``."""

    model_config = ConfigDict(extra="forbid")

    providers: list[PriceProviderUpdateItem]
