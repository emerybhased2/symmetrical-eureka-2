#!/usr/bin/env python3
"""Scans assets/ and writes assets/index.json so the client can find fetched sprites/frames.
   assets/animals/mouse.png            -> animals.mouse = [".../mouse.png"]
   assets/animations/mouse/f_000.png   -> animations.mouse = [frames sorted]  (cycled at 12 fps)"""
import json, re
from pathlib import Path
root = Path(__file__).resolve().parent.parent / "assets"
cats = ["animals", "food", "biomes", "textures", "animations", "images", "audio", "fonts", "misc"]
idx = {}
for c in cats:
    d = root / c
    if not d.is_dir(): continue
    groups = {}
    for p in sorted(d.rglob("*")):
        if not p.is_file() or p.suffix in (".part", ".md", ".gitkeep"): continue
        rel = p.relative_to(root).as_posix()
        name = p.parent.name if p.parent != d else re.sub(r"[_-]?\d+$", "", p.stem)
        groups.setdefault(name.lower(), []).append(rel)
    idx[c] = groups
(root / "index.json").write_text(json.dumps(idx, indent=1))
print({c: len(g) for c, g in idx.items()})
