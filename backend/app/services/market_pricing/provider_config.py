"""Per-user equity price provider configuration and credential resolution."""

from __future__ import annotations

import uuid

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.secret_box import decrypt_secret, encrypt_secret
from app.models import Instrument, MarketInstrument, User, UserPriceProvider
from app.models.price_provider import PriceProviderStr
from app.schemas.prices import (
    PriceProviderConfigRead,
    PriceProvidersRead,
    PriceProvidersUpdate,
)
from app.services.auth_service import can_manage_credentials

from .stops import clear_user_provider_stops
from .symbols import UnsupportedPriceKey, price_key_for, resolve_price_key

KNOWN_EQUITY_PROVIDERS: tuple[PriceProviderStr, ...] = ("yahoo", "twelvedata")
_PROVIDER_BY_NAME: dict[str, PriceProviderStr] = {
    provider: provider for provider in KNOWN_EQUITY_PROVIDERS
}


class ProviderConfigForbiddenError(Exception):
    """Caller is not allowed to manage price provider credentials."""


class ProviderConfigValidationError(ValueError):
    """Invalid provider configuration payload (maps to HTTP 422 without secret echo)."""


def mask_api_key(plaintext: str) -> str:
    """Mask an API key to ``****abcd`` (or ``****`` for short keys)."""
    stripped = plaintext.strip()
    if len(stripped) <= 4:
        return "****"
    return f"****{stripped[-4:]}"


def _default_provider_items(cfg: Settings) -> list[PriceProviderConfigRead]:
    has_system_key = cfg.twelve_data_api_key is not None
    ordered: list[PriceProviderStr] = []
    for raw in cfg.equity_providers:
        mapped = _PROVIDER_BY_NAME.get(raw)
        if mapped is not None and mapped not in ordered:
            ordered.append(mapped)
    for provider in KNOWN_EQUITY_PROVIDERS:
        if provider not in ordered:
            ordered.append(provider)

    items: list[PriceProviderConfigRead] = []
    for priority, provider in enumerate(ordered):
        in_env = provider in cfg.equity_providers
        enabled = in_env and (provider != "twelvedata" or has_system_key)
        items.append(
            PriceProviderConfigRead(
                provider=provider,
                priority=priority,
                enabled=enabled,
                has_api_key=False,
                api_key_hint=None,
                has_system_key=has_system_key if provider == "twelvedata" else False,
                needs_reentry=False,
            )
        )
    return items


def _read_row_item(
    row: UserPriceProvider,
    priority: int,
    *,
    cfg: Settings,
    has_system_key: bool,
) -> PriceProviderConfigRead:
    has_api_key = False
    api_key_hint: str | None = None
    needs_reentry = False
    if row.api_key_encrypted is not None:
        dec = decrypt_secret(row.api_key_encrypted, settings=cfg)
        if dec.plaintext is not None:
            has_api_key = True
            api_key_hint = mask_api_key(dec.plaintext)
        else:
            needs_reentry = dec.needs_reentry

    return PriceProviderConfigRead(
        provider=row.provider,
        priority=priority,
        enabled=row.enabled,
        has_api_key=has_api_key,
        api_key_hint=api_key_hint,
        has_system_key=has_system_key if row.provider == "twelvedata" else False,
        needs_reentry=needs_reentry,
    )


def get_user_provider_configs(
    session: Session,
    user: User,
    *,
    settings: Settings | None = None,
) -> PriceProvidersRead:
    """Return the caller's ordered equity price provider configurations."""
    cfg = settings if settings is not None else get_settings()
    can_manage = can_manage_credentials(user)
    rows = list(
        session.scalars(
            select(UserPriceProvider)
            .where(UserPriceProvider.user_id == user.id)
            .order_by(UserPriceProvider.priority.asc(), UserPriceProvider.id.asc())
        )
    )
    if not rows:
        return PriceProvidersRead(can_manage=can_manage, providers=_default_provider_items(cfg))

    has_system_key = cfg.twelve_data_api_key is not None
    items: list[PriceProviderConfigRead] = []
    seen: set[PriceProviderStr] = set()
    for idx, row in enumerate(rows):
        seen.add(row.provider)
        items.append(_read_row_item(row, idx, cfg=cfg, has_system_key=has_system_key))

    for provider in KNOWN_EQUITY_PROVIDERS:
        if provider not in seen:
            items.append(
                PriceProviderConfigRead(
                    provider=provider,
                    priority=len(items),
                    enabled=False,
                    has_api_key=False,
                    api_key_hint=None,
                    has_system_key=has_system_key if provider == "twelvedata" else False,
                    needs_reentry=False,
                )
            )
    return PriceProvidersRead(can_manage=can_manage, providers=items)


def _reset_failing_user_instruments(
    session: Session,
    user_id: uuid.UUID,
    *,
    clear_dead: bool,
) -> None:
    instruments = session.scalars(
        select(Instrument).where(
            Instrument.user_id == user_id,
            Instrument.archived_at.is_(None),
            Instrument.pricing_mode == "market",
        )
    ).all()
    equity_keys: set[str] = set()
    for inst in instruments:
        raw = price_key_for(inst)
        if raw is None:
            continue
        try:
            resolved = resolve_price_key(raw)
        except UnsupportedPriceKey:
            continue
        if resolved.asset_class == "equity" and not resolved.price_key.startswith("YAHOO:"):
            equity_keys.add(resolved.price_key)

    if not equity_keys:
        return

    failing_markets = session.scalars(
        select(MarketInstrument).where(
            MarketInstrument.price_key.in_(equity_keys),
            or_(
                MarketInstrument.last_error_category.is_not(None),
                MarketInstrument.upstream_dead.is_(True),
            ),
        )
    ).all()
    for market in failing_markets:
        market.last_attempt_for = None
        if clear_dead:
            market.upstream_dead = False
            market.not_found_count = 0


def update_user_provider_configs(
    session: Session,
    user: User,
    payload: PriceProvidersUpdate,
    *,
    settings: Settings | None = None,
) -> PriceProvidersRead:
    """Validate and persist ``user``'s ordered equity provider settings."""
    if not can_manage_credentials(user):
        raise ProviderConfigForbiddenError("demo and guest accounts cannot manage price providers")

    cfg = settings if settings is not None else get_settings()
    has_system_key = cfg.twelve_data_api_key is not None

    seen: set[PriceProviderStr] = set()
    validated_providers: list[PriceProviderStr] = []
    for item in payload.providers:
        provider = _PROVIDER_BY_NAME.get(item.provider)
        if provider is None:
            raise ProviderConfigValidationError("unsupported price provider")
        if provider in seen:
            raise ProviderConfigValidationError(f"duplicate price provider: {provider}")
        seen.add(provider)
        validated_providers.append(provider)

        if provider == "yahoo" and item.clear_api_key:
            raise ProviderConfigValidationError("yahoo does not have an api_key to clear")

        if item.api_key is not None:
            raw_key = item.api_key.get_secret_value()
            if not raw_key.strip():
                raise ProviderConfigValidationError("api_key cannot be blank")
            if len(raw_key) > 256:
                raise ProviderConfigValidationError("api_key exceeds maximum length")
            if item.clear_api_key:
                raise ProviderConfigValidationError(
                    "cannot supply api_key when clear_api_key is true"
                )
            if provider == "yahoo":
                raise ProviderConfigValidationError("yahoo does not accept an api_key")

    if not any(item.enabled for item in payload.providers):
        raise ProviderConfigValidationError("at least one price provider must be enabled")

    ordered_rows = list(
        session.scalars(
            select(UserPriceProvider)
            .where(UserPriceProvider.user_id == user.id)
            .order_by(UserPriceProvider.priority.asc(), UserPriceProvider.id.asc())
        )
    )
    existing_rows: dict[PriceProviderStr, UserPriceProvider] = {
        row.provider: row for row in ordered_rows
    }

    td_existing = existing_rows.get("twelvedata")
    old_plaintext: str | None = None
    old_needs_reentry = False
    old_had_encrypted = False
    if td_existing is not None and td_existing.api_key_encrypted is not None:
        old_had_encrypted = True
        dec = decrypt_secret(td_existing.api_key_encrypted, settings=cfg)
        old_plaintext = dec.plaintext
        old_needs_reentry = dec.needs_reentry

    td_item = next((i for i in payload.providers if i.provider == "twelvedata"), None)
    if td_item is not None and td_item.enabled:
        supplied_key = (
            td_item.api_key.get_secret_value().strip() if td_item.api_key is not None else None
        )
        if old_needs_reentry and not td_item.clear_api_key and supplied_key is None:
            raise ProviderConfigValidationError(
                "saved Twelve Data API key requires re-entry or clearing before enabling"
            )
        has_existing_usable = (not td_item.clear_api_key) and (old_plaintext is not None)
        if supplied_key is None and not has_existing_usable and not has_system_key:
            raise ProviderConfigValidationError(
                "twelvedata requires a saved API key or configured system API key"
            )

    final_entries: list[tuple[PriceProviderStr, bool, str | None]] = []
    for provider, item in zip(validated_providers, payload.providers, strict=True):
        old_enc = existing_rows[provider].api_key_encrypted if provider in existing_rows else None
        if item.clear_api_key:
            new_enc = None
        elif item.api_key is not None:
            new_enc = encrypt_secret(item.api_key.get_secret_value().strip(), settings=cfg)
        else:
            new_enc = old_enc
        final_entries.append((provider, item.enabled, new_enc))

    for provider in KNOWN_EQUITY_PROVIDERS:
        if provider not in seen:
            old_enc = (
                existing_rows[provider].api_key_encrypted if provider in existing_rows else None
            )
            final_entries.append((provider, False, old_enc))

    for priority, (provider, enabled, encrypted) in enumerate(final_entries):
        row = existing_rows.get(provider)
        if row is None:
            session.add(
                UserPriceProvider(
                    user_id=user.id,
                    provider=provider,
                    priority=priority,
                    enabled=enabled,
                    api_key_encrypted=encrypted,
                )
            )
        else:
            row.priority = priority
            row.enabled = enabled
            row.api_key_encrypted = encrypted

    if ordered_rows:
        old_order: list[tuple[PriceProviderStr, bool]] = [
            (row.provider, row.enabled) for row in ordered_rows
        ]
        seen_old = {row.provider for row in ordered_rows}
        for provider in KNOWN_EQUITY_PROVIDERS:
            if provider not in seen_old:
                old_order.append((provider, False))
    else:
        old_order = [(p.provider, p.enabled) for p in _default_provider_items(cfg)]
    new_order = [(provider, enabled) for provider, enabled, _ in final_entries]
    providers_changed = old_order != new_order

    key_changed = False
    if td_item is not None:
        if td_item.clear_api_key:
            key_changed = old_had_encrypted
        elif td_item.api_key is not None:
            new_plain = td_item.api_key.get_secret_value().strip()
            key_changed = old_needs_reentry or (new_plain != old_plaintext)

    if providers_changed or key_changed:
        clear_user_provider_stops(user.id)
        _reset_failing_user_instruments(session, user.id, clear_dead=providers_changed)

    session.commit()
    return get_user_provider_configs(session, user, settings=cfg)
