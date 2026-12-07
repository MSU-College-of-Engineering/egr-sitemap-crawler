"""Local web app: paste site URLs, click Crawl, download the sitemap Excel file.

Run:  python app.py   then open http://127.0.0.1:5050
"""

from __future__ import annotations

import datetime as dt
import threading
import uuid
import webbrowser
from xml.sax.saxutils import escape

from flask import Flask, jsonify, render_template, request, Response, abort

from crawler import Crawler, site_name
from excel_writer import build_workbook

app = Flask(__name__)
JOBS: dict[str, dict] = {}
LOCK = threading.Lock()


def _run_job(job_id: str):
    job = JOBS[job_id]
    for i, site in enumerate(job["sites"]):
        if job["cancel"].is_set():
            site["state"] = "cancelled"
            continue
        site["state"] = "running"

        def progress(checked, found, queued, site=site):
            site.update(checked=checked, found=found, queued=queued)

        crawler = Crawler(site["url"], max_pages=job["max_pages"], progress=progress, cancel=job["cancel"])
        site["url"] = crawler.base
        try:
            res = crawler.run()
            site.update(urls=res.urls, found=len(res.urls), checked=res.pages_checked,
                        errors=res.errors[:50], hit_limit=res.hit_limit,
                        state="cancelled" if job["cancel"].is_set() else "done")
        except Exception as e:  # keep going with the next site
            site.update(state="error", errors=[str(e)])
    job["state"] = "cancelled" if job["cancel"].is_set() else "done"


@app.get("/")
def index():
    return render_template("index.html", today=dt.date.today().isoformat())


@app.post("/crawl")
def crawl():
    data = request.get_json(force=True)
    urls = [u.strip() for u in data.get("urls", "").splitlines() if u.strip()]
    if not urls:
        return jsonify(error="Enter at least one website URL."), 400
    job_id = uuid.uuid4().hex[:10]
    JOBS[job_id] = {
        "state": "running",
        "cancel": threading.Event(),
        "max_pages": max(10, min(int(data.get("max_pages") or 600), 5000)),
        "meta": {
            "date": data.get("date") or "",
            "reviewer": (data.get("reviewer") or "").strip(),
            "migrator": (data.get("migrator") or "").strip(),
        },
        "sites": [
            {"url": u, "title": site_name(u), "state": "waiting", "checked": 0,
             "found": 0, "queued": 0, "urls": [], "errors": [], "hit_limit": False}
            for u in urls
        ],
    }
    threading.Thread(target=_run_job, args=(job_id,), daemon=True).start()
    return jsonify(job=job_id)


@app.get("/status/<job_id>")
def status(job_id):
    job = JOBS.get(job_id) or abort(404)
    return jsonify(
        state=job["state"],
        sites=[{k: s[k] for k in ("url", "title", "state", "checked", "found", "queued", "hit_limit")}
               | {"urls": s["urls"] if s["state"] in ("done", "cancelled") else [],
                  "errors": s["errors"][:10]}
               for s in job["sites"]],
    )


@app.post("/cancel/<job_id>")
def cancel(job_id):
    job = JOBS.get(job_id) or abort(404)
    job["cancel"].set()
    return jsonify(ok=True)


def _parse_date(value: str):
    try:
        return dt.date.fromisoformat(value)
    except (TypeError, ValueError):
        return value or None


@app.get("/download/<job_id>.xlsx")
def download_xlsx(job_id):
    job = JOBS.get(job_id) or abort(404)
    meta = job["meta"]
    sites = [{"title": s["title"], "urls": s["urls"]} for s in job["sites"] if s["urls"]]
    if not sites:
        abort(404)
    data = build_workbook(sites, _parse_date(meta["date"]), meta["reviewer"], meta["migrator"])
    name = sites[0]["title"].lower() if len(sites) == 1 else "sitemaps"
    return Response(
        data,
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{name}-sitemap.xlsx"'},
    )


@app.get("/download/<job_id>/<int:idx>.xml")
def download_xml(job_id, idx):
    job = JOBS.get(job_id) or abort(404)
    if idx >= len(job["sites"]):
        abort(404)
    site = job["sites"][idx]
    body = "\n".join(f"  <url><loc>{escape(u)}</loc></url>" for u in site["urls"])
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n'
           '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + body + "\n</urlset>\n")
    return Response(xml, mimetype="application/xml",
                    headers={"Content-Disposition": f'attachment; filename="{site["title"].lower()}-sitemap.xml"'})


if __name__ == "__main__":
    port = 5050
    threading.Timer(1.0, lambda: webbrowser.open(f"http://127.0.0.1:{port}")).start()
    app.run(host="127.0.0.1", port=port, debug=False, threaded=True)
