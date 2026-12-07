"""Writes sitemaps into an Excel workbook laid out like the TART tab of the
research website migration tracker:

    A1  <SITE TITLE>                 (bold, 14 pt)
    A2  Migration Start Date   B2  <date>
    A3  Internal Reviewer      B3  <name>
    A4  Content Migration      B4  <name>
    A6  Sitemap
    A7  URL | DEV URL | Status        (bold, boxed)
    A8… one row per page: URL (clickable) | blank | Not Started
"""

from __future__ import annotations

import datetime as dt
import io
import re

from openpyxl import Workbook
from openpyxl.styles import Border, Font, Side, Alignment

THIN = Side(style="thin", color="000000")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
BOLD = Font(name="Calibri", size=11, bold=True)
TITLE = Font(name="Calibri", size=14, bold=True)
LINK = Font(name="Calibri", size=11, color="0563C1", underline="single")
STATUS_DEFAULT = "Not Started"


def safe_tab_name(name: str, taken: set[str]) -> str:
    name = re.sub(r"[\[\]\:\*\?\/\\]", "-", name).strip("'") or "Sitemap"
    name = name[:31]
    candidate, n = name, 2
    while candidate.lower() in {t.lower() for t in taken}:
        suffix = f" ({n})"
        candidate = name[: 31 - len(suffix)] + suffix
        n += 1
    return candidate


def add_sitemap_sheet(wb: Workbook, title: str, urls: list[str], start_date=None,
                      reviewer: str = "", migrator: str = "", tab_name: str | None = None):
    ws = wb.create_sheet(safe_tab_name(tab_name or title, set(wb.sheetnames)))

    ws["A1"] = title
    ws["A1"].font = TITLE
    for row, (label, value) in enumerate(
        [("Migration Start Date", start_date), ("Internal Reviewer", reviewer), ("Content Migration", migrator)],
        start=2,
    ):
        ws.cell(row=row, column=1, value=label).font = BOLD
        cell = ws.cell(row=row, column=2, value=value if value not in ("", None) else None)
        if isinstance(value, (dt.date, dt.datetime)):
            cell.number_format = "m/d/yyyy"
    ws["A6"] = "Sitemap"
    ws["A6"].font = BOLD

    for col, header in enumerate(["URL", "DEV URL", "Status"], start=1):
        c = ws.cell(row=7, column=col, value=header)
        c.font = BOLD
        c.border = BOX

    for i, url in enumerate(urls, start=8):
        c = ws.cell(row=i, column=1, value=url)
        c.hyperlink = url
        c.font = LINK
        ws.cell(row=i, column=3, value=STATUS_DEFAULT)

    ws.column_dimensions["A"].width = 30
    ws.column_dimensions["B"].width = 28
    ws.column_dimensions["C"].width = 22
    ws["B2"].alignment = Alignment(horizontal="right")
    return ws


def build_workbook(sites: list[dict], start_date=None, reviewer="", migrator="") -> bytes:
    """sites: [{'title': 'HATLAB', 'urls': [...]}, ...] -> .xlsx bytes (one tab per site)."""
    wb = Workbook()
    wb.remove(wb.active)
    for s in sites:
        add_sitemap_sheet(wb, s["title"], s["urls"], start_date, reviewer, migrator, s.get("tab"))
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
