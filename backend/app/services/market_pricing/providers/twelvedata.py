"""Twelve Data ``/time_series`` provider: unadjusted daily closes.

    GET {base_url}/time_series?symbol=..&interval=1day&adjust=none&outputsize=5000&order=ASC
    Authorization: apikey <key>

Payloads parse in :mod:`app.parsers.twelvedata`, which drops unclosed session bars using
``latest_closed_day`` computed from :mod:`app.services.market_pricing.sessions`.

Note: Live verification on ``NASDAQ:AAPL`` (>5,000 trading days) confirmed that
``outputsize=5000&order=ASC`` with ``start_date`` omitted returns the most recent 5,000
closed trading days (~20 years) sorted ascending with unadjusted closes (``adjust=none``);
older history is truncated rather than paginated. Incremental requests whose ``start_date``
is after the latest closed bar return HTTP 400 ``"No data is available..."``, which
:mod:`app.parsers.twelvedata` converts into an empty series.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import date, datetime

import httpx

from app.core import clock
from app.parsers import (
    TwelveDataAuthError,
    TwelveDataNotFoundError,
    TwelveDataParseError,
    TwelveDataPlanRestrictedError,
    TwelveDataRateLimitError,
    parse_twelvedata_series,
)

from ..money import to_micros
from ..sessions import calendar_for, latest_session
from ..symbols import resolve_price_key, resolve_twelvedata_symbol
from .base import (
    FetchResult,
    InstrumentNotFound,
    PlanRestrictedError,
    PricePoint,
    ProviderAuthError,
    RateLimited,
    TransientUpstreamError,
    http_get,
    retry_after_seconds,
    scrub_secret,
)


class TwelveDataProvider:
    name = "twelvedata"

    def __init__(
        self,
        client: httpx.Client,
        base_url: str = "https://api.twelvedata.com",
        *,
        api_key: str | None = None,
        now: Callable[[], datetime] = clock.utcnow,
    ) -> None:
        self._client = client
        self._base_url = base_url.rstrip("/")
        self._api_key = api_key.strip() if api_key and api_key.strip() else None
        self._now = now

    @property
    def has_api_key(self) -> bool:
        """Whether this provider instance was constructed with a fallback API key."""
        return self._api_key is not None

    def fetch_history(
        self,
        symbol: str,
        start: date | None = None,
        *,
        api_key: str | None = None,
    ) -> FetchResult:
        resolved = resolve_price_key(symbol)
        td_symbol = resolve_twelvedata_symbol(symbol)

        effective_key = api_key if api_key is not None else self._api_key
        key = effective_key.strip() if effective_key else ""
        if not key:
            raise ProviderAuthError("Twelve Data API key is not configured")

        now = self._now()
        latest_closed_day = latest_session(calendar_for(resolved), now)

        params: dict[str, str | int] = {
            "symbol": td_symbol.symbol,
            "interval": "1day",
            "adjust": "none",
            # Returns the most recent 5,000 trading days (~20y) sorted ascending.
            "outputsize": 5000,
            "order": "ASC",
        }
        if td_symbol.exchange is not None:
            params["exchange"] = td_symbol.exchange
        if start is not None:
            params["start_date"] = start.isoformat()

        url = f"{self._base_url}/time_series"
        headers = {"Authorization": f"apikey {key}"}

        try:
            response = http_get(
                self._client,
                url,
                params=params,
                headers=headers,
                blocked_statuses=frozenset(),
                raise_for_4xx=False,
            )
            series = parse_twelvedata_series(
                response.content,
                latest_closed_day=latest_closed_day,
                expected_currency=td_symbol.currency,
                incremental=start is not None,
                http_status=response.status_code,
            )
        except TwelveDataAuthError as exc:
            raise ProviderAuthError(scrub_secret(str(exc), key)) from None
        except TwelveDataPlanRestrictedError as exc:
            raise PlanRestrictedError(scrub_secret(str(exc), key)) from None
        except TwelveDataRateLimitError as exc:
            raise RateLimited(
                scrub_secret(str(exc), key),
                retry_after_seconds(response),
            ) from None
        except TwelveDataNotFoundError:
            raise InstrumentNotFound(f"Twelve Data has no data for {td_symbol.price_key}") from None
        except TwelveDataParseError as exc:
            raise TransientUpstreamError(
                scrub_secret(f"Twelve Data body unusable: {exc}", key),
                category="upstream",
            ) from None

        points: list[PricePoint] = []
        for bar in series.bars:
            if start is not None and bar.day < start:
                continue
            value = to_micros(bar.close)
            if value > 0:
                points.append(PricePoint(bar.day, value))

        if not points and start is None:
            raise InstrumentNotFound(
                f"Twelve Data returned an empty series for {td_symbol.price_key}"
            )
        return FetchResult(points=points, splits=[], currency=series.currency)
