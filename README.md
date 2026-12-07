# EGR Sitemap Crawler

Crawls an EGR research site (e.g. `https://www.egr.msu.edu/hatlab/`) and produces its sitemap as an
Excel tab in the research website migration tracker's TART format, or as an XML sitemap.

egr.msu.edu only answers requests from the campus network (EGR wifi or VPN), so the crawler always runs
on the user's own connection. There are two ways to use it.

## 1. Web version (bookmarklet), hosted on Vercel

`index.html` is a landing page with a bookmark button. On an egr.msu.edu page, the bookmark loads
`crawler.js`, which opens a panel, crawls in that browser tab, and builds the Excel file in the browser
with [ExcelJS](https://github.com/exceljs/exceljs) (`vendor/exceljs.min.js`, MIT licence). No server-side
code; nothing leaves the user's browser.

* `index.html` - landing page and bookmark
* `crawler.js` - the crawler, panel UI and Excel/XML output
* `vendor/exceljs.min.js` - Excel library (v4.4.0)
* `vercel.json`, `.vercelignore` - static hosting settings

### Deploying

Vercel is connected to this GitHub repo: every push to `main` redeploys the site automatically, and
pull requests get preview links.

Manual alternative: `npx vercel@latest deploy --prod` from the repo root.

## 2. Local app (Python)

`local-app/` is a small Flask app with the same crawl rules. See `local-app/README.md`.

## Crawl rules

* Stays inside the start folder; `egr.msu.edu` and `www.egr.msu.edu` count as the same host.
* Keeps HTTP 200 HTML pages that aren't `noindex`; uses the canonical URL when it's inside the folder.
* Skips files, login/admin/search pages, feeds, print views, and biblio export/sort/filter links.
* Drops `#anchors`, `utm_*`, `destination=` and `field_*` parameters; `index.php`/`index.html` become the
  folder URL; `?page=0` becomes the plain URL.
* Loads the start page 13 times, since many lab home pages show a random few features or profiles each time.
* Stops at the page limit (600 by default).

The rules are kept in sync in `crawler.js` and `local-app/crawler.py`.
