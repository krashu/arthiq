"""Tests for the pure Twelve Data ``/time_series`` parser."""

from __future__ import annotations

import ast
import json
from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest

from app.parsers import (
    TwelveDataAuthError,
    TwelveDataCurrencyMismatchError,
    TwelveDataNotFoundError,
    TwelveDataParseError,
    TwelveDataPlanRestrictedError,
    TwelveDataRateLimitError,
    parse_twelvedata_series,
)


def _payload(
    values: list[dict[str, object]],
    *,
    currency: str | None = "USD",
    status: str = "ok",
    include_meta: bool = True,
) -> bytes:
    body: dict[str, object] = {"values": values, "status": status}
    if include_meta:
        meta: dict[str, object] = {"symbol": "AAPL", "interval": "1day"}
        if currency is not None:
            meta["currency"] = currency
        body["meta"] = meta
    return json.dumps(body).encode()


def test_parser_is_pure_and_imports_no_services() -> None:
    parser_path = Path(__file__).resolve().parents[2] / "app" / "parsers" / "twelvedata.py"
    tree = ast.parse(parser_path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                assert not alias.name.startswith("app.services")
        elif isinstance(node, ast.ImportFrom):
            assert not (node.module or "").startswith("app.services")


def test_parses_values_in_ascending_order_and_drops_unclosed_bars() -> None:
    raw = _payload(
        [
            {"datetime": "2026-06-10", "close": "103.45000"},
            {"datetime": "2026-06-08", "close": "101.25000"},
            {"datetime": "2026-06-09 16:00:00", "close": "102.5"},
        ],
        currency="usd",
    )
    series = parse_twelvedata_series(
        raw,
        latest_closed_day=date(2026, 6, 9),
        expected_currency="USD",
    )
    assert [(b.day, b.close) for b in series.bars] == [
        (date(2026, 6, 8), Decimal("101.25000")),
        (date(2026, 6, 9), Decimal("102.5")),
    ]
    assert series.currency == "USD"


def test_skips_null_blank_and_non_positive_closes() -> None:
    raw = _payload(
        [
            {"datetime": "2026-06-05", "close": None},
            {"datetime": "2026-06-06", "close": ""},
            {"datetime": "2026-06-07", "close": "0"},
            {"datetime": "2026-06-08", "close": "-12.5"},
            {"datetime": "2026-06-09", "close": 100.15},
        ],
    )
    series = parse_twelvedata_series(
        raw,
        latest_closed_day=date(2026, 6, 10),
        expected_currency="USD",
    )
    assert [(b.day, b.close) for b in series.bars] == [(date(2026, 6, 9), Decimal("100.15"))]


def test_currency_mismatch_is_rejected() -> None:
    raw = _payload(
        [{"datetime": "2026-06-09", "close": "100.00"}],
        currency="INR",
    )
    with pytest.raises(TwelveDataCurrencyMismatchError, match="expected USD, got INR"):
        parse_twelvedata_series(
            raw,
            latest_closed_day=date(2026, 6, 10),
            expected_currency="USD",
        )


def test_missing_currency_when_bars_present_is_rejected() -> None:
    raw = _payload(
        [{"datetime": "2026-06-09", "close": "100.00"}],
        currency=None,
    )
    with pytest.raises(TwelveDataCurrencyMismatchError):
        parse_twelvedata_series(
            raw,
            latest_closed_day=date(2026, 6, 10),
            expected_currency="USD",
        )


@pytest.mark.parametrize(
    ("http_status", "code", "message"),
    [
        (200, 401, "**apikey** parameter is incorrect or not specified."),
        (401, 401, "**apikey** parameter is incorrect or not specified."),
        (403, 403, "Invalid apikey provided for Twelve Data."),
    ],
)
def test_401_and_403_invalid_key_are_classified_as_auth_error(
    http_status: int, code: int, message: str
) -> None:
    raw = json.dumps({"code": code, "message": message, "status": "error"}).encode()
    with pytest.raises(TwelveDataAuthError) as excinfo:
        parse_twelvedata_series(
            raw,
            latest_closed_day=date(2026, 6, 10),
            expected_currency="USD",
            http_status=http_status,
        )
    assert not isinstance(excinfo.value, TwelveDataPlanRestrictedError)


@pytest.mark.parametrize(
    ("http_status", "code", "message"),
    [
        (200, 403, "RELIANCE:NSE is available exclusively with Grow or Pro plan."),
        (403, 403, "RELIANCE:NSE is available exclusively with Grow or Pro plan."),
        (
            404,
            404,
            (
                "This symbol is available starting with the Grow or Venture plan. "
                "Consider upgrading now at https://twelvedata.com/pricing"
            ),
        ),
    ],
)
def test_403_and_grow_venture_404_are_plan_restricted_not_rate_limited(
    http_status: int, code: int, message: str
) -> None:
    raw = json.dumps({"code": code, "message": message, "status": "error"}).encode()
    with pytest.raises(TwelveDataPlanRestrictedError) as excinfo:
        parse_twelvedata_series(
            raw,
            latest_closed_day=date(2026, 6, 10),
            expected_currency="INR",
            http_status=http_status,
        )
    assert not isinstance(excinfo.value, TwelveDataRateLimitError)


def test_429_mentioning_higher_tier_plan_stays_rate_limited() -> None:
    raw = json.dumps(
        {
            "code": 429,
            "message": (
                "You have run out of API credits for the current minute. "
                "Consider switching to a higher tier plan."
            ),
            "status": "error",
        }
    ).encode()
    with pytest.raises(TwelveDataRateLimitError) as excinfo:
        parse_twelvedata_series(
            raw,
            latest_closed_day=date(2026, 6, 10),
            expected_currency="USD",
            http_status=429,
        )
    assert not isinstance(excinfo.value, TwelveDataPlanRestrictedError)


@pytest.mark.parametrize(
    ("code", "message"),
    [
        (404, "**symbol** not found: UNKNOWN"),
        (400, "**symbol** or **figi** parameter is missing or invalid: UNKNOWN"),
    ],
)
def test_unknown_symbol_raises_not_found(code: int, message: str) -> None:
    raw = json.dumps({"code": code, "message": message, "status": "error"}).encode()
    with pytest.raises(TwelveDataNotFoundError):
        parse_twelvedata_series(
            raw,
            latest_closed_day=date(2026, 6, 10),
            expected_currency="USD",
            incremental=True,
            http_status=code,
        )


@pytest.mark.parametrize("http_status", [200, 400])
def test_no_data_on_specified_dates_is_empty_when_incremental(http_status: int) -> None:
    raw = json.dumps(
        {
            "code": 400,
            "message": (
                "No data is available on the specified dates. "
                "Try setting different start/end dates."
            ),
            "status": "error",
        }
    ).encode()
    series = parse_twelvedata_series(
        raw,
        latest_closed_day=date(2026, 6, 10),
        expected_currency="USD",
        incremental=True,
        http_status=http_status,
    )
    assert series.bars == []
    assert series.currency is None


def test_no_data_on_specified_dates_is_not_found_when_not_incremental() -> None:
    raw = json.dumps(
        {
            "code": 400,
            "message": "No data is available on the specified dates.",
            "status": "error",
        }
    ).encode()
    with pytest.raises(TwelveDataNotFoundError):
        parse_twelvedata_series(
            raw,
            latest_closed_day=date(2026, 6, 10),
            expected_currency="USD",
            incremental=False,
            http_status=400,
        )


def test_empty_values_when_incremental_returns_empty_series() -> None:
    raw = _payload([], currency="USD")
    series = parse_twelvedata_series(
        raw,
        latest_closed_day=date(2026, 6, 10),
        expected_currency="USD",
        incremental=True,
    )
    assert series.bars == []
    assert series.currency == "USD"


def test_bare_http_error_statuses_without_json() -> None:
    with pytest.raises(TwelveDataAuthError):
        parse_twelvedata_series(
            b"unauthorized",
            latest_closed_day=date(2026, 6, 10),
            http_status=401,
        )
    with pytest.raises(TwelveDataPlanRestrictedError):
        parse_twelvedata_series(
            b"<html>Forbidden</html>",
            latest_closed_day=date(2026, 6, 10),
            http_status=403,
        )
    with pytest.raises(TwelveDataRateLimitError):
        parse_twelvedata_series(
            b"",
            latest_closed_day=date(2026, 6, 10),
            http_status=429,
        )
    with pytest.raises(TwelveDataNotFoundError):
        parse_twelvedata_series(
            b"not found",
            latest_closed_day=date(2026, 6, 10),
            http_status=404,
        )


@pytest.mark.parametrize(
    "raw",
    [
        b"<html>502 bad gateway</html>",
        b"[1, 2, 3]",
        b'{"status": "ok"}',
        b'{"status": "weird", "values": []}',
        b'{"status": "ok", "values": "nope"}',
        b'{"status": "ok", "values": [123]}',
        (
            b'{"status": "ok", "meta": {"currency": "USD"}, '
            b'"values": [{"datetime": "bad", "close": "10"}]}'
        ),
        (
            b'{"status": "ok", "meta": {"currency": "USD"}, '
            b'"values": [{"datetime": "2026-06-09", "close": "abc"}]}'
        ),
        (
            b'{"status": "ok", "meta": {"currency": "USD"}, '
            b'"values": [{"datetime": "2026-06-09", "close": true}]}'
        ),
        (
            b'{"status": "ok", "meta": {"currency": "USD"}, '
            b'"values": [{"datetime": "2026-06-09", "close": NaN}]}'
        ),
    ],
)
def test_malformed_payload_raises_parse_error(raw: bytes) -> None:
    with pytest.raises(TwelveDataParseError):
        parse_twelvedata_series(
            raw,
            latest_closed_day=date(2026, 6, 10),
            expected_currency="USD",
        )
