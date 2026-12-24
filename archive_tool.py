"""Find 7-Zip or fetch the official portable console tool for SD7 archives."""

from hashlib import sha256
from http.client import HTTPException
import os
from pathlib import Path
import platform
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Lock
from urllib.request import urlopen

from editor_locale import translate as t


DEFAULT_7ZIP = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "7-Zip" / "7z.exe"
PORTABLE_DIR = Path(__file__).resolve().parent / ".tools" / "7zip-26.06"
PORTABLE_URL = "https://github.com/ip7z/7zip/releases/download/26.06/7z2606-extra.7z"
PORTABLE_SHA256 = "396c180f12d2247c24b0b1fcd482c6fc2a2700f61211ffede1061dd971f5e104"
MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024
INSTALL_LOCK = Lock()


class ArchiveToolError(Exception):
    """The configured or portable SD7 archive tool is unavailable."""


def windows_tar():
    windows = Path(os.environ.get("SystemRoot", "C:/Windows"))
    for folder in ("Sysnative", "System32"):
        candidate = windows / folder / "tar.exe"
        if candidate.is_file():
            return candidate
    raise OSError("Windows tar.exe was not found.")


def install_portable_7zip(destination):
    architecture = (os.environ.get("PROCESSOR_ARCHITEW6432") or platform.machine()).lower()
    folders = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}
    member = (Path(folders.get(architecture, "")) / "7za.exe").as_posix()
    tar = windows_tar()
    with urlopen(PORTABLE_URL, timeout=30) as response:
        content = response.read(MAX_DOWNLOAD_BYTES + 1)
    if len(content) > MAX_DOWNLOAD_BYTES or sha256(content).hexdigest() != PORTABLE_SHA256:
        raise ValueError("The portable 7-Zip download did not match the official checksum.")

    destination.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="7zip-setup-", dir=destination) as folder:
        stage = Path(folder)
        archive = stage / "7zip-extra.7z"
        archive.write_bytes(content)
        subprocess.run([tar, "-xf", archive, "-C", stage, member, "License.txt", "readme.txt"],
                       check=True, capture_output=True, timeout=30)
        # Publish the executable last so a concurrent reader sees a complete setup.
        for notice in ("License.txt", "readme.txt"):
            (stage / notice).replace(destination / notice)
        (stage / member).replace(destination / "7za.exe")


def resolve_seven_zip(override=None):
    if override is not None:
        path = override.resolve()
        if path.is_file():
            return path
        raise ArchiveToolError(t("Die mit --seven-zip angegebene Datei fehlt: {0}", path))

    portable = PORTABLE_DIR / "7za.exe"
    with INSTALL_LOCK:
        if portable.is_file():
            return portable
        if DEFAULT_7ZIP.is_file():
            return DEFAULT_7ZIP
        if sys.platform != "win32":
            raise ArchiveToolError(t("Gib den Pfad zu einem 7-Zip-Kommandozeilenprogramm mit --seven-zip an."))
        try:
            install_portable_7zip(PORTABLE_DIR)
        except (HTTPException, OSError, ValueError, subprocess.SubprocessError) as error:
            if not portable.is_file():
                raise ArchiveToolError(t("Portable 7-Zip konnte nicht eingerichtet werden. Prüfe die Internetverbindung "
                                         "und versuche es erneut oder gib mit --seven-zip eine vorhandene 7z.exe an.")) from error
        return portable


if __name__ == "__main__":
    try:
        print(resolve_seven_zip())
    except ArchiveToolError as error:
        sys.exit(f"{error}\n{error.__cause__}" if error.__cause__ else str(error))
