"""Twelve Data ``/time_series`` daily price parser.

Pure: ``bytes`` + explicit parameters -> :class:`TwelveDataSeries`. No DB, no logging,
no network, and no imports from ``app.services`` (matching :mod:`app.parsers.yahoo_chart`).

Twelve Data returns daily bars as::

    {
        "meta": {"symbol": "AAPL", "interval": "1day", "currency": "USD", ...},
        "values": [{"datetime": "2026-06-09", "close": "234.72000", ...}, ...],
        "status": "ok"
    }

Errors arrive either with HTTP 4xx status codes or HTTP 200 JSON bodies::

    {"status": "error", "code": 403, "message": "..."}
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from app.parsers.base import ParserError

_PLAN_RE = re.compile(
    r"\b(?:grow|pro|venture|ultra|enterprise|plan|tier|subscription|exclusively|upgrad(?:e|ing))\b"
)


class TwelveDataParseError(ParserError):
    """Malformed Twelve Data payload, currency mismatch, or unclassified error."""


class TwelveDataAuthError(TwelveDataParseError):
    """Invalid or missing API key (code/HTTP 401)."""


class TwelveDataPlanRestrictedError(TwelveDataParseError):
    """API key lacks tier access for this exchange/resource (code/HTTP 403)."""


class TwelveDataRateLimitError(TwelveDataParseError):
    """Rate limit or credit quota reached (code/HTTP 429)."""


class TwelveDataNotFoundError(TwelveDataParseError):
    """Symbol does not exist or has no historical data on Twelve Data."""


class TwelveDataCurrencyMismatchError(TwelveDataParseError):
    """``meta.currency`` does not match the instrument's expected currency."""


@dataclass(frozen=True, slots=True)
class TwelveDataBar:
    day: date
    close: Decimal


@dataclass(frozen=True, slots=True)
class TwelveDataSeries:
    bars: list[TwelveDataBar]  # ascending by day, closed sessions only
    currency: str | None


def _parse_error_code(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return None


def _parse_bar_date(value: object) -> date:
    if not isinstance(value, str) or not value.strip():
        raise TwelveDataParseError("Twelve Data bar missing datetime")
    text = value.strip()
    try:
        if len(text) == 10:
            return date.fromisoformat(text)
        return datetime.fromisoformat(text).date()
    except ValueError as exc:
        raise TwelveDataParseError(f"Twelve Data bar has invalid datetime: {text!r}") from exc


def _parse_decimal(value: object) -> Decimal:
    if isinstance(value, bool):
        raise TwelveDataParseError("Twelve Data close cannot be bool")
    try:
        if isinstance(value, Decimal):
            dec = value
        elif isinstance(value, float):
            dec = Decimal(repr(value))
        elif isinstance(value, (int, str)):
            dec = Decimal(str(value).strip())
        else:
            raise TwelveDataParseError("Twelve Data close is not a number")
    except InvalidOperation as exc:
        raise TwelveDataParseError("Twelve Data close is not a valid decimal") from exc
    if not dec.is_finite():
        raise TwelveDataParseError("Twelve Data close is not finite")
    return dec


def _raise_for_http_status(http_status: int) -> None:
    if http_status == 401:
        raise TwelveDataAuthError("Twelve Data returned HTTP 401")
    if http_status == 403:
        raise TwelveDataPlanRestrictedError("Twelve Data returned HTTP 403")
    if http_status == 429:
        raise TwelveDataRateLimitError("Twelve Data returned HTTP 429")
    if http_status == 404:
        raise TwelveDataNotFoundError("Twelve Data returned HTTP 404")


def _handle_error_payload(
    payload: dict[object, object],
    *,
    http_status: int,
    incremental: bool,
) -> TwelveDataSeries | None:
    """Return an empty series for incremental no-data, or raise a typed TwelveDataParseError."""
    raw_code = _parse_error_code(payload.get("code"))
    status = payload.get("status")
    is_error = status == "error" or (raw_code is not None and raw_code >= 400) or http_status >= 400
    if not is_error:
        return None

    code = raw_code if raw_code is not None and raw_code >= 400 else http_status
    raw_msg = payload.get("message")
    message = raw_msg.strip() if isinstance(raw_msg, str) and raw_msg.strip() else f"HTTP {code}"
    msg_lower = message.lower()

    # Check explicit 429/401 codes first (e.g. a 429 credit-limit message can mention
    # "switching to a higher tier plan", which must still stay 429). Check auth and
    # rate-limit keywords before code == 403 so 403 invalid-key responses stay auth errors.
    if code == 429:
        raise TwelveDataRateLimitError(f"Twelve Data rate limited: {message}")
    if code == 401:
        raise TwelveDataAuthError(f"Twelve Data authentication failed: {message}")

    # Plan-restricted exchanges/symbols (e.g. NSE on Basic tier) are returned by Twelve Data
    # as HTTP 404 with a "Grow or Venture plan" message — classify before the 404 check.
    if "api credits" in msg_lower or "rate limit" in msg_lower or "too many requests" in msg_lower:
        raise TwelveDataRateLimitError(f"Twelve Data rate limited: {message}")
    if (
        "apikey" in msg_lower
        or "api key" in msg_lower
        or "invalid key" in msg_lower
        or "unauthorized" in msg_lower
    ):
        raise TwelveDataAuthError(f"Twelve Data authentication failed: {message}")
    if code == 403 or _PLAN_RE.search(msg_lower):
        raise TwelveDataPlanRestrictedError(f"Twelve Data plan restricted: {message}")

    if code == 404:
        raise TwelveDataNotFoundError(f"Twelve Data symbol not found: {message}")

    if "no data is available" in msg_lower or "no data available" in msg_lower:
        if incremental:
            return TwelveDataSeries(bars=[], currency=None)
        raise TwelveDataNotFoundError(f"Twelve Data has no data: {message}")
    if (
        "not found" in msg_lower
        or "does not exist" in msg_lower
        or "delisted" in msg_lower
        or ("symbol" in msg_lower and ("invalid" in msg_lower or "unknown" in msg_lower))
    ):
        raise TwelveDataNotFoundError(f"Twelve Data symbol not found: {message}")

    raise TwelveDataParseError(f"Twelve Data error {code}: {message}")


def parse_twelvedata_series(
    raw: bytes,
    *,
    latest_closed_day: date,
    expected_currency: str | None = None,
    incremental: bool = False,
    http_status: int = 200,
) -> TwelveDataSeries:
    """Parse a Twelve Data ``/time_series`` payload into closed ascending bars.

    Raises:
        TwelveDataAuthError: 401 / invalid API key.
        TwelveDataPlanRestrictedError: 403 / Grow-or-Pro tier restriction.
        TwelveDataRateLimitError: 429 / credit exhaustion.
        TwelveDataNotFoundError: 404 / unknown symbol / empty data when not incremental.
        TwelveDataCurrencyMismatchError: ``meta.currency`` differs from ``expected_currency``.
        TwelveDataParseError: malformed payload or unclassified upstream error.
    """
    try:
        payload = json.loads(raw, parse_float=Decimal)
    except (json.JSONDecodeError, UnicodeDecodeError, InvalidOperation, ValueError) as exc:
        _raise_for_http_status(http_status)
        raise TwelveDataParseError("Twelve Data response is not valid JSON") from exc

    if not isinstance(payload, dict):
        _raise_for_http_status(http_status)
        raise TwelveDataParseError("Twelve Data response is not a JSON object")

    empty_incremental = _handle_error_payload(
        payload,
        http_status=http_status,
        incremental=incremental,
    )
    if empty_incremental is not None:
        return empty_incremental

    status = payload.get("status")
    if status is not None and status != "ok":
        raise TwelveDataParseError(f"Twelve Data unexpected status: {status!r}")

    raw_meta = payload.get("meta")
    if raw_meta is not None and not isinstance(raw_meta, dict):
        raise TwelveDataParseError("Twelve Data meta is not a JSON object")
    meta = raw_meta if isinstance(raw_meta, dict) else {}

    raw_currency = meta.get("currency")
    currency = (
        raw_currency.strip().upper()
        if isinstance(raw_currency, str) and raw_currency.strip()
        else None
    )
    expected = expected_currency.strip().upper() if expected_currency is not None else None
    if expected is not None and currency is not None and currency != expected:
        raise TwelveDataCurrencyMismatchError(
            f"Twelve Data currency mismatch: expected {expected}, got {currency}"
        )

    if "values" not in payload:
        raise TwelveDataParseError("Twelve Data response missing values")
    values = payload.get("values")
    if not isinstance(values, list):
        raise TwelveDataParseError("Twelve Data values is not a list")

    if values and expected is not None and currency is None:
        raise TwelveDataCurrencyMismatchError(
            f"Twelve Data response missing meta.currency (expected {expected})"
        )

    by_day: dict[date, Decimal] = {}
    for entry in values:
        if not isinstance(entry, dict):
            raise TwelveDataParseError("Twelve Data bar entry is not an object")
        day = _parse_bar_date(entry.get("datetime"))
        close_raw = entry.get("close")
        if close_raw is None or (isinstance(close_raw, str) and not close_raw.strip()):
            continue
        close = _parse_decimal(close_raw)
        if close <= 0 or day > latest_closed_day:
            continue
        by_day[day] = close

    return TwelveDataSeries(
        bars=[TwelveDataBar(day=day, close=by_day[day]) for day in sorted(by_day)],
        currency=currency,
    )
