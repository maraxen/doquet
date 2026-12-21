"""Review Focus URL cases and corpus comparison with TypeScript isSafeUrl."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from doquet.v2.urls import is_safe_url

CORPUS_PATH = Path(__file__).resolve().parents[2] / "fixtures" / "ruling" / "url-corpus.json"

# Review Focus strings: expected booleans from TypeScript isSafeUrl.
REVIEW_FOCUS = {
    " https://x": True,
    "\u0000https://x": True,
    "java\tscript:x": False,
    "\\\\host/x": False,
    "/\\host": False,
    "HTTPS://X": True,
}

# Realistic URLs that must agree exactly with TypeScript when present in the corpus.
REALISTIC_URLS = frozenset(
    {
        # Plain hosts
        "http://x",
        "https://x",
        "http://a.b",
        "https://a.b",
        "http://localhost",
        "https://localhost",
        # :80 / :0 ports
        "http://a:80",
        "http://a:0",
        "https://a:80",
        "http://[::1]:80",
        # Dotted-quad IPv4
        "http://1.2.3.4",
        "https://1.2.3.4",
        "http://0.0.0.0",
        "http://255.255.255.255",
        # IPv6, including IPv4 tails
        "http://[::1]",
        "https://[::1]",
        "http://[::ffff:1.2.3.4]",
        "http://[1:2:3:4:5:6:1.2.3.4]",
        # Relative paths
        "/x",
        "./x",
        "../x",
        "?q",
        "#f",
        "x",
        # Non-http schemes
        "javascript:alert(1)",
        "data:x",
        "mailto:a",
        "ftp://x",
        "file:///x",
        "ws://x",
        "blob:https://x",
        # Review Focus
        *REVIEW_FOCUS,
    }
)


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


def _load_corpus() -> list[dict]:
    if not CORPUS_PATH.is_file():
        pytest.skip("url corpus fixture is absent")
    corpus = json.loads(CORPUS_PATH.read_text(encoding="utf-8"))
    assert isinstance(corpus, list) and corpus
    return corpus


def test_python_never_more_permissive_than_ts_on_corpus() -> None:
    for entry in _load_corpus():
        url = entry["url"]
        ts = entry["ts"]
        py = is_safe_url(url)
        if py:
            assert ts, f"Python accepted a URL TypeScript refuses: {url!r}"


def test_python_equals_ts_on_realistic_corpus_subset() -> None:
    corpus = _load_corpus()
    by_url = {entry["url"]: entry["ts"] for entry in corpus}
    checked = 0
    for url in sorted(REALISTIC_URLS):
        if url not in by_url:
            continue
        ts = by_url[url]
        assert is_safe_url(url) is ts, f"realistic URL disagreed: {url!r} py={is_safe_url(url)} ts={ts}"
        checked += 1
    # Review Focus strings that scripts/gen-url-corpus.ts does not emit stay covered
    # by the dedicated tests above; every realistic URL that is in the corpus
    # must match TypeScript exactly.
    assert checked > 0
    present_required = [
        "http://x",
        "http://a.b",
        "http://localhost",
        "http://a:80",
        "http://a:0",
        "http://1.2.3.4",
        "http://[::1]",
        "http://[::ffff:1.2.3.4]",
        "http://[1:2:3:4:5:6:1.2.3.4]",
        "/x",
        "./x",
        "../x",
        "?q",
        "#f",
        "x",
        "javascript:alert(1)",
        "\u0000https://x",
        "HTTP://X",
    ]
    absent = [url for url in present_required if url not in by_url]
    assert absent == [], f"realistic corpus URLs missing: {absent}"
    # Review Focus "HTTPS://X" is not emitted by scripts/gen-url-corpus.ts; the
    # dedicated test above records the TypeScript verdict.
