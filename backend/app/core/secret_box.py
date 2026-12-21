"""Encrypted secret store for per-user price provider API keys at rest.

Uses Fernet symmetric encryption (AES-128-CBC + HMAC-SHA256).

Key resolution:
* When ``PRICE_CREDENTIALS_KEY`` is configured, it is used directly (validated
  eagerly in :class:`app.core.config.Settings`).
* When ``PRICE_CREDENTIALS_KEY`` is unset, a Fernet key is derived from
  ``Settings.jwt_secret`` via HKDF-SHA256 with explicit domain separation
  (``info=b"fin-tracker:price-credentials:v1"``), and a warning is logged
  noting that rotating ``JWT_SECRET`` without ``PRICE_CREDENTIALS_KEY`` makes
  stored keys unreadable.

Plaintext keys, tokens, and derived key material are never logged.
"""

from __future__ import annotations

import base64
import hashlib
import threading
from dataclasses import dataclass

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.core.config import _DEV_JWT_SECRET, Settings, get_settings
from app.core.log_config import get_logger

logger = get_logger(__name__)

_HKDF_INFO = b"fin-tracker:price-credentials:v1"
_WARN_LOCK = threading.Lock()
_WARNED_FALLBACK_DIGESTS: set[tuple[bytes, bool]] = set()


@dataclass(frozen=True, slots=True)
class DecryptResult:
    """Outcome of decrypting a stored secret token.

    When decryption succeeds, ``plaintext`` holds the decrypted value and
    ``needs_reentry`` is ``False``. On ``InvalidToken`` or malformed input,
    ``plaintext`` is ``None`` and ``needs_reentry`` is ``True`` so callers can
    prompt the user to re-enter their key instead of crashing.
    """

    plaintext: str | None
    needs_reentry: bool


def _derive_fernet_key(jwt_secret: str) -> bytes:
    """Derive a URL-safe base64 32-byte Fernet key from ``jwt_secret``."""
    raw = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=None,
        info=_HKDF_INFO,
    ).derive(jwt_secret.encode("utf-8"))
    return base64.urlsafe_b64encode(raw)


def _resolve_fernet(settings: Settings | None) -> Fernet:
    cfg = settings if settings is not None else get_settings()
    if cfg.price_credentials_key is not None:
        return Fernet(cfg.price_credentials_key.encode("ascii"))

    using_dev_secret = cfg.jwt_secret == _DEV_JWT_SECRET
    digest = hashlib.sha256(cfg.jwt_secret.encode("utf-8")).digest()
    should_warn = False
    with _WARN_LOCK:
        cache_key = (digest, using_dev_secret)
        if cache_key not in _WARNED_FALLBACK_DIGESTS:
            _WARNED_FALLBACK_DIGESTS.add(cache_key)
            should_warn = True
    if should_warn:
        logger.warning(
            "price_credentials_key_unset",
            using_dev_jwt_secret=using_dev_secret,
            detail=(
                "PRICE_CREDENTIALS_KEY is unset; deriving encryption key from JWT_SECRET. "
                "Rotating JWT_SECRET without setting PRICE_CREDENTIALS_KEY will make stored "
                "price provider keys unreadable."
                + (
                    " Currently using the local dev placeholder JWT_SECRET."
                    if using_dev_secret
                    else ""
                )
            ),
        )
    return Fernet(_derive_fernet_key(cfg.jwt_secret))


def encrypt_secret(plaintext: str, *, settings: Settings | None = None) -> str:
    """Encrypt ``plaintext`` into an ASCII Fernet token."""
    fernet = _resolve_fernet(settings)
    return fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")


def decrypt_secret(token: str, *, settings: Settings | None = None) -> DecryptResult:
    """Decrypt a stored Fernet ``token``, returning ``needs_reentry=True`` on failure."""
    fernet = _resolve_fernet(settings)
    try:
        raw = fernet.decrypt(token.encode("ascii"))
        return DecryptResult(plaintext=raw.decode("utf-8"), needs_reentry=False)
    except (InvalidToken, ValueError):
        logger.warning("secret_decryption_failed", reason="invalid_token")
        return DecryptResult(plaintext=None, needs_reentry=True)
