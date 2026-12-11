#!/usr/bin/env python3
"""asset_fetcher.py - manifest-driven, allowlisted, asynchronous asset downloader.

* asyncio + aiohttp, global asyncio.Semaphore(75) (configurable) plus per-host limits
* explicit host allowlist: a host is fetched only if enabled in downloader_config.json;
  hosts flagged requires_explicit_permission additionally need a non-empty
  `authorization_ref` (where you record your written permission)
* retries w/ exponential backoff + jitter, Retry-After, timeouts, resume via Range/.part
* SHA-256 verification, duplicate detection, magic-byte file type check
* automatic categorisation, JSON + TXT reports

Usage:  python3 -I asset_fetcher.py [--manifest M] [--config C] [--dry-run] [--only-category animals]
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import random
import sys
import time
from dataclasses import dataclass, field, asdict
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlparse, unquote

import aiohttp

HERE = Path(__file__).resolve().parent
GLOBAL_CONCURRENCY_CAP = 75  # hard ceiling regardless of config
CATEGORIES = ["animals", "food", "biomes", "textures", "images", "animations", "audio", "fonts", "misc"]

MAGIC = [
    (b"\x89PNG\r\n\x1a\n", "png"), (b"\xff\xd8\xff", "jpg"), (b"GIF8", "gif"),
    (b"OggS", "ogg"), (b"ID3", "mp3"), (b"\xff\xfb", "mp3"), (b"wOFF", "woff"), (b"wOF2", "woff2"),
    (b"\x00\x01\x00\x00", "ttf"), (b"OTTO", "otf"), (b"\x1aE\xdf\xa3", "webm"),
]


def sniff(head: bytes) -> str | None:
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "wav"
    for sig, kind in MAGIC:
        if head.startswith(sig):
            return kind
    s = head.lstrip()[:1]
    if s in (b"{", b"["):
        return "json"
    if head.lstrip().startswith(b"<svg") or head.lstrip().startswith(b"<?xml"):
        return "svg"
    return None


EXT_KIND = {
    ".png": "png", ".jpg": "jpg", ".jpeg": "jpg", ".gif": "gif", ".webp": "webp", ".ogg": "ogg", ".mp3": "mp3",
    ".wav": "wav", ".woff": "woff", ".woff2": "woff2", ".ttf": "ttf", ".otf": "otf", ".json": "json",
    ".svg": "svg", ".webm": "webm",
}


def categorize(url: str, hint: str | None) -> str:
    if hint in CATEGORIES:
        return hint
    p = unquote(urlparse(url).path).lower()
    ext = os.path.splitext(p)[1]
    if ext in (".ogg", ".mp3", ".wav"):
        return "audio"
    if ext in (".woff", ".woff2", ".ttf", ".otf"):
        return "fonts"
    for key, cat in (("animal", "animals"), ("food", "food"), ("biome", "biomes"), ("terrain", "biomes"),
                     ("anim", "animations"), ("frame", "animations"), ("texture", "textures"), ("tex", "textures")):
        if key in p:
            return cat
    if ext in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"):
        return "images"
    return "misc"


@dataclass
class Job:
    url: str
    dest: Path
    category: str
    license: str
    source: str
    expected_sha256: str | None = None


@dataclass
class Result:
    url: str
    status: str  # downloaded | skipped | duplicate | failed | blocked
    path: str | None = None
    category: str | None = None
    size: int = 0
    sha256: str | None = None
    kind: str | None = None
    license: str | None = None
    source: str | None = None
    attempts: int = 0
    error: str | None = None
    duplicate_of: str | None = None


class HostPolicy:
    def __init__(self, cfg: dict):
        d = cfg["downloader"]
        self.default_limit = int(d.get("per_host_concurrency", 10))
        self.min_interval = float(d.get("per_host_min_interval_seconds", 0))
        self.sources = cfg.get("sources", {})
        self._sems: dict[str, asyncio.Semaphore] = {}
        self._next_ok: dict[str, float] = {}
        self._lock = asyncio.Lock()

    def check(self, host: str) -> tuple[bool, str]:
        s = self.sources.get(host)
        if s is None:
            return False, f"host '{host}' is not in the allowlist"
        if not s.get("enabled", False):
            return False, f"host '{host}' is disabled in config"
        if s.get("requires_explicit_permission") and not str(s.get("authorization_ref", "")).strip():
            return False, f"host '{host}' requires explicit permission: set sources.{host}.authorization_ref"
        return True, "ok"

    def sem(self, host: str) -> asyncio.Semaphore:
        if host not in self._sems:
            lim = int(self.sources.get(host, {}).get("per_host_concurrency", self.default_limit))
            self._sems[host] = asyncio.Semaphore(max(1, lim))
        return self._sems[host]

    async def pace(self, host: str) -> None:
        gap = float(self.sources.get(host, {}).get("min_interval_seconds", self.min_interval))
        if gap <= 0:
            return
        async with self._lock:
            now = time.monotonic()
            at = max(now, self._next_ok.get(host, 0.0))
            self._next_ok[host] = at + gap
        if at > now:
            await asyncio.sleep(at - now)


def retry_after_seconds(v: str | None) -> float | None:
    if not v:
        return None
    try:
        return max(0.0, float(v))
    except ValueError:
        try:
            return max(0.0, parsedate_to_datetime(v).timestamp() - time.time())
        except Exception:
            return None


class Fetcher:
    def __init__(self, cfg: dict, root: Path, report_dir: Path):
        self.cfg = cfg
        d = cfg["downloader"]
        self.d = d
        self.root = root
        self.report_dir = report_dir
        n = min(int(d.get("global_concurrency", 75)), GLOBAL_CONCURRENCY_CAP)
        self.global_sem = asyncio.Semaphore(n)  # <= 75 simultaneous downloads
        self.policy = HostPolicy(cfg)
        self.results: list[Result] = []
        self.hashes: dict[str, str] = {}  # sha256 -> first path
        self.hash_lock = asyncio.Lock()

    # ---------- single download ----------
    async def _attempt(self, session: aiohttp.ClientSession, job: Job, part: Path) -> None:
        headers = {}
        have = part.stat().st_size if part.exists() else 0
        if self.d.get("resume_downloads", True) and have > 0:
            headers["Range"] = f"bytes={have}-"
        else:
            have = 0
        async with session.get(job.url, headers=headers, allow_redirects=True) as r:
            if r.status == 416:  # range not satisfiable -> restart
                part.unlink(missing_ok=True)
                raise RetryableError("416, restarting", 0)
            if r.status in (429, 503):
                raise RetryableError(f"HTTP {r.status}", retry_after_seconds(r.headers.get("Retry-After")))
            if r.status >= 500 or r.status == 408:
                raise RetryableError(f"HTTP {r.status}", None)
            if r.status >= 400:
                raise FatalError(f"HTTP {r.status}")
            if r.status == 200 and have:  # server ignored Range
                have = 0
            mode = "ab" if (r.status == 206 and have) else "wb"
            with open(part, mode) as f:
                async for chunk in r.content.iter_chunked(64 * 1024):
                    f.write(chunk)

    async def _download(self, session: aiohttp.ClientSession, job: Job) -> Result:
        res = Result(url=job.url, status="failed", category=job.category, license=job.license, source=job.source)
        host = urlparse(job.url).hostname or ""
        job.dest.parent.mkdir(parents=True, exist_ok=True)
        part = job.dest.with_suffix(job.dest.suffix + ".part")
        max_retries = int(self.d.get("max_retries", 5))
        async with self.global_sem, self.policy.sem(host):
            for attempt in range(1, max_retries + 2):
                res.attempts = attempt
                try:
                    await self.policy.pace(host)
                    await self._attempt(session, job, part)
                    break
                except FatalError as e:
                    res.error = str(e)
                    return res
                except (RetryableError, aiohttp.ClientError, asyncio.TimeoutError, OSError) as e:
                    res.error = f"{type(e).__name__}: {e}"
                    if attempt > max_retries:
                        return res
                    wait = getattr(e, "retry_after", None)
                    if wait is None:
                        base = float(self.d.get("backoff_base_seconds", 1.0))
                        wait = base * (2 ** (attempt - 1)) if self.d.get("exponential_backoff", True) else base
                        wait = min(wait, float(self.d.get("backoff_max_seconds", 60.0))) * (0.5 + random.random() / 2)
                    await asyncio.sleep(wait)
        return await self._finalize(job, part, res)

    async def _finalize(self, job: Job, part: Path, res: Result) -> Result:
        h = hashlib.sha256()
        with open(part, "rb") as f:
            head = f.read(64)
            h.update(head)
            while chunk := f.read(1 << 20):
                h.update(chunk)
        digest = h.hexdigest()
        res.sha256, res.size = digest, part.stat().st_size
        res.kind = sniff(head)
        ext_kind = EXT_KIND.get(job.dest.suffix.lower())
        if res.size == 0:
            part.unlink(missing_ok=True)
            res.error = "empty download"
            return res
        if ext_kind and ext_kind != res.kind and not (ext_kind in ("json", "svg") and res.kind in ("json", "svg")):
            part.unlink(missing_ok=True)
            res.error = f"file type mismatch: extension says {ext_kind}, content is {res.kind or 'unrecognised'}"
            return res
        if self.d.get("sha256_verification", True) and job.expected_sha256 and job.expected_sha256.lower() != digest:
            part.unlink(missing_ok=True)
            res.error = f"sha256 mismatch: expected {job.expected_sha256}, got {digest}"
            return res
        if self.d.get("duplicate_detection", True):
            async with self.hash_lock:
                first = self.hashes.get(digest)
                if first and first != str(job.dest):
                    part.unlink(missing_ok=True)
                    res.status, res.duplicate_of, res.path = "duplicate", first, first
                    return res
                self.hashes[digest] = str(job.dest)
        os.replace(part, job.dest)
        res.status, res.path = "downloaded", str(job.dest)
        return res

    async def _run_job(self, session, job: Job) -> None:
        host = urlparse(job.url).hostname or ""
        ok, why = self.policy.check(host)
        if not ok:
            self.results.append(Result(job.url, "blocked", category=job.category, license=job.license,
                                       source=job.source, error=why))
            return
        if job.dest.exists():  # already have it: index for dedupe, skip
            data = job.dest.read_bytes()
            dg = hashlib.sha256(data).hexdigest()
            self.hashes.setdefault(dg, str(job.dest))
            self.results.append(Result(job.url, "skipped", str(job.dest), job.category, len(data), dg,
                                       sniff(data[:64]), job.license, job.source))
            return
        self.results.append(await self._download(session, job))

    async def run(self, jobs: list[Job]) -> None:
        self._index_existing()
        timeout = aiohttp.ClientTimeout(total=None, sock_connect=float(self.d.get("timeout_seconds", 45)),
                                        sock_read=float(self.d.get("timeout_seconds", 45)))
        conn = aiohttp.TCPConnector(limit=0, ttl_dns_cache=300)
        async with aiohttp.ClientSession(timeout=timeout, connector=conn,
                                         headers={"User-Agent": self.d.get("user_agent", "asset-fetcher")}) as s:
            await asyncio.gather(*(self._run_job(s, j) for j in jobs))

    def _index_existing(self) -> None:
        if not self.d.get("duplicate_detection", True):
            return
        for p in self.root.rglob("*"):
            if p.is_file() and p.suffix != ".part":
                self.hashes.setdefault(hashlib.sha256(p.read_bytes()).hexdigest(), str(p))

    # ---------- reports ----------
    def write_reports(self) -> tuple[Path, Path]:
        self.report_dir.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        counts: dict[str, int] = {}
        for r in self.results:
            counts[r.status] = counts.get(r.status, 0) + 1
        summary = {"generated": stamp, "total": len(self.results), "counts": counts,
                   "bytes": sum(r.size for r in self.results if r.status == "downloaded"),
                   "global_concurrency": min(int(self.d.get("global_concurrency", 75)), GLOBAL_CONCURRENCY_CAP)}
        jp, tp = self.report_dir / f"report-{stamp}.json", self.report_dir / f"report-{stamp}.txt"
        jp.write_text(json.dumps({"summary": summary, "results": [asdict(r) for r in self.results]}, indent=2))
        lines = [f"Asset download report {stamp}", "=" * 60, json.dumps(summary), ""]
        for st in ("downloaded", "skipped", "duplicate", "failed", "blocked"):
            rows = [r for r in self.results if r.status == st]
            if not rows:
                continue
            lines.append(f"[{st.upper()}] {len(rows)}")
            for r in rows:
                extra = r.error or (f"dup of {r.duplicate_of}" if r.duplicate_of else "")
                lines.append(f"  {r.url} -> {r.path or '-'} {r.size}B sha256={r.sha256 or '-'} "
                             f"license={r.license} {extra}")
            lines.append("")
        tp.write_text("\n".join(lines))
        return jp, tp


class RetryableError(Exception):
    def __init__(self, msg: str, retry_after: float | None):
        super().__init__(msg)
        self.retry_after = retry_after


class FatalError(Exception):
    pass


def expand_manifest(manifest: dict, root: Path, only: str | None, auto_cat: bool) -> list[Job]:
    jobs: list[Job] = []
    for a in manifest.get("assets", []):
        if not a.get("enabled", True):
            continue
        urls: list[str] = []
        if "url_template" in a:
            lo, hi = a.get("range", [0, 0])
            urls = [a["url_template"].format(n=n) for n in range(int(lo), int(hi) + 1)]
        elif "url" in a:
            urls = [a["url"]]
        for u in urls:
            cat = categorize(u, a.get("category")) if auto_cat else (a.get("category") or "misc")
            if only and cat != only:
                continue
            name = a.get("filename") if len(urls) == 1 and a.get("filename") else Path(unquote(urlparse(u).path)).name
            if not name:
                continue
            dest = root / cat / a.get("subdir", "") / name
            # keep inside output root
            if root.resolve() not in dest.resolve().parents:
                continue
            jobs.append(Job(u, dest, cat, a.get("license", "unspecified"), a.get("source", urlparse(u).hostname or ""),
                            a.get("sha256")))
    return jobs


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", default=str(HERE / "downloader_config.json"))
    ap.add_argument("--manifest", default=str(HERE / "approved_manifest.json"))
    ap.add_argument("--dry-run", action="store_true", help="show what would be fetched / blocked, download nothing")
    ap.add_argument("--only-category", default=None)
    args = ap.parse_args(argv)

    cfg = json.loads(Path(args.config).read_text())
    manifest = json.loads(Path(args.manifest).read_text())
    d = cfg["downloader"]
    if not d.get("enabled", True):
        print("downloader disabled in config")
        return 0
    cfg_dir = Path(args.config).resolve().parent
    root = (cfg_dir / d.get("output_root", "../assets")).resolve()
    jobs = expand_manifest(manifest, root, args.only_category, d.get("automatic_categorization", True))
    f = Fetcher(cfg, root, (cfg_dir / d.get("report_dir", "download_reports")).resolve())

    if args.dry_run:
        for j in jobs:
            ok, why = f.policy.check(urlparse(j.url).hostname or "")
            print(f"{'FETCH  ' if ok else 'BLOCKED'} {j.url} -> {j.dest}  {'' if ok else why}")
        print(f"{len(jobs)} jobs")
        return 0

    t0 = time.time()
    asyncio.run(f.run(jobs))
    jp, tp = f.write_reports() if d.get("generate_reports", True) else (None, None)
    counts: dict[str, int] = {}
    for r in f.results:
        counts[r.status] = counts.get(r.status, 0) + 1
    print(f"done in {time.time()-t0:.1f}s: {counts}")
    if jp:
        print(f"reports: {jp}\n         {tp}")
    return 1 if counts.get("failed") else 0


if __name__ == "__main__":
    sys.exit(main())
