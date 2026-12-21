"""The price providers as HTTP adapters (ADR-0022 rules 12, 17, 21).

All HTTP goes through ``httpx.MockTransport``. Every failure carries one ``category``.
"""

from __future__ import annotations

import json
import ssl
from collections.abc import Callable
from datetime import UTC, date, datetime
from fractions import Fraction
from functools import partial

import httpx
import pytest

from app.core.config import Settings
from app.services.market_pricing import (
    AmfiBulkClient,
    InstrumentNotFound,
    MfApiProvider,
    PlanRestrictedError,
    PriceProvider,
    ProviderAuthError,
    ProviderError,
    RateLimited,
    TransientUpstreamError,
    TwelveDataProvider,
    UnsupportedPriceKey,
    YahooChartProvider,
    price_client,
    to_micros,
)
from app.services.market_pricing.providers.base import http_get

Handler = Callable[[httpx.Request], httpx.Response]

_YAHOO_URL = "https://yahoo.test/v8/finance/chart"
_MFAPI_URL = "https://mfapi.test/mf"
_TD_URL = "https://twelvedata.test"
_NOW = datetime(2026, 6, 10, 12, 0, tzinfo=UTC)


def _client(handler: Handler) -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(handler))


def _ts(y: int, m: int, d: int) -> int:
    return int(datetime(y, m, d, 13, 30, tzinfo=UTC).timestamp())


# --- error categories -------------------------------------------------------


def _yahoo(handler: Handler) -> YahooChartProvider:
    return YahooChartProvider(_client(handler), _YAHOO_URL, now=lambda: _NOW)


def test_429_is_rate_limited_with_retry_after() -> None:
    provider = _yahoo(lambda r: httpx.Response(429, headers={"Retry-After": "120"}))
    with pytest.raises(RateLimited) as excinfo:
        provider.fetch_history("AAPL")
    assert excinfo.value.category == "rate_limited"
    assert excinfo.value.retry_after_s == 120.0


def test_404_is_not_found() -> None:
    provider = _yahoo(lambda r: httpx.Response(404))
    with pytest.raises(InstrumentNotFound) as excinfo:
        provider.fetch_history("NOPE")
    assert excinfo.value.category == "not_found"


def test_unexpected_4xx_is_upstream() -> None:
    provider = _yahoo(lambda r: httpx.Response(400))
    with pytest.raises(ProviderError) as excinfo:
        provider.fetch_history("AAPL")
    assert excinfo.value.category == "upstream"


def test_5xx_is_upstream() -> None:
    provider = _yahoo(lambda r: httpx.Response(503))
    with pytest.raises(TransientUpstreamError) as excinfo:
        provider.fetch_history("AAPL")
    assert excinfo.value.category == "upstream"


def test_connect_error_is_network() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    with pytest.raises(TransientUpstreamError) as excinfo:
        _yahoo(handler).fetch_history("AAPL")
    assert excinfo.value.category == "network"


def test_timeout_is_network() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    with pytest.raises(TransientUpstreamError) as excinfo:
        _yahoo(handler).fetch_history("AAPL")
    assert excinfo.value.category == "network"


@pytest.mark.parametrize(
    "error",
    [
        httpx.TooManyRedirects("redirect loop"),
        httpx.DecodingError("bad content-encoding"),
    ],
    ids=["redirect_loop", "decoding_error"],
)
def test_other_request_errors_are_network(error: httpx.RequestError) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise error

    with pytest.raises(TransientUpstreamError) as excinfo:
        _yahoo(handler).fetch_history("AAPL")
    assert excinfo.value.category == "network"


def test_certificate_failure_is_tls() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        try:
            raise ssl.SSLCertVerificationError("self-signed certificate in chain")
        except ssl.SSLCertVerificationError as cause:
            raise httpx.ConnectError("handshake failed", request=request) from cause

    with pytest.raises(TransientUpstreamError) as excinfo:
        _yahoo(handler).fetch_history("AAPL")
    assert excinfo.value.category == "tls"


def test_tls_error_found_through_context_chain() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        try:
            raise ssl.SSLError("bad record mac")
        except ssl.SSLError:
            raise httpx.ConnectError("handshake failed", request=request)  # noqa: B904

    with pytest.raises(TransientUpstreamError) as excinfo:
        _yahoo(handler).fetch_history("AAPL")
    assert excinfo.value.category == "tls"


# --- Yahoo ------------------------------------------------------------------


def _yahoo_payload(closes: dict[date, float], splits: list[tuple[date, int, int]]) -> bytes:
    stamps = [_ts(d.year, d.month, d.day) for d in closes]
    result = {
        "meta": {"currency": "USD", "gmtoffset": -4 * 3600},
        "timestamp": stamps,
        "indicators": {"quote": [{"close": list(closes.values())}]},
        "events": {
            "splits": {
                str(i): {
                    "date": _ts(d.year, d.month, d.day),
                    "numerator": num,
                    "denominator": den,
                }
                for i, (d, num, den) in enumerate(splits)
            }
        },
    }
    return json.dumps({"chart": {"result": [result], "error": None}}).encode()


def test_yahoo_rebases_closes_to_as_traded_with_a_later_split() -> None:
    # Yahoo reports 10.00 for 1 June although the share traded at 20.00: a 2-for-1 split
    # took effect on 3 June. The 4 June bar is post-split and stays as reported.
    payload = _yahoo_payload(
        {date(2026, 6, 1): 10.0, date(2026, 6, 4): 11.0},
        [(date(2026, 6, 3), 2, 1)],
    )
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=payload)

    result = _yahoo(handler).fetch_history("BRK/B")

    assert [(p.day, p.nav_micros) for p in result.points] == [
        (date(2026, 6, 1), to_micros("20")),
        (date(2026, 6, 4), to_micros("11")),
    ]
    assert result.currency == "USD"
    assert [(s.day, s.ratio) for s in result.splits] == [(date(2026, 6, 3), Fraction(2))]
    assert seen[0].url.raw_path.split(b"?")[0] == b"/v8/finance/chart/BRK%2FB"
    assert seen[0].url.params["period1"] == "0"


def test_yahoo_close_is_left_alone_when_not_split_adjusted() -> None:
    payload = _yahoo_payload({date(2026, 6, 1): 10.0}, [(date(2026, 6, 3), 2, 1)])
    provider = YahooChartProvider(
        _client(lambda r: httpx.Response(200, content=payload)),
        _YAHOO_URL,
        close_is_split_adjusted=False,
        now=lambda: _NOW,
    )
    assert provider.fetch_history("AAPL").points[0].nav_micros == to_micros("10")


def test_yahoo_start_filters_bars_and_sets_period1() -> None:
    payload = _yahoo_payload({date(2026, 6, 1): 10.0, date(2026, 6, 4): 11.0}, [])
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=payload)

    result = _yahoo(handler).fetch_history("AAPL", start=date(2026, 6, 2))
    assert [p.day for p in result.points] == [date(2026, 6, 4)]
    assert seen[0].url.params["period1"] == str(int(datetime(2026, 6, 2, tzinfo=UTC).timestamp()))


def test_yahoo_empty_series_without_start_is_not_found() -> None:
    payload = _yahoo_payload({}, [])
    with pytest.raises(InstrumentNotFound):
        _yahoo(lambda r: httpx.Response(200, content=payload)).fetch_history("AAPL")


def test_yahoo_empty_series_with_start_is_empty() -> None:
    payload = _yahoo_payload({}, [])
    result = _yahoo(lambda r: httpx.Response(200, content=payload)).fetch_history(
        "AAPL", start=date(2026, 6, 2)
    )
    assert result.points == []


def test_yahoo_not_found_error_body_is_not_found() -> None:
    body = {"chart": {"result": None, "error": {"code": "Not Found", "description": "No data"}}}
    with pytest.raises(InstrumentNotFound):
        _yahoo(lambda r: httpx.Response(200, json=body)).fetch_history("GONE")


def test_yahoo_html_body_is_upstream() -> None:
    with pytest.raises(TransientUpstreamError) as excinfo:
        _yahoo(lambda r: httpx.Response(200, text="<html>")).fetch_history("AAPL")
    assert excinfo.value.category == "upstream"


def test_yahoo_403_is_rate_limited() -> None:
    with pytest.raises(RateLimited):
        _yahoo(lambda r: httpx.Response(403)).fetch_history("AAPL")


def test_yahoo_drops_the_session_that_has_not_closed() -> None:
    result = {
        "meta": {
            "gmtoffset": -4 * 3600,
            "currentTradingPeriod": {
                "regular": {
                    "start": _ts(2026, 6, 10),
                    "end": int(datetime(2026, 6, 10, 20, 0, tzinfo=UTC).timestamp()),
                }
            },
        },
        "timestamp": [_ts(2026, 6, 9), _ts(2026, 6, 10)],
        "indicators": {"quote": [{"close": [10.0, 10.5]}]},
    }
    body = {"chart": {"result": [result], "error": None}}
    out = _yahoo(lambda r: httpx.Response(200, json=body)).fetch_history("AAPL")
    assert [p.day for p in out.points] == [date(2026, 6, 9)]


# --- mfapi ------------------------------------------------------------------


def _mfapi(handler: Handler) -> MfApiProvider:
    return MfApiProvider(_client(handler), _MFAPI_URL, today=lambda: date(2026, 6, 20))


def _mfapi_body(*entries: tuple[str, str]) -> dict:
    return {"meta": {}, "data": [{"date": d, "nav": n} for d, n in entries], "status": "SUCCESS"}


def test_mfapi_full_history_sorted_ascending() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200, json=_mfapi_body(("19-06-2026", "245.6789"), ("18-06-2026", "244.1200"))
        )

    result = _mfapi(handler).fetch_history("120716")

    assert [(p.day, p.nav_micros) for p in result.points] == [
        (date(2026, 6, 18), 2_441_200),
        (date(2026, 6, 19), 2_456_789),
    ]
    assert result.currency == "INR"
    assert str(seen[0].url).split("?")[0] == f"{_MFAPI_URL}/120716"
    assert not seen[0].url.params


def test_mfapi_start_filters_and_sends_a_range() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        # The server ignores the range, so the provider must filter.
        return httpx.Response(
            200, json=_mfapi_body(("19-06-2026", "245.6789"), ("17-06-2026", "244.1200"))
        )

    result = _mfapi(handler).fetch_history("120716", start=date(2026, 6, 18))

    assert [p.day for p in result.points] == [date(2026, 6, 19)]
    assert seen[0].url.params["startDate"] == "2026-06-18"
    assert seen[0].url.params["endDate"] == "2026-06-20"


def test_mfapi_empty_data_without_start_is_not_found() -> None:
    with pytest.raises(InstrumentNotFound):
        _mfapi(lambda r: httpx.Response(200, json=_mfapi_body())).fetch_history("999")


def test_mfapi_empty_data_with_start_is_an_empty_result() -> None:
    result = _mfapi(lambda r: httpx.Response(200, json=_mfapi_body())).fetch_history(
        "999", start=date(2026, 6, 18)
    )
    assert result.points == []
    assert result.currency == "INR"


def test_mfapi_html_body_is_upstream() -> None:
    with pytest.raises(TransientUpstreamError) as excinfo:
        _mfapi(lambda r: httpx.Response(200, text="<html>Bad gateway</html>")).fetch_history("1")
    assert excinfo.value.category == "upstream"


def test_mfapi_only_unusable_rows_is_upstream_not_not_found() -> None:
    body = _mfapi_body(("19-06-2026", "N.A."))
    with pytest.raises(TransientUpstreamError):
        _mfapi(lambda r: httpx.Response(200, json=body)).fetch_history("1")


# --- AMFI -------------------------------------------------------------------

_AMFI_HEADER = (
    "Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;"
    "Scheme Name;Net Asset Value;Date"
)
_AMFI_PRIMARY = "https://amfi-a.test/NAVAll.txt"
_AMFI_FALLBACK = "https://amfi-b.test/NAVAll.txt"


def _navall(*rows: str) -> str:
    return "\n".join([_AMFI_HEADER, *rows]) + "\n"


def _amfi(handler: Handler) -> AmfiBulkClient:
    return AmfiBulkClient(_client(handler), (_AMFI_PRIMARY, _AMFI_FALLBACK))


def test_amfi_looks_up_by_isin_and_code() -> None:
    body = _navall("119551;INF209KA12Z1;INF209KA13Z9;ABSL Fund;111.0395;06-Mar-2026")
    amfi = _amfi(lambda r: httpx.Response(200, text=body))

    row = amfi.by_isin("inf209ka13z9")
    assert row is not None
    assert str(row.nav) == "111.0395"
    assert to_micros(row.nav) == 1_110_395
    assert amfi.by_code("119551") is row
    assert amfi.scheme_code_for("INF209KA12Z1") == "119551"
    assert amfi.by_isin("INF000000000") is None


def test_amfi_falls_back_to_the_second_url_on_5xx() -> None:
    body = _navall("119551;INF209KA12Z1;-;ABSL Fund;111.0395;06-Mar-2026")
    hosts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hosts.append(request.url.host)
        if request.url.host == "amfi-a.test":
            return httpx.Response(503)
        return httpx.Response(200, text=body)

    assert _amfi(handler).scheme_code_for("INF209KA12Z1") == "119551"
    assert hosts == ["amfi-a.test", "amfi-b.test"]


def test_amfi_falls_back_when_the_first_body_is_not_navall() -> None:
    body = _navall("119551;INF209KA12Z1;-;ABSL Fund;111.0395;06-Mar-2026")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "amfi-a.test":
            return httpx.Response(200, text="<html>maintenance</html>")
        return httpx.Response(200, text=body)

    assert _amfi(handler).scheme_code_for("INF209KA12Z1") == "119551"


def test_amfi_rate_limit_does_not_try_the_fallback() -> None:
    hosts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hosts.append(request.url.host)
        return httpx.Response(429, headers={"Retry-After": "30"})

    with pytest.raises(RateLimited) as excinfo:
        _amfi(handler).by_isin("INF209KA12Z1")
    assert excinfo.value.retry_after_s == 30.0
    assert hosts == ["amfi-a.test"]


def test_amfi_every_url_failing_raises_the_last_error_with_its_category() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    with pytest.raises(TransientUpstreamError) as excinfo:
        _amfi(handler).by_isin("INF209KA12Z1")
    assert excinfo.value.category == "network"


def test_amfi_ambiguous_isin_is_not_returned() -> None:
    body = _navall(
        "119551;INFDUP0000001;-;Fund A;100.0000;20-Jun-2026",
        "119552;INFDUP0000001;-;Fund B;200.0000;20-Jun-2026",
    )
    amfi = _amfi(lambda r: httpx.Response(200, text=body))
    assert amfi.by_isin("INFDUP0000001") is None
    assert amfi.scheme_code_for("INFDUP0000001") is None
    assert amfi.by_code("119551") is not None


def test_amfi_same_isin_on_two_scheme_codes_is_not_returned_even_with_equal_navs() -> None:
    body = _navall(
        "119551;INFDUP0000001;-;Fund A;100.0000;20-Jun-2026",
        "119552;INFDUP0000001;-;Fund B;100.0000;20-Jun-2026",
    )
    amfi = _amfi(lambda r: httpx.Response(200, text=body))
    assert amfi.by_isin("INFDUP0000001") is None


def test_amfi_caches_the_index_within_the_ttl() -> None:
    body = _navall("119551;INF209KA12Z1;-;ABSL Fund;111.0395;06-Mar-2026")
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.host)
        return httpx.Response(200, text=body)

    amfi = _amfi(handler)
    amfi.by_isin("INF209KA12Z1")
    amfi.by_code("119551")
    assert calls == ["amfi-a.test"]


# --- client -----------------------------------------------------------------


def test_price_client_sends_the_configured_user_agent_and_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = Settings(price_user_agent="fin-tracker-test/1.0", price_fetch_timeout_secs=7.5)
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={})

    # price_client builds its own transport; swap in a mock one for the call.
    monkeypatch.setattr(
        httpx, "Client", partial(httpx.Client, transport=httpx.MockTransport(handler))
    )
    with price_client(settings) as client:
        assert client.timeout.read == 7.5
        assert client.follow_redirects is True
        client.get("https://example.test/x")

    assert seen[0].headers["User-Agent"] == "fin-tracker-test/1.0"


def test_http_get_sends_headers_and_passes_through_4xx_when_requested() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/503":
            return httpx.Response(503)
        return httpx.Response(403, json={"code": 403, "status": "error"})

    client = httpx.Client(
        transport=httpx.MockTransport(handler),
        headers={"User-Agent": "fin-tracker-test/1.0"},
    )
    resp = http_get(
        client,
        "https://example.test/403",
        headers={"Authorization": "apikey demo-token"},
        raise_for_4xx=False,
    )
    assert resp.status_code == 403
    assert seen[0].headers["Authorization"] == "apikey demo-token"
    assert seen[0].headers["User-Agent"] == "fin-tracker-test/1.0"

    with pytest.raises(TransientUpstreamError):
        http_get(client, "https://example.test/503", raise_for_4xx=False)


# --- Twelve Data ------------------------------------------------------------


def _twelvedata(
    handler: Handler,
    *,
    api_key: str | None = "td-secret-key",
    now: datetime = _NOW,
) -> TwelveDataProvider:
    return TwelveDataProvider(_client(handler), _TD_URL, api_key=api_key, now=lambda: now)


def _td_body(
    values: list[tuple[str, str]],
    *,
    currency: str = "USD",
    symbol: str = "AAPL",
    exchange: str = "NASDAQ",
) -> dict[str, object]:
    return {
        "meta": {
            "symbol": symbol,
            "interval": "1day",
            "currency": currency,
            "exchange": exchange,
        },
        "values": [{"datetime": day, "close": close} for day, close in values],
        "status": "ok",
    }


def test_twelvedata_satisfies_price_provider_protocol() -> None:
    provider: PriceProvider = _twelvedata(lambda r: httpx.Response(200, json=_td_body([])))
    assert provider.name == "twelvedata"


def test_twelvedata_fetches_asc_unadjusted_bars_with_auth_header() -> None:
    seen: list[httpx.Request] = []
    # _NOW is 2026-06-10 12:00 UTC (08:00 EDT): US session on 2026-06-10 has NOT closed.
    body = _td_body(
        [
            ("2026-06-10", "210.0000"),
            ("2026-06-08", "200.12345"),
            ("2026-06-09", "205.5000"),
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=body)

    result = _twelvedata(handler, api_key="td-secret-key").fetch_history("NASDAQ:AAPL")

    assert len(seen) == 1
    req = seen[0]
    assert req.url.path == "/time_series"
    assert req.url.params["symbol"] == "AAPL"
    assert req.url.params["exchange"] == "NASDAQ"
    assert req.url.params["interval"] == "1day"
    assert req.url.params["adjust"] == "none"
    assert req.url.params["outputsize"] == "5000"
    assert req.url.params["order"] == "ASC"
    assert "apikey" not in req.url.params
    assert "td-secret-key" not in str(req.url)
    assert req.headers["Authorization"] == "apikey td-secret-key"

    assert [(p.day, p.nav_micros) for p in result.points] == [
        (date(2026, 6, 8), to_micros("200.12345")),
        (date(2026, 6, 9), to_micros("205.5000")),
    ]
    assert result.splits == []
    assert result.currency == "USD"


def test_twelvedata_keeps_closed_session_bar_and_filters_start_date() -> None:
    seen: list[httpx.Request] = []
    # 2026-06-10 20:20 UTC = 16:20 EDT (after 16:15 publish time -> June 10 closed).
    closed_now = datetime(2026, 6, 10, 20, 20, tzinfo=UTC)
    body = _td_body(
        [
            ("2026-06-08", "200.00"),
            ("2026-06-09", "205.00"),
            ("2026-06-10", "210.00"),
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=body)

    result = _twelvedata(handler, now=closed_now).fetch_history(
        "NASDAQ:AAPL", start=date(2026, 6, 9)
    )

    assert seen[0].url.params["start_date"] == "2026-06-09"
    assert seen[0].url.params["outputsize"] == "5000"
    assert [p.day for p in result.points] == [date(2026, 6, 9), date(2026, 6, 10)]


@pytest.mark.parametrize(
    ("price_key", "expected_symbol", "expected_exchange", "expected_currency"),
    [
        ("NYSE:BRK.B", "BRK.B", "NYSE", "USD"),
        ("NSE:RELIANCE", "RELIANCE", "NSE", "INR"),
        ("BSE:500325", "500325", "BSE", "INR"),
    ],
)
def test_twelvedata_maps_symbol_exchange_and_currency(
    price_key: str,
    expected_symbol: str,
    expected_exchange: str | None,
    expected_currency: str,
) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            json=_td_body(
                [("2026-06-09", "123.45")],
                currency=expected_currency,
                symbol=expected_symbol,
                exchange=expected_exchange or "NYSE",
            ),
        )

    result = _twelvedata(handler).fetch_history(price_key)

    assert seen[0].url.params["symbol"] == expected_symbol
    assert seen[0].url.params.get("exchange") == expected_exchange
    assert result.currency == expected_currency


@pytest.mark.parametrize(
    "bad_key",
    [
        "INF879O01027",
        "AMFI:122639",
        "FX:USDINR",
        "INDEX:NSEI",
        "YAHOO:AAPL",
        "YAHOO:VOO",
        "YAHOO:CSPX.L",
        "YAHOO:BRK-B",
    ],
)
def test_twelvedata_rejects_unsupported_price_keys(bad_key: str) -> None:
    called = False

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal called
        called = True
        return httpx.Response(200, json={})

    with pytest.raises(UnsupportedPriceKey):
        _twelvedata(handler).fetch_history(bad_key)
    assert called is False


def test_twelvedata_per_call_api_key_override_and_missing_key() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=_td_body([("2026-06-09", "150.00")]))

    provider = _twelvedata(handler, api_key=None)
    with pytest.raises(ProviderAuthError):
        provider.fetch_history("NASDAQ:AAPL")
    assert seen == []

    result = provider.fetch_history("NASDAQ:AAPL", api_key="user-override-key")
    assert result.points[0].nav_micros == to_micros("150.00")
    assert seen[0].headers["Authorization"] == "apikey user-override-key"
    assert "user-override-key" not in str(seen[0].url)


def test_twelvedata_currency_mismatch_raises_upstream_error() -> None:
    body = _td_body([("2026-06-09", "100.00")], currency="INR")
    with pytest.raises(TransientUpstreamError) as excinfo:
        _twelvedata(lambda r: httpx.Response(200, json=body)).fetch_history("NASDAQ:AAPL")
    assert excinfo.value.category == "upstream"


def test_twelvedata_incremental_empty_range_vs_unknown_symbol() -> None:
    no_data_400 = {
        "code": 400,
        "message": "No data is available on the specified dates.",
        "status": "error",
    }
    provider_400 = _twelvedata(lambda r: httpx.Response(400, json=no_data_400))

    empty = provider_400.fetch_history("NASDAQ:AAPL", start=date(2026, 6, 9))
    assert empty.points == []
    assert empty.splits == []

    with pytest.raises(InstrumentNotFound):
        provider_400.fetch_history("NASDAQ:AAPL", start=None)

    empty_values = _twelvedata(lambda r: httpx.Response(200, json=_td_body([])))
    assert empty_values.fetch_history("NASDAQ:AAPL", start=date(2026, 6, 9)).points == []
    with pytest.raises(InstrumentNotFound):
        empty_values.fetch_history("NASDAQ:AAPL", start=None)


def test_twelvedata_401_is_provider_auth_error_and_never_leaks_secret() -> None:
    secret = "super-secret-td-key-999"
    body = {
        "code": 401,
        "message": f"**apikey** {secret} is invalid",
        "status": "error",
    }
    with pytest.raises(ProviderAuthError) as excinfo:
        _twelvedata(lambda r: httpx.Response(401, json=body), api_key=secret).fetch_history(
            "NASDAQ:AAPL"
        )
    assert excinfo.value.category == "upstream"
    assert not isinstance(excinfo.value, RateLimited)
    assert secret not in str(excinfo.value)


@pytest.mark.parametrize(
    ("status_code", "code", "message"),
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
def test_twelvedata_403_and_plan_404_are_plan_restricted_never_rate_limited(
    status_code: int, code: int, message: str
) -> None:
    body = {"code": code, "message": message, "status": "error"}
    with pytest.raises(PlanRestrictedError) as excinfo:
        _twelvedata(lambda r: httpx.Response(status_code, json=body)).fetch_history("NSE:RELIANCE")
    assert excinfo.value.category == "upstream"
    assert not isinstance(excinfo.value, RateLimited)


def test_twelvedata_429_is_rate_limited_with_retry_after() -> None:
    body = {
        "code": 429,
        "message": (
            "You have run out of API credits for the current minute. "
            "Consider switching to a higher tier plan."
        ),
        "status": "error",
    }
    provider = _twelvedata(lambda r: httpx.Response(429, json=body, headers={"Retry-After": "90"}))
    with pytest.raises(RateLimited) as excinfo:
        provider.fetch_history("NASDAQ:AAPL")
    assert excinfo.value.category == "rate_limited"
    assert excinfo.value.retry_after_s == 90.0


def test_twelvedata_5xx_and_network_errors_are_transient_upstream() -> None:
    with pytest.raises(TransientUpstreamError) as excinfo:
        _twelvedata(lambda r: httpx.Response(503)).fetch_history("NASDAQ:AAPL")
    assert excinfo.value.category == "upstream"

    def connect_fail(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    with pytest.raises(TransientUpstreamError) as net_exc:
        _twelvedata(connect_fail).fetch_history("NASDAQ:AAPL")
    assert net_exc.value.category == "network"
