"""Download and SHA-256 verify pretrained Kraken OCR models from Zenodo.

Usage:
    python download_models.py          # Downloads & verifies arabic_best.mlmodel
    python download_models.py --all    # Also handles optional models (all_arabic_scripts, latin_best)
"""

from __future__ import annotations

import argparse
import hashlib
import sys
import urllib.request
from pathlib import Path

MODELS_DIR = Path(__file__).resolve().parent / "models"

PRIMARY_MODELS: dict[str, dict[str, str | None]] = {
    "arabic_best.mlmodel": {
        "url": "https://zenodo.org/records/7050296/files/arabic_best.mlmodel?download=1",
        "sha256": "673064a58bde5bb0d5dbbe72c9e4c14cfba97065e8145ea982d64576fe7f89e1",
    },
}

OPTIONAL_MODELS: dict[str, dict[str, str | None]] = {
    "all_arabic_scripts.mlmodel": {
        "url": "https://zenodo.org/records/7050270/files/all_arabic_scripts.mlmodel?download=1",
        "sha256": None,
    },
    "latin_best.mlmodel": {
        "url": None,
        "sha256": None,
    },
}


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower()


def download(name: str, url: str | None, expected_sha256: str | None, allow_unpinned: bool = False) -> bool:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    dest = MODELS_DIR / name
    expected = expected_sha256.lower() if expected_sha256 else None

    if dest.is_file() and dest.stat().st_size > 1_000_000:
        actual = compute_sha256(dest)
        if expected:
            if actual == expected:
                print(f"SKIP {name} (verified sha256={actual[:16]}..., {dest.stat().st_size} bytes)")
                return True
            print(f"ERROR {name} existing file failed SHA-256 check (got {actual}, expected {expected})", file=sys.stderr)
            return False
        print(f"SKIP {name} (already exists, unpinned sha256={actual}, {dest.stat().st_size} bytes)")
        return True

    if not url:
        print(f"SKIP {name} (no pinned download URL configured; place manually under {MODELS_DIR} or install via `kraken get`)")
        return True

    if not expected and not allow_unpinned:
        print(
            f"SKIP {name} (no pinned SHA-256 configured; re-run with --allow-unpinned to download and inspect its hash)",
            file=sys.stderr,
        )
        return True

    tmp = dest.with_suffix(".part")
    print(f"DOWNLOADING {name} from {url} ...")
    req = urllib.request.Request(url, headers={"User-Agent": "BaitAlHikamh-OCR/0.2"})
    hasher = hashlib.sha256()
    try:
        with urllib.request.urlopen(req, timeout=120) as resp, open(tmp, "wb") as out:
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                out.write(chunk)
                hasher.update(chunk)
        actual = hasher.hexdigest().lower()
        if expected and actual != expected:
            print(
                f"ERROR {name} SHA-256 mismatch (got {actual}, expected {expected}); aborting",
                file=sys.stderr,
            )
            return False
        tmp.replace(dest)
        status = f"verified sha256={actual[:16]}..." if expected else f"unpinned sha256={actual}"
        print(f"OK {name} ({status}, {dest.stat().st_size} bytes)")
        return True
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Download and verify Kraken OCR models.")
    parser.add_argument("--all", action="store_true", help="Include optional models (all_arabic_scripts, latin_best).")
    parser.add_argument(
        "--allow-unpinned",
        action="store_true",
        help="Allow downloading optional models whose SHA-256 is not yet pinned.",
    )
    args = parser.parse_args(argv)

    targets = dict(PRIMARY_MODELS)
    if args.all:
        targets.update(OPTIONAL_MODELS)

    ok = True
    for name, meta in targets.items():
        if not download(name, meta.get("url"), meta.get("sha256"), allow_unpinned=args.allow_unpinned):
            ok = False
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
