"""Collect release metadata and notices from exactly the local, approved archives."""
import csv
import hashlib
import json
import pathlib
import re
import tarfile

root = pathlib.Path("sources")
notices = pathlib.Path("notices")
download = "https://toolchains.bootlin.com/downloads/releases/"
toolchain = "x86-i686--musl--stable-2024.05-1"
tool = download + "toolchains/x86-i686/"
urls = {
    "v86-9457e7a2.tar.gz": "https://codeload.github.com/copy/v86/tar.gz/9457e7a2f6890f3133bb6ac0f749e588f63c4c36",
    "seabios-1.16.2.tar.gz": "https://www.seabios.org/downloads/seabios-1.16.2.tar.gz",
    toolchain+".sha256": tool+"tarballs/"+toolchain+".sha256",
    toolchain+".csv": tool+"summaries/"+toolchain+".csv",
    toolchain+".txt": tool+"readmes/"+toolchain+".txt",
    "gcc-13.3.0.tar.xz": download+"sources/gcc-final-13.3.0/gcc-13.3.0.tar.xz",
    "musl-1.2.5.tar.gz": download+"sources/musl-1.2.5/musl-1.2.5.tar.gz",
}

rows = []
for name, url in urls.items():
    path = root / name
    with path.open("rb") as source:
        rows.append(dict(path=path.as_posix(), url=url, bytes=path.stat().st_size,
                         sha256=hashlib.file_digest(source, "sha256").hexdigest()))
pathlib.Path("upstream.json").write_text(json.dumps(rows, indent=2)+"\n", encoding="utf-8", newline="\n")
print(json.dumps(rows, indent=2))

# Reconcile the Buildroot package tables against the archived source files.
legal = pathlib.Path("legal-info")
for prefix in ["", "host-"]:
    with (legal/(prefix+"manifest.csv")).open(newline="") as source:
        for package in csv.DictReader(source):
            filename = package["SOURCE ARCHIVE"]
            if package["PACKAGE"] == "buildroot":
                archive = pathlib.Path("inputs", "buildroot-"+package["VERSION"]+".tar.xz")
            else:
                archive = legal/(prefix+"sources")/(package["PACKAGE"]+"-"+package["VERSION"])/filename
            assert archive.is_file(), archive
checksum, filename = (root/(toolchain+".sha256")).read_text().split()
with (legal/"sources/toolchain-external-bootlin-2024.05-1"/filename).open("rb") as binary:
    assert hashlib.file_digest(binary, "sha256").hexdigest() == checksum

def member(archive, name):
    # Match a relative path below the single distribution root; never extract paths.
    for item in archive:
        if item.name.partition("/")[2] == name and item.isfile():
            return archive.extractfile(item).read()
    raise ValueError(name)

with tarfile.open(root/"v86-9457e7a2.tar.gz") as src:
    for name in ["seabios.bin", "vgabios.bin"]:
        assert member(src, "bios/"+name) == pathlib.Path("inputs", name).read_bytes()
    (notices/"v86-floppy-MIT").write_bytes(member(src, "LICENSE.MIT"))
    for name in ["softfloat/softfloat.c","zstd/zstddeclib.c"]:
        comments = re.findall(rb"/\*.*?\*/", member(src, "lib/"+name), flags=re.S)
        comments = dict.fromkeys(c for c in comments if b"copyright" in c.lower())
        assert comments
        (notices/name.split("/")[0]).write_bytes(b"\n\n".join(comments))

for filename, members in [
    ("seabios-1.16.2.tar.gz", ["COPYING", "COPYING.LESSER"]),
    ("musl-1.2.5.tar.gz", ["COPYRIGHT"]),
    ("gcc-13.3.0.tar.xz", ["COPYING3", "COPYING.RUNTIME"]),
]:
    with tarfile.open(root/filename) as src:
        wanted = set(members)
        for item in src:
            name = item.name.partition("/")[2]
            if name in wanted:
                (notices/(filename.split("-")[0]+"-"+name)).write_bytes(src.extractfile(item).read())
                wanted.remove(name)
                if not wanted:
                    break
        assert not wanted
