"""
Headless CI installer for `vgamepad` on Windows runners.

`vgamepad` only ships an sdist on PyPI whose `setup.py` launches the interactive
ViGEmBus GUI installer on Windows. Even `pip download --no-deps` executes
`setup.py` during PEP 517 metadata preparation, hanging headless GitHub Actions
runners indefinitely.

This script bypasses `pip` entirely for downloading by querying PyPI's JSON API
with `urllib.request`, verifies the sdist SHA-256 digest, replaces `setup.py`
with a clean setuptools manifest (preserving all Python modules and bundled
`ViGEmClient.dll` binaries while stripping the interactive ViGEmBus driver
installer), and then installs the patched package locally.
"""

import hashlib
import importlib.util
import json
import pathlib
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

PYPI_JSON_URL = "https://pypi.org/pypi/vgamepad/json"


def fetch_sdist_metadata() -> tuple[str, str, str, str]:
    req = urllib.request.Request(
        PYPI_JSON_URL,
        headers={"User-Agent": "RetroDock-XR-CI/1.0"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        payload = json.loads(resp.read().decode("utf-8"))

    version = str(payload["info"]["version"])
    for item in payload.get("urls", []):
        if item.get("packagetype") == "sdist":
            return (
                version,
                str(item["filename"]),
                str(item["url"]),
                str(item.get("digests", {}).get("sha256", "")),
            )
    raise RuntimeError("No sdist found for vgamepad on PyPI.")


def download_and_verify(url: str, dest: pathlib.Path, expected_sha256: str) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "RetroDock-XR-CI/1.0"})
    hasher = hashlib.sha256()
    with urllib.request.urlopen(req, timeout=60) as resp, dest.open("wb") as out:
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            hasher.update(chunk)
            out.write(chunk)

    actual = hasher.hexdigest()
    if expected_sha256 and actual.lower() != expected_sha256.lower():
        raise RuntimeError(
            f"SHA-256 mismatch for {dest.name}: expected {expected_sha256}, got {actual}"
        )


def main() -> None:
    version, filename, url, expected_sha256 = fetch_sdist_metadata()
    print(f"Downloading vgamepad {version} sdist directly from PyPI ({filename})...")

    with tempfile.TemporaryDirectory(prefix="vgamepad_ci_") as tmp:
        tmp_path = pathlib.Path(tmp)
        archive_path = tmp_path / filename
        src_dir = tmp_path / "src"
        src_dir.mkdir()

        download_and_verify(url, archive_path, expected_sha256)

        if archive_path.suffix == ".zip":
            with zipfile.ZipFile(archive_path, "r") as zf:
                zf.extractall(src_dir)
        else:
            with tarfile.open(archive_path, "r:*") as tf:
                tf.extractall(src_dir)

        roots = [p for p in src_dir.iterdir() if p.is_dir()]
        if not roots:
            raise RuntimeError("Extracted vgamepad archive has no root directory.")
        pkg_root = roots[0]

        vg_dir = pkg_root / "vgamepad"
        if not vg_dir.is_dir():
            raise RuntimeError(f"Expected 'vgamepad/' package directory inside {pkg_root}")

        data_files = []
        for item in vg_dir.rglob("*"):
            if item.is_file() and item.suffix != ".py":
                rel = item.relative_to(vg_dir).as_posix()
                # Skip bundled interactive ViGEmBus driver installers; keep ViGEmClient.dll
                if not rel.startswith("win/vigem/install/"):
                    data_files.append(rel)

        # Remove upstream pyproject.toml / MANIFEST.in so pip only evaluates our clean setup.py
        for fname in ("pyproject.toml", "MANIFEST.in"):
            candidate = pkg_root / fname
            if candidate.exists():
                candidate.unlink()

        clean_setup = (
            "from setuptools import setup, find_packages\n"
            "setup(\n"
            "    name='vgamepad',\n"
            f"    version={version!r},\n"
            "    packages=find_packages(),\n"
            f"    package_data={{'vgamepad': {data_files!r}}},\n"
            "    include_package_data=False,\n"
            ")\n"
        )
        (pkg_root / "setup.py").write_text(clean_setup, encoding="utf-8")

        subprocess.check_call(
            [
                sys.executable,
                "-m",
                "pip",
                "install",
                "--no-deps",
                "--no-build-isolation",
                str(pkg_root),
            ]
        )

    spec = importlib.util.find_spec("vgamepad")
    if not spec or not spec.origin:
        raise RuntimeError("vgamepad installation verification failed.")

    installed_dir = pathlib.Path(spec.origin).parent
    dlls = list(installed_dir.rglob("ViGEmClient.dll"))
    print(f"vgamepad {version} installed cleanly at: {installed_dir}")
    print("Bundled ViGEmClient.dll:", [str(d) for d in dlls])
    if not dlls:
        raise RuntimeError("ViGEmClient.dll was not found in installed vgamepad package.")


if __name__ == "__main__":
    main()
