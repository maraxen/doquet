"""Review Focus URL cases: expected booleans from TypeScript isSafeUrl."""

from doquet.v2.urls import is_safe_url


def test_leading_space_https_is_safe() -> None:
    # isSafeUrl(" https://x") is True: leading chars <= 0x20 are stripped.
    assert is_safe_url(" https://x") is True


def test_nul_prefix_https_is_safe() -> None:
    # isSafeUrl("\u0000https://x") is True: NUL is <= 0x20 and stripped.
    assert is_safe_url("\u0000https://x") is True


def test_tab_inside_javascript_is_unsafe() -> None:
    # isSafeUrl("java\\tscript:x") is False: tab/LF/CR are removed, leaving javascript:x.
    assert is_safe_url("java\tscript:x") is False


def test_backslash_host_is_unsafe() -> None:
    # isSafeUrl("\\\\host/x") is False: mixed-slash / backslash prefixes are rejected.
    assert is_safe_url("\\\\host/x") is False


def test_slash_backslash_host_is_unsafe() -> None:
    # isSafeUrl("/\\host") is False: "/\\" prefix is rejected.
    assert is_safe_url("/\\host") is False


def test_uppercase_https_is_safe() -> None:
    # isSafeUrl("HTTPS://X") is True: scheme compare is case-insensitive.
    assert is_safe_url("HTTPS://X") is True
