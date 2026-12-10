"""Phase 10 preparation: installation-specific Desktop credentials for the company backend.

Each CSR Desktop installation receives a short-lived credential (``kind: csr-backend-credential``) from the
licensing service at activation and on every successful 72 h verification. It is a SIGNED token, not a shared
secret: this backend verifies it with the licensing service's PUBLIC key(s) only and checks

* the signing key id is trusted and ``env`` matches ``CSR_LICENSE_ENV`` (production never trusts development keys),
* ``backend_origin`` equals this backend's own public origin (``CSR_BACKEND_PUBLIC_ORIGIN``), so a credential issued
  for one company can never be used against another company's backend,
* ``issued_at`` / ``valid_until`` (hard offline limit = licence policy: 6 days + 1 h; suspension / revocation at the
  licensing service stops renewal, so access lapses by itself),
* the installation is not listed in ``CSR_REVOKED_INSTALLATIONS`` (immediate local cut-off by the company admin).

RSA PKCS#1 v1.5 + SHA-256 verification (RFC 8017 sec. 8.2.2) uses the standard library only (no new dependency).
Nothing is stored; the licensing service never receives business data from this backend.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import time

_DIGEST_INFO_SHA256 = bytes.fromhex('3031300d060960864801650304020105000420')
CLOCK_SKEW_S = 300
KIND = 'csr-backend-credential'


def _b64u(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + '=' * (-len(s) % 4))


def _rsa_verify(message: bytes, signature: bytes, n: int, e: int) -> bool:
    k = (n.bit_length() + 7) // 8
    if len(signature) != k:
        return False
    s = int.from_bytes(signature, 'big')
    if s >= n:
        return False
    em = pow(s, e, n).to_bytes(k, 'big')
    t = _DIGEST_INFO_SHA256 + hashlib.sha256(message).digest()
    if k < len(t) + 11:
        return False
    expected = b'\x00\x01' + b'\xff' * (k - len(t) - 3) + b'\x00' + t
    return hashlib.sha256(em).digest() == hashlib.sha256(expected).digest() and em == expected


def _settings() -> dict:
    try:
        trust = json.loads(os.getenv('CSR_LICENSE_TRUST', '') or '{}')
    except ValueError:
        trust = {}
    return {
        'trust': trust if isinstance(trust, dict) else {},
        'env': os.getenv('CSR_LICENSE_ENV', 'production').strip().lower(),
        'origin': os.getenv('CSR_BACKEND_PUBLIC_ORIGIN', '').strip().rstrip('/'),
        'revoked': {x.strip() for x in os.getenv('CSR_REVOKED_INSTALLATIONS', '').split(',') if x.strip()},
    }


def enabled() -> bool:
    s = _settings()
    return bool(s['trust'] and s['origin'])


def looks_like_credential(value: str | None) -> bool:
    v = value or ''
    return v.count('.') == 1 and len(v) > 200


def verify(token: str, now: float | None = None) -> dict | None:
    """Return the verified claims, or None (never raises; callers answer 401 without detail)."""
    s = _settings()
    if not s['trust'] or not s['origin']:
        return None
    parts = str(token or '').split('.')
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return None
    try:
        p = json.loads(_b64u(parts[0]))
        key = s['trust'].get(p.get('kid')) if isinstance(p, dict) else None
        if not key:
            return None
        if not _rsa_verify(parts[0].encode('ascii'), _b64u(parts[1]), int.from_bytes(_b64u(key['n']), 'big'),
                           int.from_bytes(_b64u(key['e']), 'big')):
            return None
    except Exception:  # noqa: BLE001 - malformed input is simply not a credential
        return None
    t = time.time() if now is None else now
    if p.get('kind') != KIND or p.get('v') != 1:
        return None
    if str(p.get('env', '')).lower() != s['env']:
        return None
    if str(p.get('backend_origin', '')).rstrip('/') != s['origin']:
        return None
    iid = p.get('installation_id')
    if not isinstance(iid, str) or not iid or iid in s['revoked']:
        return None
    try:
        if float(p['issued_at']) > t + CLOCK_SKEW_S or float(p['valid_until']) <= t:
            return None
    except (KeyError, TypeError, ValueError):
        return None
    return p
