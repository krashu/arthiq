"""In-memory scoped rate-limit and auth stops for market price providers."""

from __future__ import annotations

import threading
import uuid

from app.models.market_pricing import PriceErrorCategoryStr, PriceSyncTriggerStr

ENV_SCOPE = "env"

_STOPS_LOCK = threading.Lock()
_RATE_LIMITED: set[tuple[str, str]] = set()
_AUTH_STOPPED: set[tuple[str, str]] = set()


def user_credential_scope(user_id: uuid.UUID) -> str:
    """Return the credential scope tag for a tenant."""
    return f"user:{user_id}"


def clear_rate_limit_stops() -> None:
    """Clear all in-memory provider rate-limit and auth stops."""
    with _STOPS_LOCK:
        _RATE_LIMITED.clear()
        _AUTH_STOPPED.clear()


def clear_stops_for_run(trigger: PriceSyncTriggerStr, requester_user_id: uuid.UUID | None) -> None:
    """Clear scoped stops appropriate for the start of a sync run."""
    if trigger == "slot":
        with _STOPS_LOCK:
            _RATE_LIMITED.clear()
        return
    if trigger == "manual":
        with _STOPS_LOCK:
            _RATE_LIMITED.clear()
            if requester_user_id is None:
                _AUTH_STOPPED.clear()
            else:
                allowed = {ENV_SCOPE, user_credential_scope(requester_user_id)}
                _AUTH_STOPPED.difference_update(
                    {entry for entry in _AUTH_STOPPED if entry[1] in allowed}
                )


def clear_user_provider_stops(user_id: uuid.UUID) -> None:
    """Clear scoped rate-limit and auth stops belonging to ``user_id`` only."""
    target = user_credential_scope(user_id)
    with _STOPS_LOCK:
        _RATE_LIMITED.difference_update({entry for entry in _RATE_LIMITED if entry[1] == target})
        _AUTH_STOPPED.difference_update({entry for entry in _AUTH_STOPPED if entry[1] == target})


def mark_rate_limited(provider: str, scope: str) -> None:
    with _STOPS_LOCK:
        _RATE_LIMITED.add((provider, scope))


def mark_auth_stopped(provider: str, scope: str) -> None:
    with _STOPS_LOCK:
        _AUTH_STOPPED.add((provider, scope))


def blocked_category(provider: str, scope: str) -> PriceErrorCategoryStr | None:
    """Return the stored stop error category for ``(provider, scope)``, if stopped."""
    with _STOPS_LOCK:
        if (provider, scope) in _RATE_LIMITED:
            return "rate_limited"
        if (provider, scope) in _AUTH_STOPPED:
            return "upstream"
    return None
