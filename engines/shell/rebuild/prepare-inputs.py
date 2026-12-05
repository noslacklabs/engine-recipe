#!/usr/bin/env python3
"""Verify pinned E5 shell inputs and restore Buildroot's offline download cache."""
import argparse
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import tarfile
import urllib.request


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def locate(cache: pathlib.Path, relpath: str) -> pathlib.Path | None:
    direct = cache / relpath
    if direct.is_file():
        return direct
    flat = cache / pathlib.Path(relpath).name
    if flat.is_file():
        return flat
    return None


def download(url: str, dest: pathlib.Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url, timeout=120) as resp, tmp.open("wb") as out:
        shutil.copyfileobj(resp, out)
    tmp.replace(dest)


def is_build_archive(relpath: str) -> bool:
    if relpath.startswith("sources/"):
        return True
    if relpath in {
        "inputs/buildroot-2025.02.1.tar.xz",
        "inputs/cpio_2.15%2bdfsg-1ubuntu2.1_amd64.deb",
        "inputs/linux-6.12.20.tar.xz",
        "inputs/queue.h",
        "inputs/seabios.bin",
        "inputs/unzip_6.0-28ubuntu4.1_amd64.deb",
        "inputs/v86-0.5.476.tgz",
        "inputs/vgabios.bin",
    }:
        return True
    return relpath.startswith(("legal-info/sources/", "legal-info/host-sources/")) and relpath.endswith(
        (".tar.xz", ".tar.gz", ".tar.bz2", ".tgz")
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--cache", required=True)
    ap.add_argument("--work", required=True)
    args = ap.parse_args()

    repo = pathlib.Path(args.repo)
    cache = pathlib.Path(args.cache)
    work = pathlib.Path(args.work)

    upstream = json.loads((repo / "engines/shell/recipe/upstream.json").read_text(encoding="utf-8"))
    upstream_by_path = {row["path"]: row for row in upstream}

    sources_lines = (repo / "engines/shell/base/SOURCES.sha256").read_text(encoding="utf-8").splitlines()
    sources_entries: list[tuple[str, str]] = []
    for line in sources_lines:
        line = line.strip()
        if not line:
            continue
        digest, relpath = line.split(None, 1)
        sources_entries.append((digest, relpath))

    resolved: dict[str, pathlib.Path] = {}

    # 1. Verify (or fetch from pinned URL) every upstream.json entry.
    for relpath, row in upstream_by_path.items():
        path = locate(cache, relpath)
        if path is None:
            dest = cache / relpath
            print(f"[inputs] downloading {relpath} from {row['url']}")
            download(row["url"], dest)
            path = dest
        actual_size = path.stat().st_size
        if actual_size != row["bytes"]:
            raise SystemExit(f"size mismatch for {path}: got {actual_size}, expected {row['bytes']}")
        actual_sha = sha256_file(path)
        if actual_sha != row["sha256"]:
            raise SystemExit(f"SHA-256 mismatch for {path}: got {actual_sha}, expected {row['sha256']}")
        resolved[relpath] = path

    # 2. Verify every archive (and any present file) listed in SOURCES.sha256.
    for expected_sha, relpath in sources_entries:
        path = resolved.get(relpath) or locate(cache, relpath)
        if path is None:
            if is_build_archive(relpath):
                raise SystemExit(
                    f"missing required archive {relpath} (expected sha256 {expected_sha}) in {cache}"
                )
            continue
        actual_sha = sha256_file(path)
        if actual_sha != expected_sha:
            raise SystemExit(f"SHA-256 mismatch for {path}: got {actual_sha}, expected {expected_sha}")
        resolved[relpath] = path

    # 3. Cross-check v86 tarball internals and BIOS blobs inside v86 source tarball.
    v86_tgz = resolved["inputs/v86-0.5.476.tgz"]
    expected_v86_members = {
        "package/build/v86.wasm": "ae9cf3f3ce504790b51d784ead8317ce5039b4fd59d6d5e89106ba25e549294a",
        "package/build/libv86.mjs": "6027e988d9d891fadeb7799c2ad0b092c65f52dbd899e80e3a37afe068d7f2b7",
    }
    with tarfile.open(v86_tgz, "r:gz") as tf:
        for member_name, expected_sha in expected_v86_members.items():
            info = tf.getmember(member_name)
            data = tf.extractfile(info).read()
            got = sha256_bytes(data)
            if got != expected_sha:
                raise SystemExit(f"SHA-256 mismatch for {member_name} in {v86_tgz}: {got} != {expected_sha}")

    v86_src = resolved["sources/v86-9457e7a2.tar.gz"]
    with tarfile.open(v86_src, "r:gz") as tf:
        for bios_name in ("seabios.bin", "vgabios.bin"):
            expected_bytes = resolved[f"inputs/{bios_name}"].read_bytes()
            matches = [m for m in tf.getmembers() if m.isfile() and m.name.partition("/")[2] == f"bios/{bios_name}"]
            if len(matches) != 1:
                raise SystemExit(f"expected bios/{bios_name} in {v86_src}")
            got_bytes = tf.extractfile(matches[0]).read()
            if got_bytes != expected_bytes:
                raise SystemExit(f"bios/{bios_name} in {v86_src} differs from inputs/{bios_name}")

    # 4. Restore Buildroot offline download cache (BR2_DL_DIR).
    dl_dir = work / "dl"
    dl_dir.mkdir(parents=True, exist_ok=True)
    for _, relpath in sources_entries:
        m = re.match(r"^legal-info/(?:host-)?sources/([^/]+)/([^/]+)$", relpath)
        if not m or not relpath.endswith((".tar.xz", ".tar.gz", ".tar.bz2", ".tgz")):
            continue
        pkg_ver, archive = m.groups()
        pkg_match = re.match(r"^(.+?)-\d", pkg_ver)
        if not pkg_match:
            raise SystemExit(f"cannot infer Buildroot package name from {pkg_ver}")
        pkg = pkg_match.group(1)
        dest_dir = dl_dir / pkg
        dest_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(resolved[relpath], dest_dir / archive)

    for sub, src_rel, name in [
        ("musl-compat-headers", "inputs/queue.h", "queue.h"),
        ("linux", "inputs/linux-6.12.20.tar.xz", "linux-6.12.20.tar.xz"),
    ]:
        dest_dir = dl_dir / sub
        dest_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(resolved[src_rel], dest_dir / name)

    # 5. Extract host tool debs (cpio 2.15 and unzip 6.0) without root.
    tools_dir = work / "tools"
    tools_dir.mkdir(parents=True, exist_ok=True)
    for deb in ("inputs/cpio_2.15%2bdfsg-1ubuntu2.1_amd64.deb", "inputs/unzip_6.0-28ubuntu4.1_amd64.deb"):
        subprocess.run(["dpkg-deb", "-x", str(resolved[deb]), str(tools_dir)], check=True)

    # 6. Copy main build archives into work/inputs so unshare never relies on $CACHE paths.
    work_inputs = work / "inputs"
    work_inputs.mkdir(parents=True, exist_ok=True)
    for relpath in (
        "inputs/buildroot-2025.02.1.tar.xz",
        "inputs/linux-6.12.20.tar.xz",
        "inputs/v86-0.5.476.tgz",
        "sources/v86-9457e7a2.tar.gz",
    ):
        shutil.copy2(resolved[relpath], work_inputs / pathlib.Path(relpath).name)

    print(f"[inputs] verified {len(resolved)} files and restored {len(list(dl_dir.iterdir()))} Buildroot dl packages")


if __name__ == "__main__":
    main()
