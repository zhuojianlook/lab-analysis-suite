# -*- mode: python ; coding: utf-8 -*-
# Reference only: releases do NOT build from this file. .github/workflows/
# release.yml runs `pyinstaller --onedir --name las-engine ... api_server.py`
# with its own flags (and regenerates a las-engine.spec in CI as it does).
# Change the engine build there; the name must stay las-engine (engine.rs).
from PyInstaller.utils.hooks import collect_all

datas = []
binaries = []
hiddenimports = [
    'uvicorn.logging',
    'uvicorn.protocols.http', 'uvicorn.protocols.http.auto',
    'uvicorn.protocols.websockets', 'uvicorn.protocols.websockets.auto',
    'uvicorn.lifespan', 'uvicorn.lifespan.on', 'uvicorn.lifespan.off',
    'multipart', 'multipart.multipart',
    'config', 'r_bridge', 'r_settings', 'r_packages', 'rjobs',
    'platemap', 'qpcr', 'qpcr_library', 'qpcr_eds', 'qpcr_ct', 'scipy.signal', 'xcelligence', 'rnaseq', 'scrna', 'spatial', 'microbiome',
    'graph', 'graph_stats', 'graph_plot', 'graph_library',
    'circos', 'circos_import', 'circos_genesets', 'circos_layout', 'circos_plot',
]

for pkg in ('pandas', 'numpy', 'scipy', 'statsmodels', 'openpyxl', 'xlsxwriter'):
    tmp = collect_all(pkg)
    datas += tmp[0]; binaries += tmp[1]; hiddenimports += tmp[2]


a = Analysis(
    ['api_server.py'],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=['matplotlib', 'PIL', 'cv2', 'tkinter'],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='las-engine',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
