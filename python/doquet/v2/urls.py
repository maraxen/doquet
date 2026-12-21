"""URL safety check ported from the TypeScript loader."""

from __future__ import annotations

import ipaddress
import re

SAFE_URL_BASE = "https://doquet.invalid/"
SAFE_URL_ORIGIN = "https://doquet.invalid"

_HAS_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
_SCHEME = re.compile(r"^([A-Za-z][A-Za-z0-9+.-]*):(.*)\Z", re.DOTALL)
_HTTP_SLASHES = re.compile(r"^https?://", re.IGNORECASE)
_LABEL = re.compile(r"^[A-Za-z0-9-]+$")
_DIGITS = re.compile(r"^[0-9]+$")
_PORT = re.compile(r"^[0-9]{1,5}$")
_DOTTED_QUAD_PART = re.compile(r"^(0|[1-9][0-9]{0,2})$")


def is_safe_url(url: str) -> bool:
    """Return whether ``url`` is safe to open.

    Line-for-line port of the TypeScript ``isSafeUrl``: strip leading and
    trailing characters whose code is <= 0x20, drop tab/LF/CR anywhere, reject
    protocol-relative and mixed-slash prefixes, then accept only http(s) URLs
    or same-origin relatives of ``https://doquet.invalid/``.

    The page's TypeScript loader is what enforces link safety. This function is
    a producer-side pre-check: it never accepts a URL that TypeScript
    ``isSafeUrl`` refuses. On unusual http(s) authorities it may be stricter
    than TypeScript.
    """
    if not isinstance(url, str):
        return False
    start = 0
    end = len(url)
    while start < end and ord(url[start]) <= 0x20:
        start += 1
    while end > start and ord(url[end - 1]) <= 0x20:
        end -= 1
    cleaned = url[start:end].replace("\t", "").replace("\n", "").replace("\r", "")
    if (
        cleaned.startswith("//")
        or cleaned.startswith("\\\\")
        or cleaned.startswith("/\\")
        or cleaned.startswith("\\/")
    ):
        return False
    parsed = _parse_url(cleaned, SAFE_URL_BASE)
    if parsed is None:
        return False
    protocol, origin = parsed
    if protocol != "https:" and protocol != "http:":
        return False
    has_scheme = _HAS_SCHEME.match(cleaned) is not None
    if has_scheme:
        return _HTTP_SLASHES.match(cleaned) is not None
    return origin == SAFE_URL_ORIGIN


def _parse_url(cleaned: str, base: str) -> tuple[str, str] | None:
    """Return ``(protocol, origin)`` or ``None`` when the URL would be refused."""
    match = _SCHEME.match(cleaned)
    if match is None:
        return _parse_relative(cleaned, base)
    scheme = match.group(1).lower()
    rest = match.group(2)
    if scheme in ("http", "https") and rest.startswith("//"):
        return _parse_conservative_http(scheme, rest[2:])
    # Non-http schemes, and http(s) without ``://``, cannot pass is_safe_url.
    # Relative http(s) forms resolve against the dummy https base in TypeScript;
    # the hasScheme check still rejects them, so a dummy origin is enough.
    if scheme in ("http", "https", "ws", "wss", "ftp", "file"):
        return (f"{scheme}:", "null")
    return (f"{scheme}:", "null")


def _parse_relative(cleaned: str, base: str) -> tuple[str, str] | None:
    del cleaned, base
    # Non-scheme strings resolve against the dummy https base.
    return ("https:", SAFE_URL_ORIGIN)


def _parse_conservative_http(scheme: str, rest: str) -> tuple[str, str] | None:
    """Accept only a conservative ASCII authority; refuse userinfo and empty hosts."""
    authority = _authority_of(rest)
    if authority == "" or "@" in authority or not authority.isascii():
        return None
    if authority.startswith("["):
        host, port = _split_bracket_host_port(authority)
        if host is None or not _valid_bracket_ipv6(host):
            return None
    else:
        host, port = _split_reg_host_port(authority)
        if host is None or not _valid_ascii_hostname(host):
            return None
    if port is not None and not _valid_port(port):
        return None
    protocol = f"{scheme}:"
    return (protocol, f"{protocol}//{authority}")


def _authority_of(rest: str) -> str:
    for index, char in enumerate(rest):
        if char in "/?#":
            return rest[:index]
    return rest


def _split_bracket_host_port(authority: str) -> tuple[str | None, str | None]:
    end = authority.find("]")
    if end < 0:
        return None, None
    host = authority[: end + 1]
    remainder = authority[end + 1 :]
    if remainder == "":
        return host, None
    if remainder.startswith(":"):
        return host, remainder[1:]
    return None, None


def _split_reg_host_port(authority: str) -> tuple[str | None, str | None]:
    if ":" not in authority:
        return authority, None
    if authority.count(":") != 1:
        return None, None
    host, port = authority.split(":", 1)
    return host, port


def _valid_bracket_ipv6(host: str) -> bool:
    if not (host.startswith("[") and host.endswith("]") and len(host) >= 3):
        return False
    inner = host[1:-1]
    if inner == "" or "%" in inner:
        return False
    try:
        ipaddress.IPv6Address(inner)
    except ValueError:
        return False
    return True


def _valid_ascii_hostname(hostname: str) -> bool:
    if hostname.endswith("."):
        hostname = hostname[:-1]
    if hostname == "" or hostname.startswith(".") or hostname.endswith(".") or ".." in hostname:
        return False
    labels = hostname.split(".")
    for label in labels:
        if not (1 <= len(label) <= 63):
            return False
        if label[0] == "-" or label[-1] == "-":
            return False
        if _LABEL.fullmatch(label) is None:
            return False
        if label.lower().startswith("xn--"):
            return False
    last = labels[-1]
    if _DIGITS.fullmatch(last) is not None or last.lower().startswith("0x"):
        return _valid_dotted_quad(hostname)
    return True


def _valid_dotted_quad(hostname: str) -> bool:
    parts = hostname.split(".")
    if len(parts) != 4:
        return False
    for part in parts:
        if _DOTTED_QUAD_PART.fullmatch(part) is None or int(part) > 255:
            return False
    try:
        ipaddress.IPv4Address(hostname)
    except ValueError:
        return False
    return True


def _valid_port(port: str) -> bool:
    if _PORT.fullmatch(port) is None:
        return False
    return int(port) <= 65535
