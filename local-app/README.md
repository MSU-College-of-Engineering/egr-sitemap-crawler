# Sitemap Crawler

A small local web app. Paste one or more website URLs, click **Crawl**, and download an
Excel file with one tab per site, laid out like the **TART** tab in the research website
migration tracker:

| Row | Content |
|-----|---------|
| A1 | Site name (e.g. `HATLAB`), also used as the tab name |
| 2-4 | Migration Start Date / Internal Reviewer / Content Migration |
| 6 | `Sitemap` |
| 7 | `URL` · `DEV URL` · `Status` header |
| 8+ | One row per page: clickable URL · blank · `Not Started` |

Each site can also be downloaded as a standard XML sitemap.

## Run it

You need Python 3.9 or newer (`python3 --version`). Be on the MSU network or EGR VPN,
since egr.msu.edu blocks off-campus requests.

* **Mac:** double-click `Start (Mac).command`. If macOS blocks it, right-click it, then Open.
* **Windows:** double-click `Start (Windows).bat`.
* **Any system, by hand:**
  ```
  python3 -m venv .venv
  .venv/bin/pip install -r requirements.txt      # Windows: .venv\Scripts\pip ...
  .venv/bin/python app.py                        # Windows: .venv\Scripts\python app.py
  ```

The first start installs the four packages; after that it opens in a second. Your browser
opens at http://127.0.0.1:5050. Close the terminal window to stop it.

## Use it

1. Paste the site URLs, one per line (e.g. `https://www.egr.msu.edu/hatlab/`).
2. Fill in the start date, reviewer and content migrator (they go in rows 2-4 of every tab).
3. Click **Crawl**. Progress shows per site; a lab site takes from a few seconds to a few minutes.
4. Click **Download Excel**.

### Getting the tabs into the tracker on SharePoint

Excel for the web can't copy a sheet from one workbook to another, so either:

* **Excel desktop:** open both files, right-click a tab in the downloaded file, choose
  **Move or Copy...**, pick `research-website-migration-tracker.xlsx`, tick **Create a copy**, OK.
* **Excel for the web:** in the tracker, duplicate the "Create a tab like this" tab and rename it.
  In the downloaded file, select A1 through the last row of column C, copy, then click A1 in the
  new tab and paste.

## What the crawler keeps and skips

These are the same rules used for the eight EGR lab sitemaps.

* Starts at the URL you give and stays inside that folder (`/hatlab/...`).
  `egr.msu.edu` and `www.egr.msu.edu` count as the same site; output is always `https://www.`.
* Keeps pages that return HTTP 200 HTML, are not marked `noindex`, and land inside the folder
  (uses the page's canonical URL when it has one).
* Skips files (PDF, images, Office docs, zip, media, csv, xml, bib, ris), login/admin/search
  pages, feeds, print views, and the publication list's export, sort and filter links.
* Drops `#anchors`, `utm_*` and `destination=` parameters; `index.php` / `index.html` become the
  folder URL; `?page=0` becomes the plain URL.
* Loads the start page 13 times, because many lab home pages show a random few
  features or profiles on each load, and some of those pages are linked nowhere else.
* Stops at the page limit (600 by default) and tells you if it hit it.

The rules live at the top of `crawler.py` if you need to change them.

## Files

* `app.py` - the web app (Flask)
* `crawler.py` - the crawler
* `excel_writer.py` - the Excel layout
* `templates/index.html` - the page
