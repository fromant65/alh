#!/usr/bin/env python3
"""Refresh core/catalog/go.catalog.json from the public OpenCode Go catalog.

Usage: python3 scripts/refresh-catalog.py [--check]

Exit codes: 0 refreshed or unchanged, 1 fetch/parse failure.
"""
import datetime
import json
import pathlib
import sys
import urllib.request

URL = "https://opencode.ai/inference/go/v1/models"
USER_AGENT = "local-harness/0.1 (+refresh-catalog)"
TARGET = pathlib.Path(__file__).resolve().parent.parent / "core/catalog/go.catalog.json"


def fetch():
    request = urllib.request.Request(URL, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def main() -> int:
    try:
        raw = fetch()
    except Exception as exc:  # noqa: BLE001 - report and fail closed
        print(f"fetch failed: {exc}", file=sys.stderr)
        return 1
    if not isinstance(raw, dict) or not isinstance(raw.get("data"), list):
        print("unexpected catalog shape", file=sys.stderr)
        return 1

    doc = {
        "_meta": {
            "source": URL,
            "provider": "opencode-go",
            "fetched_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "note": "Pinned snapshot of the public Go catalog. Used as the known-good fallback when the live fetch fails.",
        },
        "object": raw.get("object"),
        "data": raw["data"],
    }

    if "--check" in sys.argv:
        current = json.loads(TARGET.read_text()) if TARGET.exists() else {}
        if current.get("data") == doc["data"]:
            print(f"unchanged ({len(doc['data'])} models)")
            return 0
        print(f"changed ({len(doc['data'])} models)")
        return 0

    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n")
    print(f"wrote {TARGET} ({len(doc['data'])} models)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
