# PyInstaller recipe for the single-file Windows app. Run it through scripts/build-exe.ps1.
import tomllib
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_submodules
from PyInstaller.utils.win32.versioninfo import (
    FixedFileInfo,
    StringFileInfo,
    StringStruct,
    StringTable,
    VarFileInfo,
    VarStruct,
    VSVersionInfo,
)

REPO = Path(SPECPATH).parent
PACKAGE = REPO / "backend" / "src" / "ai_usage_monitor"
DIST = REPO / "frontend" / "dist"
if not (DIST / "index.html").is_file():
    raise SystemExit("frontend/dist is missing: run `npm run build` in frontend first")

version = tomllib.loads((REPO / "backend" / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]
numbers = tuple(int(part) for part in version.split("."))
numbers += (0,) * (4 - len(numbers))

# The layout inside the bundle mirrors the repository; see ai_usage_monitor/bundle.py.
datas = [
    (str(PACKAGE / "services" / "aa_public"), "ai_usage_monitor/services/aa_public"),
    (str(DIST), "frontend/dist"),
    (str(REPO / "scripts" / "login.bat"), "scripts"),
    (str(PACKAGE / "repositories" / "schema.sql"), "ai_usage_monitor/repositories"),
    *collect_data_files("tzdata"),
]
# uvicorn picks its loop, HTTP and WebSocket implementations by name at run time.
hiddenimports = [*collect_submodules("uvicorn"), *collect_submodules("ai_usage_monitor"), "tzdata"]

analysis = Analysis(
    [str(PACKAGE / "__main__.py")],
    pathex=[str(REPO / "backend" / "src")],
    datas=datas,
    hiddenimports=hiddenimports,
    # Development tools that optional imports would otherwise pull in from the build environment.
    excludes=["mypy", "pytest", "_pytest", "setuptools", "_distutils_hack"],
)
EXE(
    PYZ(analysis.pure),
    analysis.scripts,
    analysis.binaries,
    analysis.datas,
    name="AI-Usage-Monitor",
    icon=str(REPO / "frontend" / "public" / "app.ico"),
    console=False,
    upx=False,
    version=VSVersionInfo(
        ffi=FixedFileInfo(filevers=numbers, prodvers=numbers),
        kids=[
            StringFileInfo(
                [
                    StringTable(
                        "040904B0",
                        [
                            StringStruct("FileDescription", "AI Usage Monitor"),
                            StringStruct("FileVersion", version),
                            StringStruct("InternalName", "AI-Usage-Monitor"),
                            StringStruct("OriginalFilename", "AI-Usage-Monitor.exe"),
                            StringStruct("ProductName", "AI Usage Monitor"),
                            StringStruct("ProductVersion", version),
                        ],
                    )
                ]
            ),
            VarFileInfo([VarStruct("Translation", [0x0409, 1200])]),
        ],
    ),
)
