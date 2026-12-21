"""Tests for :mod:`app.core.secret_box`."""

from __future__ import annotations

import base64

import pytest
import structlog
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.core import secret_box
from app.core.config import _DEV_JWT_SECRET, Settings
from app.core.secret_box import DecryptResult, decrypt_secret, encrypt_secret

_VALID_CORS = "http://localhost:3000"


def _settings(**kwargs: object) -> Settings:
    return Settings(_env_file=None, cors_allowed_origins=_VALID_CORS, **kwargs)


def test_round_trip_with_explicit_price_credentials_key() -> None:
    key = Fernet.generate_key().decode("ascii")
    s = _settings(price_credentials_key=key)

    with structlog.testing.capture_logs() as logs:
        token = encrypt_secret("td-live-secret-key", settings=s)
        result = decrypt_secret(token, settings=s)

    assert token != "td-live-secret-key"
    assert result == DecryptResult(plaintext="td-live-secret-key", needs_reentry=False)
    assert [entry for entry in logs if entry.get("log_level") == "warning"] == []


def test_fallback_derives_from_jwt_secret_and_logs_warning(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(secret_box, "_WARNED_FALLBACK_DIGESTS", set())
    s_dev = _settings(price_credentials_key=None, jwt_secret=_DEV_JWT_SECRET)

    with structlog.testing.capture_logs() as logs:
        token = encrypt_secret("my-api-key", settings=s_dev)
        result = decrypt_secret(token, settings=s_dev)
        result_again = decrypt_secret(token, settings=s_dev)

    assert result == DecryptResult(plaintext="my-api-key", needs_reentry=False)
    assert result_again == DecryptResult(plaintext="my-api-key", needs_reentry=False)
    warnings = [entry for entry in logs if entry.get("event") == "price_credentials_key_unset"]
    assert len(warnings) == 1
    assert warnings[0]["using_dev_jwt_secret"] is True
    assert "JWT_SECRET" in str(warnings[0]["detail"])
    assert "PRICE_CREDENTIALS_KEY" in str(warnings[0]["detail"])

    s_custom = _settings(price_credentials_key=None, jwt_secret="custom-prod-jwt-secret-value")
    with structlog.testing.capture_logs() as custom_logs:
        token2 = encrypt_secret("my-api-key-2", settings=s_custom)
        result2 = decrypt_secret(token2, settings=s_custom)

    assert result2 == DecryptResult(plaintext="my-api-key-2", needs_reentry=False)
    custom_warnings = [
        entry for entry in custom_logs if entry.get("event") == "price_credentials_key_unset"
    ]
    assert len(custom_warnings) == 1
    assert custom_warnings[0]["using_dev_jwt_secret"] is False


def test_hkdf_uses_expected_domain_separation() -> None:
    secret = "some-jwt-secret"
    s = _settings(price_credentials_key=None, jwt_secret=secret)
    token = encrypt_secret("hello-world", settings=s)

    expected_key = base64.urlsafe_b64encode(
        HKDF(
            algorithm=hashes.SHA256(),
            length=32,
            salt=None,
            info=b"fin-tracker:price-credentials:v1",
        ).derive(secret.encode("utf-8"))
    )
    assert Fernet(expected_key).decrypt(token.encode("ascii")) == b"hello-world"


def test_decrypt_returns_needs_reentry_on_key_rotation() -> None:
    s1 = _settings(price_credentials_key=Fernet.generate_key().decode("ascii"))
    s2 = _settings(price_credentials_key=Fernet.generate_key().decode("ascii"))
    token = encrypt_secret("api-key-v1", settings=s1)

    assert decrypt_secret(token, settings=s2) == DecryptResult(plaintext=None, needs_reentry=True)

    # Same for JWT_SECRET rotation when PRICE_CREDENTIALS_KEY is unset.
    s_jwt_old = _settings(price_credentials_key=None, jwt_secret="old-jwt-secret")
    s_jwt_new = _settings(price_credentials_key=None, jwt_secret="new-jwt-secret")
    jwt_token = encrypt_secret("api-key-jwt", settings=s_jwt_old)
    assert decrypt_secret(jwt_token, settings=s_jwt_new) == DecryptResult(
        plaintext=None, needs_reentry=True
    )


@pytest.mark.parametrize(
    "bad_token",
    ["", "not-a-fernet-token", "gAAAAABbadtoken", "héllo-non-ascii"],
)
def test_decrypt_returns_needs_reentry_on_malformed_token(bad_token: str) -> None:
    s = _settings(price_credentials_key=Fernet.generate_key().decode("ascii"))
    result = decrypt_secret(bad_token, settings=s)
    assert result == DecryptResult(plaintext=None, needs_reentry=True)


def test_never_logs_plaintext_tokens_or_secrets() -> None:
    plaintext = "super-secret-twelvedata-key-9999"
    jwt_secret = "super-secret-jwt-value-8888"
    s = _settings(price_credentials_key=None, jwt_secret=jwt_secret)

    with structlog.testing.capture_logs() as logs:
        token = encrypt_secret(plaintext, settings=s)
        decrypt_secret(token, settings=s)
        decrypt_secret("corrupt-token", settings=s)

    serialized = repr(logs)
    assert plaintext not in serialized
    assert jwt_secret not in serialized
    assert token not in serialized
