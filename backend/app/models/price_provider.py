"""Per-user equity price provider configuration and encrypted API credentials.

Follows ADR-0001 (SQLite/Postgres portability) and ADR-0003 (per-user tenant isolation).
"""

from __future__ import annotations

import uuid
from typing import Literal, get_args

import sqlalchemy as sa
from sqlalchemy import Boolean, Enum, ForeignKey, Integer, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin

PriceProviderStr = Literal["yahoo", "twelvedata"]


class UserPriceProvider(Base, TimestampMixin):
    """Per-user equity price provider preference and encrypted API key."""

    __tablename__ = "user_price_providers"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "provider",
            name="uq_user_price_providers_user_provider",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    provider: Mapped[PriceProviderStr] = mapped_column(
        Enum(
            *get_args(PriceProviderStr),
            name="price_provider",
            native_enum=False,
            create_constraint=True,
            validate_strings=True,
        ),
        nullable=False,
    )
    priority: Mapped[int] = mapped_column(Integer, nullable=False)
    enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=sa.true()
    )
    api_key_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
