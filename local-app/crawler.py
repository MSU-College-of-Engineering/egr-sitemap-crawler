"""Site crawler that builds a sitemap (list of page URLs) for one website section.

Same rules that were used for the 8 EGR lab sitemaps:
  * stays inside the start folder (e.g. https://www.egr.msu.edu/hatlab/)
  * treats egr.msu.edu and www.egr.msu.edu as the same host, always https
  * skips files (pdf, images, office docs...), admin/login/search pages,
    feeds, biblio export/sort/filter links
  * keeps only pages that answer 200 with HTML and are not marked noindex
  * uses the page's canonical URL when it points inside the same folder
"""

from __future__ import annotations

import re
import threading
from concurrent.futures import ThreadPoolExecutor, FIRST_COMPLETED, wait
from dataclasses import dataclass, field
from urllib.parse import urljoin, urlsplit, urlunsplit, parse_qsl, urlencode

import requests
from bs4 import BeautifulSoup

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36 EGR-Sitemap-Crawler/1.0"
)

SKIP_PATH = re.compile(
    r"/(user|admin|search|node/add|filter/tips|comment/reply|print)(/|$|\?)"
    r"|/(rss\.xml|feed)$"
    r"|/biblio/(export|citation)",
    re.I,
)
SKIP_QUERY = re.compile(r"(^|&)(sort|order|s|o|f(%5B|\[)[^=&]*)=", re.I)
FILE_EXT = re.compile(
    r"\.(pdf|jpe?g|png|gif|svg|webp|docx?|pptx?|xlsx?|zip|mp4|mov|mp3|csv|txt|xml|bib|ris)$",
    re.I,
)
DROP_PARAMS = re.compile(r"^(destination|utm_.*|field_.*)$", re.I)
HOME_REPEATS = 12  # extra loads of the start page to catch rotating blocks


def _bare_host(host: str) -> str:
    host = (host or "").lower()
    return host[4:] if host.startswith("www.") else host


@dataclass
class CrawlResult:
    start_url: str
    urls: list[str] = field(default_factory=list)
    pages_checked: int = 0
    errors: list[str] = field(default_factory=list)
    hit_limit: bool = False


class Crawler:
    def __init__(self, start_url: str, max_pages: int = 600, workers: int = 4,
                 timeout: int = 20, progress=None, cancel: threading.Event | None = None):
        start_url = start_url.strip()
        if not re.match(r"^https?://", start_url, re.I):
            start_url = "https://" + start_url
        parts = urlsplit(start_url)
        path = parts.path or "/"
        # Treat the start URL as a folder: /hatlab -> /hatlab/
        if not path.endswith("/"):
            last = path.rsplit("/", 1)[-1]
            path = path.rsplit("/", 1)[0] + "/" if "." in last else path + "/"
        self.host = parts.netloc.lower()
        if parts.netloc.lower() == "egr.msu.edu":
            self.host = "www.egr.msu.edu"
        self.scheme = "https" if parts.scheme.lower() == "https" or "msu.edu" in self.host else parts.scheme.lower()
        self.base = urlunsplit((self.scheme, self.host, path, "", ""))
        self.max_pages = max_pages
        self.workers = workers
        self.timeout = timeout
        self.progress = progress or (lambda **kw: None)
        self.cancel = cancel or threading.Event()
        self.session = requests.Session()
        self.session.headers["User-Agent"] = USER_AGENT

    # ---------- URL helpers ----------
    def normalize(self, url: str) -> str | None:
        try:
            p = urlsplit(url)
        except ValueError:
            return None
        if p.scheme.lower() not in ("http", "https"):
            return None
        if _bare_host(p.netloc) != _bare_host(self.host):
            return None
        query = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True)
                 if not DROP_PARAMS.match(k)]
        if query == [("page", "0")]:
            query = []
        path = re.sub(r"/index\.(php|html?)$", "/", p.path or "/", flags=re.I)
        return urlunsplit((self.scheme, self.host, path, urlencode(query), ""))

    def in_scope(self, url: str) -> bool:
        return url == self.base.rstrip("/") or url.startswith(self.base)

    def should_visit(self, url: str) -> bool:
        if not self.in_scope(url):
            return False
        p = urlsplit(url)
        if FILE_EXT.search(p.path):
            return False
        if SKIP_PATH.search(p.path + ("?" + p.query if p.query else "")):
            return False
        if p.query and SKIP_QUERY.search(p.query):
            return False
        return True

    # ---------- fetching ----------
    def fetch(self, url: str):
        """Return (final_url_or_None, links). final_url is None when the page is not kept."""
        try:
            r = self.session.get(url, timeout=self.timeout, allow_redirects=True)
        except requests.RequestException as e:
            return None, [], f"{url} -> {type(e).__name__}"
        ctype = r.headers.get("Content-Type", "")
        if r.status_code != 200 or "text/html" not in ctype:
            err = None if r.status_code in (200, 404) else f"{url} -> HTTP {r.status_code}"
            return None, [], err
        final = self.normalize(r.url) or url
        soup = BeautifulSoup(r.text, "html.parser")
        links = []
        for a in soup.find_all("a", href=True):
            href = a["href"].strip()
            if not href or href.startswith(("#", "mailto:", "tel:", "javascript:")):
                continue
            n = self.normalize(urljoin(r.url, href))
            if n:
                links.append(n)
        robots = soup.find("meta", attrs={"name": re.compile("^robots$", re.I)})
        if robots and "noindex" in (robots.get("content") or "").lower():
            return None, links, None
        canon = soup.find("link", rel=lambda v: v and "canonical" in (v if isinstance(v, list) else [v]))
        if canon and canon.get("href"):
            c = self.normalize(urljoin(r.url, canon["href"]))
            if c and self.in_scope(c):
                final = c
        if not self.in_scope(final):
            return None, links, None
        return final, links, None

    # ---------- crawl ----------
    def run(self) -> CrawlResult:
        result = CrawlResult(start_url=self.base)
        seen = {self.base}
        # The home page is fetched several times: many lab home pages show a
        # random few "feature" or profile blocks on each load, and some of
        # those pages are linked from nowhere else.
        queue = [self.base] * (1 + HOME_REPEATS)
        kept: set[str] = set()
        with ThreadPoolExecutor(max_workers=self.workers) as pool:
            running = {}
            while (queue or running) and not self.cancel.is_set():
                while queue and len(running) < self.workers and result.pages_checked + len(running) < self.max_pages + HOME_REPEATS:
                    u = queue.pop(0)
                    running[pool.submit(self.fetch, u)] = u
                if not running:
                    if queue:
                        result.hit_limit = True
                    break
                done, _ = wait(running, return_when=FIRST_COMPLETED)
                for fut in done:
                    running.pop(fut)
                    result.pages_checked += 1
                    final, links, err = fut.result()
                    if err:
                        result.errors.append(err)
                    if final:
                        kept.add(final)
                        seen.add(final)
                    for link in links:
                        if link not in seen and self.should_visit(link):
                            seen.add(link)
                            queue.append(link)
                self.progress(checked=result.pages_checked, found=len(kept), queued=len(queue))
        result.pages_checked = max(0, result.pages_checked - HOME_REPEATS)
        result.urls = sort_urls(kept, self.base)
        return result


def sort_urls(urls, base: str) -> list[str]:
    base_noslash = base.rstrip("/")
    urls = {base if u == base_noslash else u for u in urls}
    rest = sorted((u for u in urls if u != base), key=lambda u: u[len(base):].lower())
    return ([base] if base in urls else []) + rest


def site_name(url: str) -> str:
    """'https://www.egr.msu.edu/hatlab/' -> 'HATLAB' (used for the tab and the title)."""
    path = [p for p in urlsplit(url if "://" in url else "https://" + url).path.split("/") if p]
    name = path[-1] if path else _bare_host(urlsplit(url).netloc).split(".")[0]
    if "." in name and len(path) > 1:
        name = path[-2]
    return name.upper()
