/*
 * EGR Sitemap Crawler (in-browser version)
 *
 * Loaded by the bookmarklet on the landing page. It runs inside a page of the
 * site being crawled (e.g. https://www.egr.msu.edu/hatlab/), so requests go out
 * from the visitor's own browser and network (EGR wifi or VPN) and the browser
 * allows reading the pages because they are on the same site.
 *
 * Crawl rules match the Python app in local-app/crawler.py.
 */
(function () {
  "use strict";
  if (window.__egrSitemap) { window.__egrSitemap.show(); return; }

  var SCRIPT_SRC = (document.currentScript && document.currentScript.src) || window.__egrSitemapSrc || "";
  var TOOL_BASE = SCRIPT_SRC ? SCRIPT_SRC.split("?")[0].replace(/\/[^\/]*$/, "") : "";
  var EXCELJS_URLS = [
    TOOL_BASE ? TOOL_BASE + "/vendor/exceljs.min.js" : null,
    "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js",
  ].filter(Boolean);

  // ---------------------------------------------------------------- rules
  var HOME_REPEATS = 12; // extra loads of the start page to catch rotating blocks
  var WORKERS = 4;
  var SKIP_PATH = /\/(user|admin|search|node\/add|filter\/tips|comment\/reply|print)(\/|$|\?)|\/(rss\.xml|feed)$|\/biblio\/(export|citation)/i;
  var SKIP_QUERY = /(^|&)(sort|order|s|o|f(%5B|\[)[^=&]*)=/i;
  var FILE_EXT = /\.(pdf|jpe?g|png|gif|svg|webp|docx?|pptx?|xlsx?|zip|mp4|mov|mp3|csv|txt|xml|bib|ris)$/i;
  var DROP_PARAMS = /^(destination|utm_.*|field_.*)$/i;
  var STATUS_DEFAULT = "Not Started";

  function bareHost(h) { h = (h || "").toLowerCase(); return h.indexOf("www.") === 0 ? h.slice(4) : h; }

  function makeSite(input) {
    var u = input.trim();
    if (!/^https?:\/\//i.test(u)) u = "https://" + u;
    var p = new URL(u);
    var path = p.pathname || "/";
    if (path.slice(-1) !== "/") {
      var last = path.split("/").pop();
      path = last.indexOf(".") !== -1 ? path.slice(0, path.lastIndexOf("/") + 1) : path + "/";
    }
    var host = p.host.toLowerCase();
    if (host === "egr.msu.edu") host = "www.egr.msu.edu";
    var scheme = (p.protocol === "https:" || host.indexOf("msu.edu") !== -1) ? "https:" : p.protocol;
    var base = scheme + "//" + host + path;
    return { input: input.trim(), host: host, scheme: scheme, base: base, title: siteName(base) };
  }

  function siteName(url) {
    var parts = new URL(url).pathname.split("/").filter(Boolean);
    var name = parts.length ? parts[parts.length - 1] : bareHost(new URL(url).host).split(".")[0];
    if (name.indexOf(".") !== -1 && parts.length > 1) name = parts[parts.length - 2];
    return name.toUpperCase();
  }

  function normalize(site, url) {
    var p;
    try { p = new URL(url); } catch (e) { return null; }
    if (p.protocol !== "http:" && p.protocol !== "https:") return null;
    if (bareHost(p.host) !== bareHost(site.host)) return null;
    var params = new URLSearchParams();
    p.searchParams.forEach(function (v, k) { if (!DROP_PARAMS.test(k)) params.append(k, v); });
    var q = params.toString();
    if (q === "page=0") q = "";
    var path = (p.pathname || "/").replace(/\/index\.(php|html?)$/i, "/");
    return site.scheme + "//" + site.host + path + (q ? "?" + q : "");
  }

  function inScope(site, u) { return u === site.base.replace(/\/$/, "") || u.indexOf(site.base) === 0; }

  function shouldVisit(site, u) {
    if (!inScope(site, u)) return false;
    var p = new URL(u);
    var q = p.search.replace(/^\?/, "");
    if (FILE_EXT.test(p.pathname)) return false;
    if (SKIP_PATH.test(p.pathname + (q ? "?" + q : ""))) return false;
    if (q && SKIP_QUERY.test(q)) return false;
    return true;
  }

  // Requests must go to this page's own origin (same host, maybe without www).
  function requestUrl(u) {
    var p = new URL(u);
    return location.origin + p.pathname + p.search;
  }

  function fetchPage(site, u) {
    return fetch(requestUrl(u), { credentials: "same-origin", redirect: "follow" }).then(function (r) {
      var ctype = r.headers.get("content-type") || "";
      if (r.status !== 200 || ctype.indexOf("text/html") === -1) {
        return { final: null, links: [], err: (r.status === 200 || r.status === 404) ? null : u + " -> HTTP " + r.status };
      }
      return r.text().then(function (html) {
        var finalUrl = normalize(site, r.url) || u;
        var doc = new DOMParser().parseFromString(html, "text/html");
        var links = [];
        doc.querySelectorAll("a[href]").forEach(function (a) {
          var href = (a.getAttribute("href") || "").trim();
          if (!href || /^(#|mailto:|tel:|javascript:)/i.test(href)) return;
          var abs; try { abs = new URL(href, r.url).href; } catch (e) { return; }
          var n = normalize(site, abs.split("#")[0]);
          if (n) links.push(n);
        });
        var robots = doc.querySelector('meta[name="robots" i]');
        if (robots && /noindex/i.test(robots.getAttribute("content") || "")) return { final: null, links: links };
        var canon = doc.querySelector('link[rel~="canonical"]');
        if (canon && canon.getAttribute("href")) {
          var c; try { c = normalize(site, new URL(canon.getAttribute("href"), r.url).href); } catch (e) { c = null; }
          if (c && inScope(site, c)) finalUrl = c;
        }
        if (!inScope(site, finalUrl)) return { final: null, links: links };
        return { final: finalUrl, links: links };
      });
    }, function (e) {
      return { final: null, links: [], err: u + " -> " + (e && e.name || "error") };
    });
  }

  function sortUrls(urls, base) {
    var baseNoSlash = base.replace(/\/$/, "");
    var set = {};
    urls.forEach(function (u) { set[u === baseNoSlash ? base : u] = 1; });
    var hasBase = !!set[base];
    delete set[base];
    var rest = Object.keys(set).sort(function (a, b) {
      var x = a.slice(base.length).toLowerCase(), y = b.slice(base.length).toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    });
    return (hasBase ? [base] : []).concat(rest);
  }

  function crawl(site, maxPages, onProgress, control) {
    var seen = {}; seen[site.base] = 1;
    var queue = [];
    for (var i = 0; i <= HOME_REPEATS; i++) queue.push(site.base);
    var kept = {}, checked = 0, active = 0, errors = [], hitLimit = false;
    return new Promise(function (resolve) {
      var finished = false;
      function done() {
        if (finished) return; finished = true;
        resolve({ urls: sortUrls(Object.keys(kept), site.base), checked: Math.max(0, checked - HOME_REPEATS), errors: errors, hitLimit: hitLimit });
      }
      function pump() {
        if (control.stop) { if (active === 0) done(); return; }
        while (queue.length && active < WORKERS && checked + active < maxPages + HOME_REPEATS) {
          var u = queue.shift();
          active++;
          fetchPage(site, u).then(function (res) {
            if (res.err) errors.push(res.err);
            if (res.final) { kept[res.final] = 1; seen[res.final] = 1; }
            res.links.forEach(function (l) {
              if (!seen[l] && shouldVisit(site, l)) { seen[l] = 1; queue.push(l); }
            });
          }).then(function () {
            active--; checked++;
            onProgress({ checked: Math.max(0, checked - HOME_REPEATS), found: Object.keys(kept).length, queued: queue.length });
            pump();
          });
        }
        if (active === 0) { if (queue.length) hitLimit = true; done(); }
      }
      pump();
    });
  }

  // ---------------------------------------------------------------- Excel
  var excelPromise = null;
  function loadExcelJS() {
    if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
    if (excelPromise) return excelPromise;
    excelPromise = EXCELJS_URLS.reduce(function (prev, src) {
      return prev.catch(function () {
        return new Promise(function (res, rej) {
          var s = document.createElement("script");
          s.src = src;
          s.onload = function () { window.ExcelJS ? res(window.ExcelJS) : rej(new Error("ExcelJS missing")); };
          s.onerror = function () { rej(new Error("could not load " + src)); };
          document.head.appendChild(s);
        });
      });
    }, Promise.reject(new Error("start")));
    return excelPromise;
  }

  function safeTabName(name, taken) {
    name = (name.replace(/[\[\]\:\*\?\/\\]/g, "-").replace(/^'+|'+$/g, "") || "Sitemap").slice(0, 31);
    var candidate = name, n = 2;
    while (taken[candidate.toLowerCase()]) {
      var suffix = " (" + n + ")";
      candidate = name.slice(0, 31 - suffix.length) + suffix; n++;
    }
    taken[candidate.toLowerCase()] = 1;
    return candidate;
  }

  function buildWorkbook(sites, meta) {
    return loadExcelJS().then(function (ExcelJS) {
      var wb = new ExcelJS.Workbook();
      var taken = {};
      var thin = { style: "thin", color: { argb: "FF000000" } };
      var box = { top: thin, left: thin, bottom: thin, right: thin };
      sites.forEach(function (s) {
        var ws = wb.addWorksheet(safeTabName(s.title, taken));
        ws.getColumn(1).width = 30; ws.getColumn(2).width = 28; ws.getColumn(3).width = 22;
        ws.getCell("A1").value = s.title;
        ws.getCell("A1").font = { name: "Calibri", size: 14, bold: true };
        [["Migration Start Date", meta.date], ["Internal Reviewer", meta.reviewer], ["Content Migration", meta.migrator]]
          .forEach(function (pair, i) {
            var row = i + 2;
            ws.getCell(row, 1).value = pair[0];
            ws.getCell(row, 1).font = { name: "Calibri", size: 11, bold: true };
            if (pair[1]) ws.getCell(row, 2).value = pair[1];
          });
        if (meta.date instanceof Date) {
          ws.getCell("B2").numFmt = "m/d/yyyy";
          ws.getCell("B2").alignment = { horizontal: "right" };
        }
        ws.getCell("A6").value = "Sitemap";
        ws.getCell("A6").font = { name: "Calibri", size: 11, bold: true };
        ["URL", "DEV URL", "Status"].forEach(function (h, i) {
          var c = ws.getCell(7, i + 1);
          c.value = h; c.font = { name: "Calibri", size: 11, bold: true }; c.border = box;
        });
        s.urls.forEach(function (url, i) {
          var c = ws.getCell(8 + i, 1);
          c.value = { text: url, hyperlink: url };
          c.font = { name: "Calibri", size: 11, color: { argb: "FF0563C1" }, underline: true };
          ws.getCell(8 + i, 3).value = STATUS_DEFAULT;
        });
      });
      return wb.xlsx.writeBuffer();
    });
  }

  function xmlFor(urls) {
    var esc = function (s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); };
    return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      urls.map(function (u) { return "  <url><loc>" + esc(u) + "</loc></url>"; }).join("\n") + "\n</urlset>\n";
  }

  function saveFile(data, filename, type) {
    var blob = new Blob([data], { type: type });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }

  // ---------------------------------------------------------------- panel UI
  var host = document.createElement("div");
  host.id = "egr-sitemap-crawler";
  host.style.cssText = "position:fixed;top:16px;right:16px;z-index:2147483647;";
  var root = host.attachShadow({ mode: "open" });
  root.innerHTML = [
    "<style>",
    ":host{all:initial}",
    "*{box-sizing:border-box}",
    ".panel{width:min(440px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto;background:#fff;color:#1d2327;",
    "border:1px solid #d9e0dd;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.25);",
    "font:14px/1.45 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif}",
    "header{background:#18453b;color:#fff;padding:12px 14px;display:flex;align-items:center;justify-content:space-between;border-radius:12px 12px 0 0}",
    "header b{font-size:15px;font-weight:600}",
    "header button{background:none;border:0;color:#fff;font-size:20px;line-height:1;cursor:pointer;padding:2px 6px}",
    ".body{padding:14px;display:grid;gap:10px}",
    "label{display:block;font-weight:600;font-size:12px;margin-bottom:4px;color:#33403b}",
    "textarea,input{width:100%;font:inherit;padding:7px 9px;border:1px solid #cfd8d4;border-radius:7px;color:#1d2327;background:#fff}",
    "textarea{min-height:70px;font:12.5px/1.5 ui-monospace,Menlo,Consolas,monospace}",
    ".grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}",
    ".row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}",
    "button.btn{font:inherit;font-weight:600;border:0;border-radius:7px;padding:8px 14px;cursor:pointer}",
    ".primary{background:#18453b;color:#fff}.primary:hover{background:#10352d}",
    ".secondary{background:#e6ecea;color:#1d2327}",
    "button:disabled{opacity:.5;cursor:default}",
    ".msg{font-size:12.5px;color:#a12a2a}",
    ".site{border-top:1px solid #e3e8e6;padding-top:8px}",
    ".site .top{display:flex;justify-content:space-between;gap:8px;align-items:baseline}",
    ".pill{font-size:11px;font-weight:600;padding:1px 8px;border-radius:99px;background:#eef1f0}",
    ".running{background:#e4f3ee;color:#0b7a5b}.done{background:#18453b;color:#fff}.bad{background:#f9e5e5;color:#a12a2a}",
    ".small{font-size:12px;color:#5d6a70}",
    ".note{font-size:12px;color:#9a5b00}",
    "a.link{color:#0b7a5b;font-size:12px;cursor:pointer;text-decoration:underline}",
    "</style>",
    '<div class="panel">',
    "<header><b>EGR Sitemap Crawler</b><button title=\"Close\" data-x>&times;</button></header>",
    '<div class="body">',
    '<div><label>Website URLs (one per line, each becomes a tab)</label><textarea data-urls></textarea></div>',
    '<div class="grid">',
    '<div><label>Migration Start Date</label><input type="date" data-date></div>',
    '<div><label>Page limit per site</label><input type="number" min="10" max="5000" value="600" data-max></div>',
    '<div><label>Internal Reviewer</label><input data-reviewer placeholder="ASHLEY"></div>',
    '<div><label>Content Migration</label><input data-migrator placeholder="SIDDHESH"></div>',
    "</div>",
    '<div class="row"><button class="btn primary" data-go>Crawl</button><button class="btn secondary" data-stop disabled>Stop</button>',
    '<button class="btn primary" data-dl style="display:none">Download Excel</button><span class="msg" data-msg></span></div>',
    '<div data-results></div>',
    '<div class="small">Runs in this tab on your connection; keep it open until the crawl finishes.</div>',
    "</div></div>",
  ].join("");
  document.documentElement.appendChild(host);

  var $ = function (sel) { return root.querySelector(sel); };
  var urlsBox = $("[data-urls]"), goBtn = $("[data-go]"), stopBtn = $("[data-stop]"), dlBtn = $("[data-dl]");
  var msg = $("[data-msg]"), results = $("[data-results]");

  // Prefill with the folder of the page this was opened on, e.g. /hatlab/
  var firstSeg = location.pathname.split("/").filter(Boolean)[0];
  urlsBox.value = location.origin.replace("://egr.msu.edu", "://www.egr.msu.edu") + "/" + (firstSeg && firstSeg.indexOf(".") === -1 ? firstSeg + "/" : "");
  try {
    var saved = JSON.parse(localStorage.getItem("egrSitemapMeta") || "{}");
    if (saved.reviewer) $("[data-reviewer]").value = saved.reviewer;
    if (saved.migrator) $("[data-migrator]").value = saved.migrator;
    if (saved.date) $("[data-date]").value = saved.date;
  } catch (e) { /* storage unavailable */ }

  var control = { stop: false };
  var lastRun = null;

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  function renderSite(s) {
    if (!s.node) { s.node = el("div", "site"); results.appendChild(s.node); }
    var n = s.node; n.textContent = "";
    var top = el("div", "top");
    top.appendChild(el("b", null, s.title));
    var state = s.state === "done" && !s.urls.length ? "no pages" : s.state;
    top.appendChild(el("span", "pill " + (state === "done" ? "done" : state === "running" ? "running" : (state === "no pages" || state === "error") ? "bad" : ""), state));
    n.appendChild(top);
    n.appendChild(el("div", "small", s.base));
    n.appendChild(el("div", "small", s.found + " pages found, " + s.checked + " checked" + (s.state === "running" ? ", " + s.queued + " queued" : "")));
    if (s.hitLimit) n.appendChild(el("div", "note", "Stopped at the page limit; raise it and crawl again for the full list."));
    if (s.error) n.appendChild(el("div", "note", s.error));
    if (s.urls.length) {
      var a = el("a", "link", "Download XML");
      a.onclick = function () { saveFile(xmlFor(s.urls), s.title.toLowerCase() + "-sitemap.xml", "application/xml"); };
      n.appendChild(a);
    }
  }

  goBtn.onclick = function () {
    msg.textContent = "";
    var lines = urlsBox.value.split("\n").map(function (l) { return l.trim(); }).filter(Boolean);
    if (!lines.length) { msg.textContent = "Enter at least one website URL."; return; }
    var sites = [];
    for (var i = 0; i < lines.length; i++) {
      var s;
      try { s = makeSite(lines[i]); } catch (e) { msg.textContent = "Not a valid URL: " + lines[i]; return; }
      if (bareHost(s.host) !== bareHost(location.host)) {
        msg.textContent = "Open a page on " + s.host + " first, then click the bookmark there. (" + lines[i] + ")";
        return;
      }
      s.state = "waiting"; s.found = 0; s.checked = 0; s.queued = 0; s.urls = [];
      sites.push(s);
    }
    var meta = {
      dateStr: $("[data-date]").value,
      reviewer: $("[data-reviewer]").value.trim(),
      migrator: $("[data-migrator]").value.trim(),
    };
    try { localStorage.setItem("egrSitemapMeta", JSON.stringify({ date: meta.dateStr, reviewer: meta.reviewer, migrator: meta.migrator })); } catch (e) { /* ignore */ }
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(meta.dateStr);
    meta.date = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
    var maxPages = Math.max(10, Math.min(parseInt($("[data-max]").value, 10) || 600, 5000));

    results.textContent = ""; dlBtn.style.display = "none";
    goBtn.disabled = true; stopBtn.disabled = false; control = { stop: false };
    sites.forEach(renderSite);

    sites.reduce(function (p, s) {
      return p.then(function () {
        if (control.stop) { s.state = "cancelled"; renderSite(s); return; }
        s.state = "running"; renderSite(s);
        return crawl(s, maxPages, function (pr) { s.found = pr.found; s.checked = pr.checked; s.queued = pr.queued; renderSite(s); }, control)
          .then(function (res) {
            s.urls = res.urls; s.found = res.urls.length; s.checked = res.checked; s.hitLimit = res.hitLimit;
            if (res.errors.length) s.error = res.errors.length + " page(s) could not be fetched (e.g. " + res.errors[0] + ")";
            s.state = control.stop ? "cancelled" : "done"; renderSite(s);
          });
      });
    }, Promise.resolve()).then(function () {
      goBtn.disabled = false; stopBtn.disabled = true;
      var ok = sites.filter(function (s) { return s.urls.length; });
      lastRun = { sites: ok, meta: meta };
      if (ok.length) {
        dlBtn.style.display = "";
        dlBtn.textContent = "Download Excel (" + ok.length + " tab" + (ok.length > 1 ? "s" : "") + ")";
      } else {
        msg.textContent = "No pages found. Check the URL and that you are on EGR wifi or the VPN.";
      }
    });
  };

  stopBtn.onclick = function () { control.stop = true; stopBtn.disabled = true; };

  dlBtn.onclick = function () {
    if (!lastRun) return;
    dlBtn.disabled = true; msg.textContent = "";
    buildWorkbook(lastRun.sites, lastRun.meta).then(function (buf) {
      var name = lastRun.sites.length === 1 ? lastRun.sites[0].title.toLowerCase() : "sitemaps";
      saveFile(buf, name + "-sitemap.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    }).catch(function (e) {
      msg.textContent = "Could not build the Excel file: " + e.message;
    }).then(function () { dlBtn.disabled = false; });
  };

  $("[data-x]").onclick = function () { host.style.display = "none"; };

  window.__egrSitemap = {
    show: function () { host.style.display = ""; },
    // exposed for testing
    _internal: { makeSite: makeSite, normalize: normalize, shouldVisit: shouldVisit, crawl: crawl, buildWorkbook: buildWorkbook, root: root },
  };
})();
