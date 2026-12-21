"""Price sync routes (ADR-0022 rules 15 and 17).

* ``GET /api/v1/prices/status`` — the scheduler's state, the last run, and the caller's own
  instruments with their feed state. Reads only: it never fetches or writes prices.
* ``POST /api/v1/prices/refresh`` — ask the scheduler for a run. 202 and a run in the
  background; 429 with ``Retry-After`` during the 10-minute cooldown; 409 when the schedule
  is ``off``. Any signed-in user may ask: the run fills the shared price store, and the
  cooldown is for the whole process.
"""

from __future__ import annotations

import math
from typing import cast

from fastapi import APIRouter, HTTPException, status

from app.api.deps import CurrentUser, CurrentUserId, PriceSchedulerDep, SessionDep
from app.models.market_pricing import PriceErrorCategoryStr
from app.schemas.prices import (
    PriceInstrumentStatus,
    PriceProvidersRead,
    PriceProvidersUpdate,
    PriceRefreshAccepted,
    PriceStatus,
    PriceSyncRunRead,
    UnmatchedSplitRead,
)
from app.services.market_pricing.provider_config import (
    ProviderConfigForbiddenError,
    ProviderConfigValidationError,
    get_user_provider_configs,
    update_user_provider_configs,
)
from app.services.market_pricing.status import InstrumentStatus, instrument_statuses, last_run

router = APIRouter(prefix="/prices", tags=["prices"])


def _instrument_read(row: InstrumentStatus) -> PriceInstrumentStatus:
    split = row.unmatched_split
    return PriceInstrumentStatus(
        instrument_id=row.instrument_id,
        symbol=row.symbol,
        pricing_mode=row.pricing_mode,
        price_key=row.price_key,
        as_of=row.as_of,
        error_category=row.error_category,
        dead=row.dead,
        scheme_code=row.scheme_code,
        unmatched_split=(
            UnmatchedSplitRead(date=split.split_date, ratio=split.ratio) if split else None
        ),
    )


@router.get("/status", response_model=PriceStatus)
def get_price_status(
    session: SessionDep, user_id: CurrentUserId, scheduler: PriceSchedulerDep
) -> PriceStatus:
    run = last_run(session)
    state = scheduler.state() if scheduler is not None else None
    return PriceStatus(
        mode=scheduler.mode if scheduler is not None else "off",
        running=state.running if state else False,
        next_slot_at=state.next_slot_at if state else None,
        refresh_available_at=state.refresh_available_at if state else None,
        last_run=(
            PriceSyncRunRead(
                trigger=run.trigger,
                started_at=run.started_at,
                finished_at=run.finished_at,
                outcome=run.outcome,
                keys_due=run.keys_due,
                keys_fetched=run.keys_fetched,
                rows_written=run.rows_written,
                error_categories=cast(
                    "list[PriceErrorCategoryStr]", [c for c in run.error_categories.split(",") if c]
                ),
            )
            if run is not None
            else None
        ),
        instruments=[_instrument_read(r) for r in instrument_statuses(session, user_id)],
    )


@router.post("/refresh", response_model=PriceRefreshAccepted, status_code=status.HTTP_202_ACCEPTED)
def refresh_prices(user_id: CurrentUserId, scheduler: PriceSchedulerDep) -> PriceRefreshAccepted:
    if scheduler is None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="price refresh is off")
    wait = scheduler.try_manual()
    if wait is not None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="a price refresh was requested recently",
            headers={"Retry-After": str(max(1, math.ceil(wait)))},
        )
    scheduler.request("manual", requester_user_id=user_id)
    return PriceRefreshAccepted()


@router.get("/providers", response_model=PriceProvidersRead)
def get_price_providers(session: SessionDep, user: CurrentUser) -> PriceProvidersRead:
    return get_user_provider_configs(session, user)


@router.put("/providers", response_model=PriceProvidersRead)
def put_price_providers(
    payload: PriceProvidersUpdate,
    session: SessionDep,
    user: CurrentUser,
) -> PriceProvidersRead:
    try:
        return update_user_provider_configs(session, user, payload)
    except ProviderConfigForbiddenError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from None
    except ProviderConfigValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)
        ) from None
