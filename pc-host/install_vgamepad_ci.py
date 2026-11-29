"""
Headless CI installer for `vgamepad` on Windows runners.

`vgamepad` only ships an sdist on PyPI whose `setup.py` launches the interactive
ViGEmBus GUI installer on Windows, causing headless GitHub Actions runners to
hang indefinitely at "Preparing metadata (pyproject.toml)".

This helper downloads the `vgamepad` sdist without executing `setup.py`, replaces
`setup.py` with a clean setuptools definition that preserves all Python modules
and bundled `ViGEmClient.dll` binaries (without running any kernel driver GUI
installer), installs it cleanly into the active Python environment, and verifies
that `ViGEmClient.dll` is present for PyInstaller (`--collect-all vgamepad`).
"""

import glob
import importlib.util
import pathlib
import re
import subprocess
import sys
import tarfile
import tempfile
import zipfile


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="vgamepad_ci_") as tmp:
        tmp_path = pathlib.Path(tmp)
        dl_dir = tmp_path / "dl"
        src_dir = tmp_path / "src"
        dl_dir.mkdir()
        src_dir.mkdir()

        subprocess.check_call(
            [
                sys.executable,
                "-m",
                "pip",
                "download",
                "--no-deps",
                "--no-binary",
                ":all:",
                "vgamepad",
                "-d",
                str(dl_dir),
            ]
        )

        archives = sorted(glob.glob(str(dl_dir / "vgamepad-*")))
        if not archives:
            raise RuntimeError("Failed to download vgamepad source archive.")
        archive_path = pathlib.Path(archives[0])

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

        version = "0.2.0"
        pkg_info = pkg_root / "PKG-INFO"
        if pkg_info.exists():
            match = re.search(
                r"^Version:\s*(.+)$",
                pkg_info.read_text(encoding="utf-8", errors="ignore"),
                re.MULTILINE,
            )
            if match:
                version = match.group(1).strip()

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

        manifest = pkg_root / "MANIFEST.in"
        if manifest.exists():
            manifest.unlink()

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
