"""URL safety check ported from the TypeScript loader."""

from __future__ import annotations

import re

SAFE_URL_BASE = "https://doquet.invalid/"
SAFE_URL_ORIGIN = "https://doquet.invalid"

_HAS_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
_SCHEME = re.compile(r"^([A-Za-z][A-Za-z0-9+.-]*):(.*)\Z", re.DOTALL)
_HTTP_SLASHES = re.compile(r"^https?://", re.IGNORECASE)
_DEFAULT_PORTS = {"ftp": "21", "http": "80", "https": "443", "ws": "80", "wss": "443"}
_HEX = re.compile(r"^[0-9A-Fa-f]+$")


def is_safe_url(url: str) -> bool:
    """Return whether ``url`` is safe to open.

    Line-for-line port of the TypeScript ``isSafeUrl``: strip leading and
    trailing characters whose code is <= 0x20, drop tab/LF/CR anywhere, reject
    protocol-relative and mixed-slash prefixes, then accept only http(s) URLs
    or same-origin relatives of ``https://doquet.invalid/``.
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
    """Return ``(protocol, origin)`` or ``None`` when the URL constructor would throw."""
    match = _SCHEME.match(cleaned)
    if match is None:
        return _parse_relative(cleaned, base)
    scheme = match.group(1).lower()
    rest = match.group(2)
    if scheme in ("http", "https", "ws", "wss", "ftp"):
        return _parse_special(scheme, rest, base)
    if scheme == "file":
        return ("file:", "null")
    return (f"{scheme}:", "null")


def _parse_relative(cleaned: str, base: str) -> tuple[str, str] | None:
    del cleaned, base
    # Non-scheme strings resolve against the dummy https base.
    return ("https:", SAFE_URL_ORIGIN)


def _parse_special(scheme: str, rest: str, base: str | None) -> tuple[str, str] | None:
    protocol = f"{scheme}:"
    slash_prefix = len(rest) >= 2 and rest[0] in "/\\" and rest[1] in "/\\"
    if slash_prefix:
        return _parse_authority(protocol, scheme, rest[2:])
    if base is not None:
        base_match = _SCHEME.match(base)
        if base_match is not None and base_match.group(1).lower() == scheme:
            # Same special scheme as the base and no authority: resolve as a relative URL.
            return (protocol, SAFE_URL_ORIGIN if scheme == "https" else f"{scheme}://doquet.invalid")
    # Special authority ignore slashes: parse the remainder as a host.
    stripped = rest.lstrip("/\\")
    return _parse_authority(protocol, scheme, stripped)


def _parse_authority(protocol: str, scheme: str, rest: str) -> tuple[str, str] | None:
    authority, _path = _split_authority(rest)
    if authority == "":
        return None
    hostport = authority
    if "@" in hostport:
        userinfo, hostport = hostport.rsplit("@", 1)
        if userinfo == "" or hostport == "":
            return None
    hostname, port = _split_host_port(hostport)
    if hostname is None:
        return None
    if hostname.startswith("["):
        if not _valid_ipv6(hostname):
            return None
    else:
        if hostname == "" or any(ord(ch) <= 0x20 or ch in " <>\"{}|\\^`#" for ch in hostname):
            return None
        ipv4 = _parse_ipv4(hostname)
        if ipv4 is False:
            return None
        if ipv4 is True:
            hostname = _format_ipv4(hostname)
        else:
            hostname = hostname.lower()
    if port is not None:
        if port == "":
            port = None
        elif not port.isdigit() or int(port) > 65535:
            return None
        elif port == _DEFAULT_PORTS.get(scheme):
            port = None
        else:
            port = str(int(port))
    host = hostname if port is None else f"{hostname}:{port}"
    origin = "null" if scheme == "file" else f"{protocol}//{host}"
    return (protocol, origin)


def _split_authority(rest: str) -> tuple[str, str]:
    for index, char in enumerate(rest):
        if char in "/?#\\":
            return rest[:index], rest[index:]
    return rest, ""


def _split_host_port(hostport: str) -> tuple[str | None, str | None]:
    if hostport.startswith("["):
        end = hostport.find("]")
        if end < 0:
            return None, None
        hostname = hostport[: end + 1]
        remainder = hostport[end + 1 :]
        if remainder == "":
            return hostname, None
        if remainder.startswith(":"):
            return hostname, remainder[1:]
        return None, None
    if hostport.count(":") == 1:
        hostname, port = hostport.split(":", 1)
        return hostname, port
    if ":" in hostport:
        return None, None
    return hostport, None


def _valid_ipv6(hostname: str) -> bool:
    if not (hostname.startswith("[") and hostname.endswith("]")):
        return False
    inner = hostname[1:-1]
    if inner == "" or "%" in inner:
        return False
    if inner.count("::") > 1:
        return False
    parts = inner.split(":")
    if inner.startswith("::"):
        parts = parts[1:]
    if inner.endswith("::") and not inner.endswith(":::"):
        parts = parts[:-1]
    hex_parts = [part for part in parts if part != ""]
    if len(hex_parts) > 8:
        return False
    for part in hex_parts:
        if "." in part:
            return False
        if not _HEX.match(part) or len(part) > 4:
            return False
    if "::" not in inner and len(hex_parts) != 8:
        return False
    return True


def _parse_ipv4(hostname: str) -> bool | None:
    """True if hostname is a valid IPv4 address, False if IPv4-like but invalid, else None."""
    parts = hostname.split(".")
    if parts and parts[-1] == "":
        parts = parts[:-1]
    if not parts or not all(_is_ipv4_number(part) for part in parts):
        return None
    if len(parts) > 4:
        return False
    numbers: list[int] = []
    for part in parts:
        value = _ipv4_number(part)
        if value is None:
            return False
        numbers.append(value)
    if any(number > 255 for number in numbers[:-1]):
        return False
    last = numbers[-1]
    limit = 256 ** (5 - len(numbers))
    if last >= limit:
        return False
    return True


def _is_ipv4_number(part: str) -> bool:
    if part == "":
        return False
    if part.lower().startswith("0x"):
        body = part[2:]
        return body == "" or _HEX.match(body) is not None
    return part.isdigit()


def _ipv4_number(part: str) -> int | None:
    if part.lower().startswith("0x"):
        body = part[2:] or "0"
        try:
            return int(body, 16)
        except ValueError:
            return None
    if part.startswith("0") and len(part) > 1 and part.isdigit():
        try:
            return int(part, 8)
        except ValueError:
            return None
    if part.isdigit():
        return int(part, 10)
    return None


def _format_ipv4(hostname: str) -> str:
    parts = hostname.split(".")
    if parts and parts[-1] == "":
        parts = parts[:-1]
    numbers = [_ipv4_number(part) or 0 for part in parts]
    while len(numbers) < 4:
        last = numbers.pop()
        numbers.extend([0] * (4 - len(numbers) - 1))
        numbers.append(last)
        break
    # Rebuild from the WHATWG IPv4 parser: last part fills remaining bytes.
    values = [_ipv4_number(part) or 0 for part in parts]
    addr = 0
    if len(values) == 1:
        addr = values[0]
    else:
        for value in values[:-1]:
            addr = (addr << 8) + value
        addr = (addr << (8 * (5 - len(values)))) + values[-1]
    return ".".join(str((addr >> shift) & 255) for shift in (24, 16, 8, 0))
