"""Prepare the tiny-ava Chrome extension for loading (stdlib only).

- copies the ONNX models (tiny-ava-parisa + persian-g2p-tiny) from ../demo/assets into models/
- downloads onnxruntime-web 1.20.1 (JS + WASM) into lib/  (MV3 forbids loading code from a CDN)
- copies the optional Cilla Mini engine (voices voice1/voice2/parisa) into cilla/ when found
  (default location ../../../cilla-mini/space, or --cilla PATH; --no-cilla to skip)
- optionally zips the extension for the Chrome Web Store:  python setup_assets.py --zip

Usage:  python chrome-extension/setup_assets.py
"""

from __future__ import annotations

import argparse
import shutil
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEMO_ASSETS = HERE.parent / "demo" / "assets"
ORT_VERSION = "1.20.1"
ORT_BASE = f"https://cdn.jsdelivr.net/npm/onnxruntime-web@{ORT_VERSION}/dist/"
ORT_FILES = ["ort.wasm.min.js", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]
MODELS = {
    "g2p_encoder.onnx": DEMO_ASSETS / "g2p" / "g2p_encoder.onnx",
    "g2p_decoder.onnx": DEMO_ASSETS / "g2p" / "g2p_decoder.onnx",
    "tiny-ava-parisa.onnx": DEMO_ASSETS / "tiny-ava-parisa.onnx",
}
DEFAULT_CILLA = HERE.parent.parent.parent / "cilla-mini" / "space"
CILLA_WEB_FILES = ["persian.js", "persian_tables.js"]
CILLA_SKIP_SUFFIXES = {".md", ".ts"}
PACKAGE_EXCLUDE = {"setup_assets.py", "tests", "README.md", "dist", "__pycache__"}


def copy_models() -> None:
    out = HERE / "models"
    out.mkdir(exist_ok=True)
    for name, src in MODELS.items():
        dst = out / name
        if not src.exists():
            raise SystemExit(f"missing model: {src}")
        if not dst.exists() or dst.stat().st_size != src.stat().st_size:
            shutil.copy2(src, dst)
        print(f"  models/{name}  {dst.stat().st_size / 1e6:.1f} MB")


def fetch_ort() -> None:
    out = HERE / "lib"
    out.mkdir(exist_ok=True)
    for name in ORT_FILES:
        dst = out / name
        if dst.exists() and dst.stat().st_size > 0:
            print(f"  lib/{name}  (exists)")
            continue
        print(f"  downloading {name} ...")
        with urllib.request.urlopen(ORT_BASE + name, timeout=120) as r:
            dst.write_bytes(r.read())
        print(f"  lib/{name}  {dst.stat().st_size / 1e6:.1f} MB")


def copy_cilla(src: Path) -> None:
    model, web = src / "model", src / "web"
    if not (model / "model.safetensors").exists():
        print(f"  (skipped: no Cilla Mini model at {src})")
        return
    out = HERE / "cilla"
    jobs: list[tuple[Path, Path]] = []
    for f in ["model.safetensors", "tokenizer.json", "config.json"]:
        jobs.append((model / f, out / "model" / f))
    for v in sorted((model / "voices").glob("*.safetensors")):
        jobs.append((v, out / "model" / "voices" / v.name))
    for f in CILLA_WEB_FILES:
        jobs.append((web / f, out / "web" / f))
    vendor = web / "vendor" / "phonon-tts"
    for f in vendor.rglob("*"):
        if f.is_file() and (f.suffix not in CILLA_SKIP_SUFFIXES or f.name.startswith("LICENSE")):
            jobs.append((f, out / "web" / "vendor" / "phonon-tts" / f.relative_to(vendor)))
    total = 0
    for a, b in jobs:
        b.parent.mkdir(parents=True, exist_ok=True)
        if not b.exists() or b.stat().st_size != a.stat().st_size or b.stat().st_mtime < a.stat().st_mtime:
            shutil.copy2(a, b)
        total += b.stat().st_size
    voices = ", ".join(v.stem for v in sorted((out / "model" / "voices").glob("*.safetensors")))
    print(f"  cilla/  {len(jobs)} files, {total / 1e6:.0f} MB  (voices: {voices})")


def make_zip() -> Path:
    dist = HERE / "dist"
    dist.mkdir(exist_ok=True)
    zpath = dist / "tiny-ava-chrome.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for p in sorted(HERE.rglob("*")):
            rel = p.relative_to(HERE)
            if p.is_dir() or rel.parts[0] in PACKAGE_EXCLUDE:
                continue
            z.write(p, rel.as_posix())
    return zpath


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cilla", type=Path, default=DEFAULT_CILLA, help="Cilla Mini space folder")
    ap.add_argument("--no-cilla", action="store_true", help="do not bundle the Cilla Mini engine")
    ap.add_argument("--zip", action="store_true", help="also build dist/tiny-ava-chrome.zip")
    args = ap.parse_args()
    print("Models:")
    copy_models()
    print("ONNX Runtime Web:")
    fetch_ort()
    if not args.no_cilla:
        print("Cilla Mini engine:")
        copy_cilla(args.cilla.resolve())
    if args.zip:
        print("Package:", make_zip())
    print("\nDone. chrome://extensions -> Developer mode -> Load unpacked ->", HERE)


if __name__ == "__main__":
    main()
