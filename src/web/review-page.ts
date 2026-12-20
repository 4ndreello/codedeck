/** Local staged/unstaged review UI served by `codedeck review`.
 *
 * Rendered inside the console shell. Self-contained page (no external requests besides `api/review`): file
 * tree on the left, unified diff on the right, per-line comment boxes
 * with a "copy markdown" export (`file:line` + quoted code + free text).
 * Drafts persist in localStorage; nothing is sent anywhere.
 */
import { renderShell } from "./shell.js";

const REVIEW_CSS = `
  .review-head { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: 12px;
    padding: 12px 16px; background: var(--bg); border-bottom: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
    backdrop-filter: blur(10px); flex-wrap: wrap; }
  .review-head h1 { font-size: 15px; margin: 0; }
  .review-head h1 .live { display: inline-block; width: 8px; height: 8px; border-radius: 99px; background: var(--blue); margin-right: 8px; }
  #meta { font-size: 12px; color: var(--text-dim); }
  #meta b { color: var(--text); }
  .review-head .spacer { flex: 1; }
  .review-head input[type="search"] { background: color-mix(in srgb, var(--text) 6%, transparent); border: 1px solid color-mix(in srgb, var(--text) 12%, transparent);
    border-radius: 8px; color: var(--text); padding: 6px 10px; font-size: 12.5px; font-family: inherit; width: 200px; }
  .review-head button { border: 1px solid color-mix(in srgb, var(--text) 14%, transparent); background: color-mix(in srgb, var(--blue) 25%, transparent); color: var(--text);
    border-radius: 8px; padding: 7px 12px; cursor: pointer; font-family: inherit; font-size: 12.5px; }
  .review-head button.ghost { background: transparent; }
  .review-head button:hover { border-color: color-mix(in srgb, var(--text) 30%, transparent); }
  #layout { display: flex; align-items: flex-start; }
  #files { position: sticky; top: 57px; align-self: flex-start; width: 280px; max-height: calc(100vh - 57px); overflow-y: auto;
    border-right: 1px solid color-mix(in srgb, var(--text) 8%, transparent); padding: 12px; flex-shrink: 0; }
  #files h2 { font-size: 11px; letter-spacing: .06em; color: var(--text-dim); margin: 0 0 8px; }
  #files ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  #files li a { display: flex; gap: 8px; align-items: baseline; font-size: 12.5px; color: var(--text-muted);
    text-decoration: none; padding: 5px 8px; border-radius: 7px; word-break: break-all; }
  #files li a:hover { background: color-mix(in srgb, var(--text) 6%, transparent); }
  #files li a.hasComments { color: var(--text); }
  .st { font-size: 10.5px; font-weight: 700; width: 14px; flex-shrink: 0; text-align: center; }
  .st.M { color: var(--amber); } .st.A { color: var(--green); } .st.D { color: var(--red); } .st.R { color: var(--blue); }
  .cnt { margin-left: auto; font-size: 10.5px; background: color-mix(in srgb, var(--blue) 30%, transparent); border-radius: 99px;
    padding: 1px 7px; flex-shrink: 0; }
  #main { flex: 1; min-width: 0; padding: 16px 20px 60px; }
  .file { border: 1px solid color-mix(in srgb, var(--text) 10%, transparent); border-radius: 12px; margin-bottom: 18px; overflow: hidden; }
  .file > h3 { margin: 0; padding: 10px 14px; font-size: 13px; background: color-mix(in srgb, var(--text) 4%, transparent);
    display: flex; gap: 10px; align-items: baseline; word-break: break-all; }
  .file > h3 .old { color: var(--text-dim); font-weight: 400; font-size: 12px; }
  .file > h3 { padding: 0; }
  .file > h3 .ftoggle { display: flex; gap: 10px; align-items: baseline; width: 100%; padding: 10px 14px; border: 0; background: none;
    color: inherit; font: inherit; text-align: left; word-break: break-all; cursor: pointer; }
  .file > h3 .ftoggle .chev { align-self: center; flex-shrink: 0; color: var(--text-dim); transition: transform 160ms ease; }
  .file > h3 .ftoggle[aria-expanded="true"] .chev { transform: rotate(90deg); }
  .file > h3 .ftoggle .lines-n { margin-left: auto; flex-shrink: 0; color: var(--text-dim); font-weight: 400; font-size: 12px; }
  .file.folded > :not(h3) { display: none; }
  .hunkhead { padding: 4px 14px; font-size: 11.5px; color: var(--text-dim); background: color-mix(in srgb, var(--text) 2%, transparent);
    font-family: var(--font-mono); }
  table.diff { width: 100%; border-collapse: collapse; font-family: var(--font-mono);
    font-size: 12px; line-height: 1.55; }
  table.diff td { padding: 0 10px; vertical-align: top; white-space: pre-wrap; word-break: break-word; }
  td.no { width: 44px; min-width: 44px; text-align: right; color: var(--text-dim); user-select: none; cursor: pointer; }
  td.no:hover { color: var(--text); background: color-mix(in srgb, var(--blue) 25%, transparent); }
  tr.add td.code { background: color-mix(in srgb, var(--green) 10%, transparent); }
  tr.del td.code { background: color-mix(in srgb, var(--red) 10%, transparent); }
  tr.add td.no.new { color: var(--green); } tr.del td.no.old { color: var(--red); }
  .tok-k { color: var(--code-keyword); }
  .tok-s { color: var(--code-string); }
  .tok-c { color: var(--code-comment); font-style: italic; }
  .tok-n { color: var(--code-number); }
  .tok-f { color: var(--code-function); }
  .sign { color: var(--text-dim); user-select: none; }
  tr.chg td.code { background: color-mix(in srgb, var(--amber) 6%, transparent); }
  .wd, .wd-del { border-radius: 3px; }
  .wd { background: color-mix(in srgb, var(--green) 38%, transparent); }
  .wd-del { background: color-mix(in srgb, var(--red) 38%, transparent); text-decoration: line-through; }
  tr.cbox td { padding: 8px 12px 10px 54px; background: color-mix(in srgb, var(--blue) 7%, transparent); }
  .cbox textarea { width: 100%; min-height: 64px; background: color-mix(in srgb, var(--text) 6%, transparent);
    border: 1px solid color-mix(in srgb, var(--text) 14%, transparent); border-radius: 8px; color: var(--text);
    padding: 8px 10px; font-size: 12.5px; font-family: inherit; resize: vertical; }
  .cbox .cbox-row { display: flex; gap: 8px; margin-top: 8px; align-items: center; flex-wrap: wrap; }
  .cbox button { border: 1px solid color-mix(in srgb, var(--text) 14%, transparent); background: color-mix(in srgb, var(--blue) 25%, transparent); color: var(--text);
    border-radius: 8px; padding: 6px 12px; cursor: pointer; font-family: inherit; font-size: 12px; }
  .cbox button.ghost { background: transparent; }
  .cbox .ok { font-size: 11.5px; color: var(--green); }
  .hasNote td.no { text-decoration: underline dotted; text-underline-offset: 3px; }
  tr.sel td.code { background: color-mix(in srgb, var(--blue) 20%, transparent); }
  tr.sel td.no { background: color-mix(in srgb, var(--blue) 35%, transparent); color: var(--text); }
  tr.thread td { padding: 6px 12px 10px 54px; }
  .threadbox { border: 1px solid color-mix(in srgb, var(--text) 12%, transparent); border-radius: 10px; background: color-mix(in srgb, var(--text) 3%, transparent); overflow: hidden; }
  .threadbox .thead { padding: 7px 12px; font-size: 11.5px; color: var(--text-dim); border-bottom: 1px solid color-mix(in srgb, var(--text) 8%, transparent); }
  .threadbox .tbody { padding: 9px 12px; font-size: 12.5px; white-space: pre-wrap; word-break: break-word; }
  .threadbox .trow { display: flex; gap: 8px; padding: 0 12px 10px; }
  .threadbox button { border: 1px solid color-mix(in srgb, var(--text) 14%, transparent); background: transparent; color: var(--text-muted);
    border-radius: 7px; padding: 4px 10px; cursor: pointer; font-family: inherit; font-size: 11.5px; }
  .threadbox button:hover { color: var(--text); border-color: color-mix(in srgb, var(--text) 30%, transparent); }
  #empty, #error { max-width: 640px; margin: 60px auto; text-align: center; color: var(--text-dim); font-size: 14px; }
  #error { color: var(--red); }
  #toast { position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); background: var(--surface-selected);
    border: 1px solid color-mix(in srgb, var(--text) 15%, transparent); border-radius: 10px; padding: 8px 16px; font-size: 12.5px;
    display: none; z-index: 50; }
  @media (max-width: 800px) { #files { display: none; } }
  /* On a phone the console bar holds the top 57px; the header sticks under it. */
  @media (max-width: 767px) { .review-head { top: 57px; } }
`;

const REVIEW_BODY = `<header class="review-head">
  <h1><span class="live"></span>Review changes</h1>
  <span id="meta">loading…</span>
  <span class="spacer"></span>
  <input id="filter" type="search" placeholder="filter files…" aria-label="Filter files">
  <button id="foldAll" type="button" class="ghost" title="Fold or unfold every file">Collapse all</button>
  <button id="copyAll" type="button" title="Copy every comment as markdown">Copy all (<span id="nComments">0</span>)</button>
</header>
<div id="layout">
  <nav id="files" aria-label="Files"><h2>FILES</h2><ul id="fileList"></ul></nav>
  <div id="main"></div>
</div>
<div id="toast" role="status"></div>`;

/** The page script, exported so tests can run it without the shell's own script. */
export const REVIEW_SCRIPT = `
"use strict";
var main = document.getElementById("main");
var meta = document.getElementById("meta");
var fileList = document.getElementById("fileList");
var toastEl = document.getElementById("toast");
var toastTimer = null;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.style.display = "block";
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { toastEl.style.display = "none"; }, 2200);
}
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function langOf(p) {
  var b = p.split("/").pop() || p;
  if (b === "Dockerfile" || b.indexOf("Dockerfile.") === 0) return "dockerfile";
  var i = b.lastIndexOf(".");
  if (i < 0) return "";
  var ext = b.slice(i + 1).toLowerCase();
  var map = { ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", mjs: "js", cjs: "js", mts: "ts", cts: "ts",
    py: "py", go: "go", rs: "rust", java: "java", rb: "ruby", php: "php", swift: "swift", kt: "kotlin",
    cs: "csharp", c: "c", h: "c", cpp: "cpp", hpp: "cpp", css: "css", scss: "scss", html: "html",
    xml: "xml", json: "json", yaml: "yaml", yml: "yaml", toml: "toml", md: "md", sh: "bash", sql: "sql" };
  return map[ext] || "";
}
/* Minimal inline syntax highlight (kept dependency-free so the page stays
 * self-contained/offline): single-pass tokenizer, strings before comments so
 * "//" inside a string is not a comment. md/plain stays uncolored. */
var HI_C = /(\\/\\*[\\s\\S]*?\\*\\/|<!--[\\s\\S]*?-->)|("(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\.)*\`)|(\\/\\/[^\\n]*)|\\b(\\d+(?:\\.\\d+)?)\\b|\\b(break|case|catch|class|const|continue|def|delete|do|else|elif|enum|export|extends|false|finally|for|from|function|if|import|in|instanceof|interface|let|new|null|return|struct|switch|this|throw|true|try|type|typeof|var|void|while|with|as|async|await|fn|impl|match|mut|pub|self|package|func|go|defer|nil|lambda|pass|raise|yield|private|public|protected|static|final|int|float|double|char|boolean|string|number|select|chan)\\b|([A-Za-z_$][\\w$]*)(?=\\()/g;
var HI_H = /("""[\\s\\S]*?"""|"(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\.)*\`)|(#[^\\n]*)|\\b(\\d+(?:\\.\\d+)?)\\b|\\b(break|case|catch|class|const|continue|def|delete|do|else|elif|enum|export|extends|false|finally|for|from|function|if|import|in|instanceof|interface|let|new|null|return|struct|switch|this|throw|true|try|type|typeof|var|void|while|with|as|async|await|fn|impl|match|mut|pub|self|package|func|go|defer|nil|lambda|pass|raise|yield|private|public|protected|static|final|int|float|double|char|boolean|string|number|select|chan)\\b|([A-Za-z_$][\\w$]*)(?=\\()/g;
function hi(code, lang) {
  if (!code) return "";
  if (!lang || lang === "md") return esc(code);
  var hash = lang === "py" || lang === "bash" || lang === "yaml" || lang === "toml" || lang === "ruby" || lang === "dockerfile";
  var re = hash ? HI_H : HI_C;
  re.lastIndex = 0;
  var out = "", last = 0, m, cls;
  while ((m = re.exec(code))) {
    out += esc(code.slice(last, m.index));
    if (hash) cls = m[1] ? "tok-s" : m[2] ? "tok-c" : m[3] ? "tok-n" : m[4] ? "tok-k" : "tok-f";
    else cls = m[1] ? "tok-c" : m[2] ? "tok-s" : m[3] ? "tok-c" : m[4] ? "tok-n" : m[5] ? "tok-k" : "tok-f";
    out += '<span class="' + cls + '">' + esc(m[0]) + "</span>";
    last = m.index + m[0].length;
  }
  return out + esc(code.slice(last));
}
/* Merged word-diff for paired del/add lines (same count in one change block):
 * one row per line number: removed tokens struck (.wd-del), added (.wd).
 * Token-count cap falls back to plain highlight on minified-line pairs. */
function toks(s) {
  var parts = String(s).match(/\\w+|\\s+|[^\\w\\s]/g) || [];
  var out = [], pos = 0, k;
  for (k = 0; k < parts.length; k++) { out.push({ t: parts[k], s: pos, e: pos + parts[k].length }); pos += parts[k].length; }
  return out;
}
function mergeWords(oldCode, newCode, lang) {
  var A = toks(oldCode), B = toks(newCode);
  if (!A.length || !B.length) return hi(newCode, lang);
  if (A.length * B.length > 10000) return hi(newCode, lang);
  var n = A.length, m = B.length, i, j;
  var len = [];
  for (i = 0; i <= n; i++) { len.push([]); for (j = 0; j <= m; j++) len[i].push(0); }
  for (i = n - 1; i >= 0; i--) {
    for (j = m - 1; j >= 0; j--) {
      len[i][j] = A[i].t === B[j].t ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
  }
  var fa = [], fb = [];
  for (i = 0; i < n; i++) fa.push(true);
  for (j = 0; j < m; j++) fb.push(true);
  i = 0; j = 0;
  while (i < n && j < m) {
    if (A[i].t === B[j].t) { fa[i] = false; fb[j] = false; i++; j++; }
    else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  var out = "";
  i = 0; j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && !fa[i] && !fb[j]) {
      var ei = i, ej = j;
      while (ei < n && ej < m && !fa[ei] && !fb[ej]) { ei++; ej++; }
      out += hi(newCode.slice(B[j].s, B[ej - 1].e), lang);
      i = ei; j = ej;
    } else {
      var oi = i, oj = j;
      while (i < n && fa[i]) i++;
      while (j < m && fb[j]) j++;
      if (oi < i) out += '<span class="wd-del">' + hi(oldCode.slice(A[oi].s, A[i - 1].e), lang) + "</span>";
      if (oj < j) out += '<span class="wd">' + hi(newCode.slice(B[oj].s, B[j - 1].e), lang) + "</span>";
    }
  }
  return out;
}
/* Drafts: key codedeck-review:<repo>:<file>:<line>[-<endLine>] -> { code, body, deleted } */
var REPO = new URLSearchParams(location.search).get("repo") || "";
var DRAFT_PREFIX = "codedeck-review:" + REPO + ":";
/* Files folded as read, per repository. A file folds again on the next visit
 * only while its diff is the same, so a file that changed opens by itself. */
var FOLD_KEY = "codedeck.review.folded:" + REPO;
function fileSignature(f) {
  // A short hash of every line, so an edit that keeps the line count still counts.
  var hash = 5381;
  var text = f.status + "|" + (f.hunks || []).map(function (hu) {
    return hu.header + "|" + (hu.lines || []).map(function (ln) { return ln.type + ":" + ln.text; }).join("|");
  }).join("|");
  for (var i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return hash.toString(36) + "." + text.length;
}
function readFolded() {
  try {
    var parsed = JSON.parse(localStorage.getItem(FOLD_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (e) { return {}; }
}
function isFileFolded(f) { return readFolded()[f.path] === fileSignature(f); }
function setFileFolded(f, folded) {
  var map = readFolded();
  if (folded) map[f.path] = fileSignature(f);
  else delete map[f.path];
  try { localStorage.setItem(FOLD_KEY, JSON.stringify(map)); } catch (e) {}
}
var shownFiles = [];
function foldFile(entry, folded) {
  entry.sec.className = folded ? "file folded" : "file";
  entry.button.setAttribute("aria-expanded", folded ? "false" : "true");
  setFileFolded(entry.file, folded);
  refreshFoldAll();
}
/* Files the filter box leaves on screen; Collapse all acts on these alone. */
function visibleFiles() {
  return shownFiles.filter(function (entry) { return entry.sec.style.display !== "none"; });
}
function refreshFoldAll() {
  var visible = visibleFiles();
  var all = visible.length > 0 && visible.every(function (entry) { return entry.sec.className === "file folded"; });
  var button = document.getElementById("foldAll");
  button.textContent = all ? "Expand all" : "Collapse all";
  button.hidden = visible.length === 0;
}
function draftKey(file, line, endLine) { return DRAFT_PREFIX + file + ":" + line + (endLine && endLine !== line ? "-" + endLine : ""); }
function loadDraft(file, line, endLine) {
  try {
    var raw = localStorage.getItem(draftKey(file, line, endLine));
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
function saveDraft(file, line, val, endLine) {
  try {
    if (!val || !val.body) localStorage.removeItem(draftKey(file, line, endLine));
    else localStorage.setItem(draftKey(file, line, endLine), JSON.stringify(val));
  } catch (e) {}
}
function allDrafts() {
  var out = [];
  try {
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (!k || k.indexOf(DRAFT_PREFIX) !== 0) continue;
      var v = JSON.parse(localStorage.getItem(k));
      if (v && v.body) {
        var rest = k.slice(DRAFT_PREFIX.length);
        var li = rest.lastIndexOf(":");
        var spec = rest.slice(li + 1).split("-");
        var d = { file: rest.slice(0, li), line: Number(spec[0]), code: v.code, body: v.body, deleted: !!v.deleted };
        if (spec[1]) d.endLine = Number(spec[1]);
        out.push(d);
      }
    }
  } catch (e) {}
  out.sort(function (a, b) { return a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line; });
  return out;
}
function formatComment(c) {
  var lang = langOf(c.file);
  var quoted = String(c.code).replace(/\\n$/, "").split("\\n").map(function (l) { return "> " + l; }).join("\\n");
  var mark = c.deleted ? "> - (deleted line)\\n" : "";
  var anchor = c.endLine && c.endLine !== c.line ? c.file + ":" + c.line + "-" + c.endLine : c.file + ":" + c.line;
  return "\`" + anchor + "\`\\n" + mark + "> \`\`\`" + lang + "\\n" + quoted + "\\n> \`\`\`\\n" + String(c.body).trim();
}
function copyText(t, okMsg) {
  function done() { toast(okMsg || "markdown copied"); refreshCounts(); }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(t).then(done, function () { fallback(); });
  } else fallback();
  function fallback() {
    var ta = document.createElement("textarea");
    ta.value = t;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); done(); } catch (e) { toast("could not copy"); }
    document.body.removeChild(ta);
  }
}
function refreshCounts() {
  var drafts = allDrafts();
  document.getElementById("nComments").textContent = String(drafts.length);
  var byFile = {};
  drafts.forEach(function (d) { byFile[d.file] = (byFile[d.file] || 0) + 1; });
  Array.prototype.forEach.call(fileList.children, function (li) {
    var a = li.firstChild;
    var f = a.getAttribute("data-file");
    var badge = a.querySelector(".cnt");
    if (byFile[f]) {
      a.classList.add("hasComments");
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "cnt";
        a.appendChild(badge);
      }
      badge.textContent = String(byFile[f]);
    } else {
      a.classList.remove("hasComments");
      if (badge) badge.remove();
    }
  });
  Array.prototype.forEach.call(document.querySelectorAll("tr[data-file]"), function (tr) {
    var f = tr.getAttribute("data-file"), ln = Number(tr.getAttribute("data-line"));
    var has = drafts.some(function (d) {
      if (d.file !== f) return false;
      if (d.endLine) return ln >= Math.min(d.line, d.endLine) && ln <= Math.max(d.line, d.endLine);
      return d.line === ln;
    });
    tr.classList.toggle("hasNote", has);
  });
}
/* Drag selection: mousedown on a gutter number starts it, mouseover extends,
 * mouseup opens the box (single line, or range when dragged). selAnchor lives
 * only between down and up; .sel paint stays while the box is open. */
var selAnchor = null;
function closeBoxes(root) {
  Array.prototype.forEach.call(root.querySelectorAll("tr.cbox"), function (b) { b.remove(); });
}
function clearSel(sec) {
  if (!sec) return;
  Array.prototype.forEach.call(sec.querySelectorAll("tr.sel"), function (r) { r.classList.remove("sel"); });
}
function rowsBetween(sec, file, tra, trb) {
  var rows = Array.prototype.filter.call(
    sec.querySelectorAll("tr[data-file]"),
    function (r) { return r.getAttribute("data-file") === file; },
  );
  var ia = rows.indexOf(tra), ib = rows.indexOf(trb);
  if (ia < 0 || ib < 0) return [];
  return rows.slice(Math.min(ia, ib), Math.max(ia, ib) + 1);
}
/* A file's section, folded or not. */
function isFileSection(node) { return (" " + node.className + " ").indexOf(" file ") >= 0; }
function openRange(file, a, b, onClose) {
  var sec = a.tr;
  while (sec && !isFileSection(sec)) sec = sec.parentNode;
  if (!sec) return;
  var slice = rowsBetween(sec, file, a.tr, b.tr);
  if (!slice.length) return;
  var nums = slice.map(function (r) { return Number(r.getAttribute("data-line")); });
  var start = Math.min.apply(null, nums), end = Math.max.apply(null, nums);
  var code = slice.map(function (r) { return r.getAttribute("data-code") || ""; }).join(String.fromCharCode(10));
  var deleted = slice.every(function (r) { return r.className.indexOf("del") >= 0; });
  removeThreads(sec, file, start, end);
  closeBoxes(sec);
  var box = commentRow(file, start, code, deleted, start === end ? undefined : end, onClose);
  var last = slice[slice.length - 1];
  last.parentNode.insertBefore(box, last.nextSibling);
  var ta = box.querySelector("textarea");
  if (ta) ta.focus();
}
/* Drag end (one listener for the whole page): the drop row decides single
 * vs range. Clicking the row that already owns a box closes it (toggle). */
document.addEventListener("mouseup", function (ev) {
  if (!selAnchor) return;
  var startTr = selAnchor.tr;
  selAnchor = null;
  var sec = startTr;
  while (sec && !isFileSection(sec)) sec = sec.parentNode;
  if (!sec) return;
  var file = startTr.getAttribute("data-file");
  var endTr = null;
  var t = ev.target;
  if (t && t.closest) {
    var cand = t.closest("tr[data-file]");
    if (cand && cand.getAttribute("data-file") === file) endTr = cand;
  }
  if (!endTr) {
    var painted = sec.querySelectorAll("tr.sel");
    endTr = painted.length ? painted[painted.length - 1] : startTr;
  }
  if (endTr === startTr) {
    var line = Number(startTr.getAttribute("data-line"));
    if (startTr.nextSibling && startTr.nextSibling.className === "cbox") {
      startTr.nextSibling.remove();
      clearSel(sec);
      return;
    }
    removeThreads(sec, file, line, line);
    closeBoxes(sec);
    var box = commentRow(file, line, startTr.getAttribute("data-code") || "", startTr.className.indexOf("del") >= 0, undefined, function () { clearSel(sec); });
    startTr.parentNode.insertBefore(box, startTr.nextSibling);
    var ta = box.querySelector("textarea");
    if (ta) ta.focus();
    return;
  }
  openRange(file, { tr: startTr }, { tr: endTr }, function () { clearSel(sec); });
});
function commentRow(file, line, code, deleted, endLine, onClose) {
  var tr = document.createElement("tr");
  tr.className = "cbox";
  var td = document.createElement("td");
  td.colSpan = 2;
  var spec = endLine && endLine !== line ? line + "-" + endLine : String(line);
  var ta = document.createElement("textarea");
  ta.placeholder = "comment on " + file + ":" + spec + "… (shift+enter sends)";
  ta.setAttribute("aria-label", "Comment on " + file + ":" + spec);
  var prev = loadDraft(file, line, endLine);
  if (prev && prev.body) ta.value = prev.body;
  var row = document.createElement("div");
  row.className = "cbox-row";
  var btnSend = document.createElement("button");
  btnSend.type = "button";
  btnSend.textContent = "Send";
  btnSend.title = "saves and collapses; Copy all at the top exports everything";
  var btnClear = document.createElement("button");
  btnClear.type = "button";
  btnClear.className = "ghost";
  btnClear.textContent = "Clear";
  var ok = document.createElement("span");
  ok.className = "ok";
  btnSend.addEventListener("click", function () {
    if (!ta.value.trim()) { toast("write the comment before sending"); return; }
    var saved = { file: file, line: line, endLine: endLine, code: code, body: ta.value, deleted: deleted };
    saveDraft(file, line, { code: code, body: ta.value, deleted: deleted }, endLine);
    refreshCounts();
    tr.remove();
    if (onClose) onClose();
    renderThread(saved);
    toast("saved; Copy all at the top exports everything");
  });
  ta.addEventListener("keydown", function (ev) {
    if (ev.key === "Enter" && ev.shiftKey) {
      ev.preventDefault();
      btnSend.click();
    }
  });
  btnClear.addEventListener("click", function () {
    ta.value = "";
    saveDraft(file, line, null, endLine);
    refreshCounts();
    tr.remove();
    if (onClose) onClose();
  });
  ta.addEventListener("input", function () {
    saveDraft(file, line, ta.value.trim() ? { code: code, body: ta.value, deleted: deleted } : null, endLine);
    refreshCounts();
  });
  row.appendChild(btnSend);
  row.appendChild(btnClear);
  row.appendChild(ok);
  td.appendChild(ta);
  td.appendChild(row);
  tr.appendChild(td);
  return tr;
}
/* Saved drafts render as GitHub-like thread boxes under their lines. */
function removeThreads(sec, file, start, end) {
  Array.prototype.forEach.call(sec.querySelectorAll("tr.thread"), function (r) {
    if (r.getAttribute("data-file") !== file) return;
    var s = Number(r.getAttribute("data-start")), e = Number(r.getAttribute("data-end"));
    if (Math.min(e, end) >= Math.max(s, start)) r.remove();
  });
}
function specOf(d) {
  var end = d.endLine || d.line;
  return end !== d.line ? d.line + "-" + end : String(d.line);
}
function renderThread(d) {
  var end = d.endLine || d.line;
  var lo = Math.min(d.line, end), hi = Math.max(d.line, end);
  var rows = Array.prototype.filter.call(document.querySelectorAll("tr[data-file]"), function (r) {
    if (r.getAttribute("data-file") !== d.file) return false;
    var ln = Number(r.getAttribute("data-line"));
    return ln >= lo && ln <= hi;
  });
  if (!rows.length) return;
  var last = rows[rows.length - 1];
  var tr = document.createElement("tr");
  tr.className = "thread";
  tr.setAttribute("data-file", d.file);
  tr.setAttribute("data-start", String(lo));
  tr.setAttribute("data-end", String(hi));
  var td = document.createElement("td");
  td.colSpan = 2;
  var box = document.createElement("div");
  box.className = "threadbox";
  var head = document.createElement("div");
  head.className = "thead";
  head.textContent = lo === hi ? "Comment on line " + lo : "Comment on lines " + lo + "-" + hi;
  var body = document.createElement("div");
  body.className = "tbody";
  body.textContent = d.body;
  var trow = document.createElement("div");
  trow.className = "trow";
  var bCopy = document.createElement("button");
  bCopy.type = "button";
  bCopy.textContent = "Copy";
  bCopy.addEventListener("click", function () {
    copyText(formatComment({ file: d.file, line: d.line, endLine: d.endLine, code: d.code, body: d.body, deleted: d.deleted }), "comment copied");
  });
  var bEdit = document.createElement("button");
  bEdit.type = "button";
  bEdit.textContent = "Edit";
  bEdit.addEventListener("click", function () {
    tr.remove();
    var ed = commentRow(d.file, d.line, d.code, d.deleted, d.endLine, null);
    last.parentNode.insertBefore(ed, last.nextSibling);
    var ta = ed.querySelector("textarea");
    if (ta) ta.focus();
  });
  var bDel = document.createElement("button");
  bDel.type = "button";
  bDel.textContent = "Delete";
  bDel.addEventListener("click", function () {
    saveDraft(d.file, d.line, null, d.endLine);
    refreshCounts();
    tr.remove();
    toast("comment deleted");
  });
  trow.appendChild(bCopy);
  trow.appendChild(bEdit);
  trow.appendChild(bDel);
  box.appendChild(head);
  box.appendChild(body);
  box.appendChild(trow);
  td.appendChild(box);
  tr.appendChild(td);
  last.parentNode.insertBefore(tr, last.nextSibling);
}
function render(data) {
  main.innerHTML = "";
  fileList.innerHTML = "";
  shownFiles = [];
  var files = data.files || [];
  meta.innerHTML = "ref <b>" + esc(data.ref || "HEAD") + "</b> · <b>" + files.length + "</b> files" +
    (data.truncated ? " · <b>truncated</b>" : "") +
    (data.base ? " · " + esc(String(data.base).slice(0, 8)) : "");
  if (!files.length) {
    main.innerHTML = '<div id="empty">Nothing to review: the working tree is clean against ' + esc(data.ref || "HEAD") + ".</div>";
    refreshCounts();
    refreshFoldAll();
    return;
  }
  files.forEach(function (f, idx) {
    var li = document.createElement("li");
    var a = document.createElement("a");
    a.href = "#f" + idx;
    a.setAttribute("data-file", f.path);
    var st = document.createElement("span");
    st.className = "st " + f.status[0].toUpperCase();
    st.textContent = f.status[0].toUpperCase();
    var nm = document.createElement("span");
    nm.textContent = f.path;
    a.appendChild(st);
    a.appendChild(nm);
    li.appendChild(a);
    fileList.appendChild(li);

    var sec = document.createElement("section");
    sec.className = "file";
    sec.id = "f" + idx;
    var lang = langOf(f.path);
    var h = document.createElement("h3");
    var title = f.status === "renamed" ? f.oldPath + " → " + f.path : f.path;
    var changed = 0;
    (f.hunks || []).forEach(function (hu) { (hu.lines || []).forEach(function (ln) { if (ln.type !== "context") changed++; }); });
    var toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "ftoggle";
    toggle.innerHTML = '<svg class="chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>' +
      '<span class="st ' + f.status[0].toUpperCase() + '">' + f.status[0].toUpperCase() + "</span><span>" + esc(title) + "</span>" +
      (f.oldPath && f.oldPath !== f.path && f.status !== "renamed" ? '<span class="old">' + esc(f.oldPath) + "</span>" : "") +
      (changed ? '<span class="lines-n">' + changed + (changed === 1 ? " line" : " lines") + "</span>" : "");
    h.appendChild(toggle);
    sec.appendChild(h);
    var entry = { file: f, sec: sec, button: toggle };
    // Jumping to a file from the list opens it.
    a.addEventListener("click", function () { if (sec.className === "file folded") foldFile(entry, false); });
    shownFiles.push(entry);
    toggle.addEventListener("click", function () { foldFile(entry, sec.className !== "file folded"); });
    var startFolded = isFileFolded(f);
    sec.className = startFolded ? "file folded" : "file";
    toggle.setAttribute("aria-expanded", startFolded ? "false" : "true");
    if (f.binary) {
      var p = document.createElement("p");
      p.style.cssText = "padding:4px 14px 12px;color:var(--text-dim);font-size:12.5px";
      p.textContent = "binary file, no text diff.";
      sec.appendChild(p);
    } else if (f.tooLarge) {
      var q = document.createElement("p");
      q.style.cssText = "padding:4px 14px 12px;color:var(--text-dim);font-size:12.5px";
      q.textContent = "file too large to show; see it in git.";
      sec.appendChild(q);
    }
    (f.hunks || []).forEach(function (hu) {
      var hh = document.createElement("div");
      hh.className = "hunkhead";
      hh.textContent = hu.header;
      sec.appendChild(hh);
      var table = document.createElement("table");
      table.className = "diff";
      var wls = hu.lines || [], pmap = {}, pskip = {}, pb = 0;
      while (pb < wls.length) {
        if (wls[pb].type !== "add" && wls[pb].type !== "del") { pb++; continue; }
        var pe = pb, pd = [], pa = [];
        while (pe < wls.length && (wls[pe].type === "add" || wls[pe].type === "del")) {
          if (wls[pe].type === "del") pd.push(pe); else pa.push(pe);
          pe++;
        }
        if (pd.length && pd.length === pa.length) {
          for (var pk = 0; pk < pd.length; pk++) {
            pmap[pd[pk]] = pa[pk];
            pskip[pa[pk]] = true;
          }
        }
        pb = pe;
      }
      (hu.lines || []).forEach(function (ln, li) {
        if (pskip[li]) return;
        var pm = pmap[li] !== undefined ? wls[pmap[li]] : null;
        var tr = document.createElement("tr");
        if (pm) tr.className = "chg";
        else if (ln.type === "add") tr.className = "add";
        else if (ln.type === "del") tr.className = "del";
        var anchorLine = pm ? pm.newNo : (ln.newNo != null ? ln.newNo : ln.oldNo);
        var showNew = pm ? pm.newNo : ln.newNo;
        var showCode = pm ? pm.text : ln.text;
        tr.setAttribute("data-file", f.path);
        tr.setAttribute("data-line", String(anchorLine));
        tr.setAttribute("data-code", showCode);
        var tdG = document.createElement("td");
        tdG.className = "no" + (pm ? "" : ln.type === "add" ? " new" : ln.type === "del" ? " old" : "");
        var showNo = showNew != null ? showNew : ln.oldNo;
        tdG.textContent = showNo != null ? String(showNo) : "";
        tdG.title = "drag to select · click comments on the line" + (pm && ln.oldNo !== showNo ? " · was " + ln.oldNo + " in the ref" : "");
        var tdC = document.createElement("td");
        tdC.className = "code";
        if (pm) tdC.innerHTML = mergeWords(ln.text, showCode, lang);
        else {
          var sign = ln.type === "add" ? "+" : ln.type === "del" ? "-" : " ";
          tdC.innerHTML = '<span class="sign">' + esc(sign) + "</span>" + hi(ln.text, lang);
        }
        function dragStart(ev) {
          if (ev.button !== undefined && ev.button !== 0) return;
          ev.preventDefault();
          closeBoxes(sec);
          clearSel(sec);
          selAnchor = { tr: tr };
          tr.classList.add("sel");
        }
        function dragOver(ev) {
          if (!selAnchor || selAnchor.tr.getAttribute("data-file") !== f.path) return;
          if (ev.buttons !== undefined && !(ev.buttons & 1)) return;
          clearSel(sec);
          var slice = rowsBetween(sec, f.path, selAnchor.tr, tr);
          slice.forEach(function (r) { r.classList.add("sel"); });
        }
        tdG.addEventListener("mousedown", dragStart);
        tdG.addEventListener("mouseover", dragOver);
        tr.appendChild(tdG);
        tr.appendChild(tdC);
        table.appendChild(tr);
      });
      sec.appendChild(table);
    });
    main.appendChild(sec);
  });
  refreshCounts();
  refreshFoldAll();
  allDrafts().forEach(function (d) { renderThread(d); });
}
function load() {
  var params = new URLSearchParams(location.search);
  var ref = params.get("ref") || "HEAD";
  if (!REPO) {
    meta.textContent = "";
    main.innerHTML = '<div id="empty">Open this page with codedeck review inside a repository.</div>';
    return;
  }
  fetch("api/review?ref=" + encodeURIComponent(ref) + "&repo=" + encodeURIComponent(REPO))
    .then(function (res) {
      if (!res.ok) throw new Error("review unavailable (HTTP " + res.status + ")");
      return res.json();
    })
    .then(render)
    .catch(function (err) {
      meta.textContent = "error";
      main.innerHTML = '<div id="error">' + esc(err.message) + "</div>";
      shownFiles = [];
      refreshFoldAll();
    });
}
document.getElementById("foldAll").addEventListener("click", function () {
  var visible = visibleFiles();
  var fold = visible.some(function (entry) { return entry.sec.className !== "file folded"; });
  visible.forEach(function (entry) { foldFile(entry, fold); });
});
document.getElementById("copyAll").addEventListener("click", function () {
  var drafts = allDrafts();
  if (!drafts.length) { toast("no comments yet; click a line number"); return; }
  copyText(drafts.map(formatComment).join("\\n\\n---\\n\\n"), drafts.length + " comments copied");
});
document.getElementById("filter").addEventListener("input", function (ev) {
  var q = ev.target.value.toLowerCase();
  Array.prototype.forEach.call(fileList.children, function (li) {
    var f = li.firstChild.getAttribute("data-file").toLowerCase();
    li.style.display = !q || f.indexOf(q) >= 0 ? "" : "none";
  });
  Array.prototype.forEach.call(main.children, function (sec) {
    if (sec.id && sec.id[0] === "f") {
      var idx = Number(sec.id.slice(1));
      var link = fileList.children[idx];
      sec.style.display = link && link.style.display === "none" ? "none" : "";
    }
  });
  refreshFoldAll();
});
load();
`;

export const REVIEW_PAGE: string = renderShell({
  active: "/review",
  title: "Review",
  detail: REVIEW_BODY,
  css: REVIEW_CSS,
  script: REVIEW_SCRIPT,
});
