"""Run: python3 -I tests/test_asset_fetcher.py   (spins up a local server; no external network)"""
import asyncio, json, struct, sys, tempfile, zlib
from pathlib import Path
from aiohttp import web

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "python-tools"))
import asset_fetcher as af


def png(seed: int) -> bytes:
    def chunk(t, d): c = struct.pack(">I", len(d)) + t + d; return c + struct.pack(">I", zlib.crc32(t + d))
    raw = b"\x00" + bytes([seed, 0, 0, 255])
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


active = peak = 0
flaky = {"n": 0}


async def frame(req):
    global active, peak
    active += 1; peak = max(peak, active)
    try:
        await asyncio.sleep(0.05)
        n = int(req.match_info["n"])
        return web.Response(body=png(n % 5), content_type="image/png")  # n%5 -> duplicates
    finally:
        active -= 1


async def limited(req):
    flaky["n"] += 1
    if flaky["n"] == 1:
        return web.Response(status=429, headers={"Retry-After": "0"})
    return web.Response(body=png(99))


async def missing(req): return web.Response(status=404)
async def fake(req): return web.Response(body=b"<html>nope</html>")


async def main():
    app = web.Application()
    app.add_routes([web.get("/animals/f{n}.png", frame), web.get("/lim.png", limited),
                    web.get("/missing.png", missing), web.get("/fake.png", fake)])
    runner = web.AppRunner(app); await runner.setup()
    site = web.TCPSite(runner, "localhost", 0); await site.start()
    port = site._server.sockets[0].getsockname()[1]
    base = f"http://localhost:{port}"
    tmp = Path(tempfile.mkdtemp())
    cfg = json.load(open(Path(af.HERE) / "downloader_config.json"))
    cfg["downloader"].update(per_host_concurrency=200, per_host_min_interval_seconds=0, backoff_base_seconds=0.01)
    cfg["sources"] = {"localhost": {"enabled": True}, "blocked.example": {"enabled": False}}
    manifest = {"assets": [
        {"url_template": base + "/animals/f{n}.png", "range": [0, 199], "category": "animals", "license": "test"},
        {"url": base + "/lim.png", "category": "food", "license": "test"},
        {"url": base + "/missing.png", "category": "food"},
        {"url": base + "/fake.png", "category": "images"},
        {"url": "http://blocked.example/x.png"},
    ]}
    jobs = af.expand_manifest(manifest, tmp / "assets", None, True)
    f = af.Fetcher(cfg, tmp / "assets", tmp / "reports")
    (tmp / "assets").mkdir()
    await f.run(jobs)
    counts = {}
    for r in f.results: counts[r.status] = counts.get(r.status, 0) + 1
    jp, tp = f.write_reports()
    print("counts", counts, "peak concurrency", peak)
    assert peak <= 75, peak
    assert peak > 10, "expected real parallelism"
    assert counts["blocked"] == 1 and counts["failed"] == 2, counts   # 404 + fake.png type mismatch
    assert counts["downloaded"] == 5 + 1 and counts["duplicate"] == 195, counts
    assert (tmp / "assets/food/lim.png").exists()          # survived 429 + Retry-After
    assert jp.exists() and tp.exists()
    # second run: everything skipped
    f2 = af.Fetcher(cfg, tmp / "assets", tmp / "reports"); await f2.run(af.expand_manifest(manifest, tmp / "assets", None, True))
    assert not [r for r in f2.results if r.status == "downloaded"]
    await runner.cleanup()
    print("OK")

asyncio.run(main())
