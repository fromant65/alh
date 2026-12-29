#!/usr/bin/env python3
"""Refresh core/catalog/go.catalog.json from the public OpenCode Go catalog.

Usage: python3 scripts/refresh-catalog.py [--check]

Exit codes: 0 refreshed or unchanged, 1 fetch/parse/IO failure.
"""
import datetime
import json
import os
import pathlib
import stat
import sys
import tempfile
import urllib.request

URL = "https://opencode.ai/inference/go/v1/models"
USER_AGENT = "alh/0.1 (+refresh-catalog)"
TARGET = pathlib.Path(__file__).resolve().parent.parent / "core/catalog/go.catalog.json"


def fetch():
    request = urllib.request.Request(URL, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def target_mode(path: pathlib.Path) -> int:
    """Preserve an existing file's mode, else apply the process umask."""
    try:
        return stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        current_umask = os.umask(0)
        os.umask(current_umask)
        return 0o666 & ~current_umask


def atomic_write_text(path: pathlib.Path, content: str) -> None:
    """Write UTF-8 text atomically in the target directory."""
    path.parent.mkdir(parents=True, exist_ok=True)
    mode = target_mode(path)
    fd, temp_name = tempfile.mkstemp(
        prefix=f".{path.name}.", suffix=".tmp", dir=path.parent
    )
    temp_path = pathlib.Path(temp_name)
    try:
        os.fchmod(fd, mode)
        try:
            handle = os.fdopen(fd, "w", encoding="utf-8")
        except Exception:
            os.close(fd)
            raise
        with handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_path, path)
    except BaseException:
        try:
            temp_path.unlink()
        except FileNotFoundError:
            pass
        raise
    try:
        dir_fd = os.open(path.parent, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(dir_fd)
    except OSError:
        pass
    finally:
        os.close(dir_fd)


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
        try:
            current = json.loads(TARGET.read_text(encoding="utf-8"))
        except FileNotFoundError:
            current = {}
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            print(f"cannot read current snapshot {TARGET}: {exc}", file=sys.stderr)
            return 1
        if not isinstance(current, dict):
            print(
                f"invalid current snapshot {TARGET}: expected a JSON object",
                file=sys.stderr,
            )
            return 1
        if current.get("data") == doc["data"]:
            print(f"unchanged ({len(doc['data'])} models)")
            return 0
        print(f"changed ({len(doc['data'])} models)")
        return 0

    content = json.dumps(doc, indent=1, ensure_ascii=False) + "\n"
    try:
        atomic_write_text(TARGET, content)
    except OSError as exc:
        print(f"write failed: {exc}", file=sys.stderr)
        return 1
    print(f"wrote {TARGET} ({len(doc['data'])} models)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
