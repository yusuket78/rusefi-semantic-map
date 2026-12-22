"use strict";
const $ = id => document.getElementById(id);
const kinds = {
  function: "関数定義", function_declaration: "関数宣言", struct: "構造体",
  class: "クラス", enum: "列挙型", union: "共用体",
};
const nf = new Intl.NumberFormat("ja-JP");
const PAGE_SIZE = 20;
let data;
let symbols = [];
let byId = new Map();
let results = [];
let page = 0;
let selection = null;
let sourceLines = null;
let fullFile = false;
let searchTimer;
let sourceRequest = 0;
const sourceCache = new Map();

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function kindBadge(kind) {
  const badge = el("span", kinds[kind] || kind, "kind");
  badge.dataset.kind = kind;
  return badge;
}

function tagButton(tag, query = "") {
  const button = el("button", tag, "chip");
  button.type = "button";
  if (SemanticSearch.tagMatches(tag, query)) button.classList.add("matched");
  button.addEventListener("click", () => {
    $("query").value = tag;
    page = 0;
    applySearch();
    $("query").focus();
  });
  return button;
}

function updateUrl() {
  const url = new URL(location.href);
  const fields = {q: $("query").value.trim(), kind: $("kind").value,
    dir: $("directory").value, symbol: selection?.id || ""};
  for (const [key, value] of Object.entries(fields)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  history.replaceState(null, "", url);
}

function renderResults() {
  const container = $("results");
  container.replaceChildren();
  $("result-count").textContent = nf.format(results.length) + " 件";
  const pages = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  if (!results.length) {
    container.append(el("p", "該当するシンボルが見つかりませんでした。", "no-results"));
  }
  for (const symbol of results.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
    const card = el("button", undefined, "result");
    card.type = "button";
    card.dataset.id = symbol.id;
    card.setAttribute("aria-current", String(selection?.id === symbol.id));
    if (selection?.id === symbol.id) card.classList.add("active");
    const meta = el("span", undefined, "result-meta");
    meta.append(kindBadge(symbol.kind), el("span", "L" + symbol.start + "–" + symbol.end));
    const tags = el("span", undefined, "result-tags");
    const matched = symbol.tags.filter(tag => SemanticSearch.tagMatches(tag, $("query").value));
    const displayed = [...matched, ...symbol.tags.filter(tag => !matched.includes(tag))].slice(0, 4);
    for (const tag of displayed) {
      const chip = el("span", tag, "chip");
      if (matched.includes(tag)) chip.classList.add("matched");
      tags.append(chip);
    }
    if (symbol.tags.length > displayed.length) tags.append(el("span", "+" + (symbol.tags.length - displayed.length), "chip"));
    card.append(meta, el("span", symbol.name, "result-name"),
      el("span", symbol.path, "result-path"), tags);
    card.addEventListener("click", () => selectSymbol(symbol, true));
    container.append(card);
  }
  $("pagination").hidden = pages === 1;
  $("page-number").textContent = nf.format(page + 1) + " / " + nf.format(pages);
  $("previous").disabled = page === 0;
  $("next").disabled = page >= pages - 1;
}

function applySearch(preferred = null) {
  if (!data) return;
  clearTimeout(searchTimer);
  results = SemanticSearch.search(symbols, $("query").value, $("kind").value, $("directory").value);
  const active = preferred || results[0];
  if (active) {
    const position = results.findIndex(symbol => symbol.id === active.id);
    if (position >= 0) page = Math.floor(position / PAGE_SIZE);
    selectSymbol(active, false);
  } else {
    selection = null;
    sourceRequest++;
    sourceLines = null;
    $("detail").hidden = true;
    $("detail-empty").hidden = false;
    renderResults();
    updateUrl();
  }
}

function renderRelated() {
  const container = $("related");
  container.replaceChildren();
  const related = SemanticSearch.related(symbols, selection);
  $("related-section").hidden = !related.length;
  for (const {symbol, shared} of related) {
    const item = el("button", undefined, "related-item");
    item.type = "button";
    const name = el("span");
    name.append(el("strong", symbol.name), el("small", symbol.path + " · L" + symbol.start));
    item.append(name, el("span", "共通タグ " + shared));
    item.addEventListener("click", () => selectSymbol(symbol, true));
    container.append(item);
  }
}

function highlightCode(text) {
  const fragment = document.createDocumentFragment();
  const pattern = /\/\/.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:alignas|auto|bool|break|case|char|class|const|constexpr|continue|default|delete|do|double|else|enum|explicit|extern|false|float|for|if|inline|int|long|namespace|new|nullptr|private|protected|public|return|short|signed|sizeof|static|struct|switch|template|this|true|typedef|typename|union|unsigned|using|virtual|void|volatile|while)\b|\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?)\b/g;
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    fragment.append(document.createTextNode(text.slice(start, match.index)));
    const token = match[0];
    const kind = token.startsWith("/") ? "comment" : /^["']/.test(token) ? "string" :
      /^\d/.test(token) ? "number" : "keyword";
    fragment.append(el("span", token, "token-" + kind));
    start = match.index + token.length;
  }
  fragment.append(document.createTextNode(text.slice(start)));
  return fragment;
}

function renderCode() {
  const view = $("code-view");
  view.replaceChildren();
  $("show-symbol").setAttribute("aria-pressed", String(!fullFile));
  $("show-file").setAttribute("aria-pressed", String(fullFile));
  if (!sourceLines || !selection) return;
  const start = fullFile ? 1 : selection.start;
  const end = Math.min(sourceLines.length, fullFile ? sourceLines.length : selection.end);
  const fragment = document.createDocumentFragment();
  for (let line = start; line <= end; line++) {
    const row = el("div", undefined, "code-line");
    row.dataset.line = String(line);
    if (line >= selection.start && line <= selection.end) row.classList.add("hit");
    const number = el("span", String(line), "line-number");
    number.setAttribute("aria-hidden", "true");
    const code = el("span", undefined, "code-text");
    code.append(highlightCode(sourceLines[line - 1]));
    row.append(number, code);
    fragment.append(row);
  }
  view.append(fragment);
  view.scrollTop = 0;
  if (fullFile) {
    const target = view.querySelector('[data-line="' + selection.start + '"]');
    if (target) view.scrollTop = target.offsetTop - view.offsetTop;
  }
  $("copy-code").disabled = false;
}

async function fetchSource(file) {
  if (!sourceCache.has(file.id)) {
    sourceCache.set(file.id, fetch("./data/source/" + file.id + ".json").then(response => {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    }).catch(error => {
      sourceCache.delete(file.id);
      throw error;
    }));
  }
  return sourceCache.get(file.id);
}

async function selectSymbol(symbol, scroll) {
  const different = selection?.id !== symbol.id;
  selection = symbol;
  $("detail").hidden = false;
  $("detail-empty").hidden = true;
  $("symbol-kind").replaceWith(Object.assign(kindBadge(symbol.kind), {id: "symbol-kind"}));
  const separator = symbol.name.lastIndexOf("::");
  $("symbol-scope").textContent = separator < 0 ? "" : symbol.name.slice(0, separator);
  $("symbol-name").textContent = symbol.name;
  $("file-path").textContent = symbol.path;
  $("line-range").textContent = "L" + symbol.start + "–" + symbol.end;
  $("symbol-tags").replaceChildren(...symbol.tags.map(tag => tagButton(tag, $("query").value)));
  if (!symbol.tags.length) $("symbol-tags").append(el("span", "タグなし", "no-results"));
  renderResults();
  renderRelated();
  updateUrl();
  if (scroll && window.matchMedia("(max-width: 680px)").matches) {
    $("detail").scrollIntoView({behavior: "smooth", block: "start"});
  }
  if (!different && sourceLines) return;
  fullFile = false;
  sourceLines = null;
  $("copy-code").disabled = true;
  $("code-status").textContent = "ソースコードを読み込み中…";
  renderCode();
  const request = ++sourceRequest;
  try {
    const file = data.files[symbol.file];
    const content = await fetchSource(file);
    if (request !== sourceRequest) return;
    sourceLines = content.source.split(/\r\n|\n|\r/);
    $("code-status").textContent = "";
    renderCode();
  } catch (error) {
    if (request === sourceRequest) {
      $("code-status").textContent = "ソースコードを読み込めませんでした。";
      console.error(error);
    }
  }
}

async function copyText(text, button) {
  const original = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "コピーしました";
  } catch {
    const input = el("textarea");
    input.value = text;
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.append(input);
    input.select();
    button.textContent = document.execCommand("copy") ? "コピーしました" : "コピーできませんでした";
    input.remove();
  }
  setTimeout(() => { button.textContent = original; }, 1800);
}

function populateFilters() {
  for (const [value, label] of Object.entries(kinds)) {
    const count = symbols.filter(symbol => symbol.kind === value).length;
    if (count) {
      const option = el("option", label + " (" + nf.format(count) + ")");
      option.value = value;
      $("kind").append(option);
    }
  }
  const dirs = new Set();
  for (const symbol of symbols) {
    const parts = symbol.directory.split("/");
    for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  for (const dir of [...dirs].sort()) {
    const option = el("option", dir);
    option.value = dir;
    $("directory").append(option);
  }
}

function renderSummary() {
  $("repository").textContent = data.repository;
  for (const [key, label] of [["symbols", "シンボル"], ["tags", "タグ"], ["files", "ファイル"]]) {
    const item = el("div");
    item.append(el("strong", nf.format(data.summary[key])), el("span", label));
    $("summary").append(item);
  }
  $("popular-tags").replaceChildren(...data.popular.slice(0, 8).map(tag => tagButton(tag)));
  const version = data.commit ? " · " + data.commit.slice(0, 12) : "";
  $("data-note").textContent = "解析条件 " + data.experiment + version +
    " · 未完了 " + nf.format(data.summary.remaining) + " シンボル";
}

$("query").addEventListener("input", () => {
  clearTimeout(searchTimer);
  page = 0;
  searchTimer = setTimeout(() => applySearch(), 130);
});
$("search-form").addEventListener("submit", event => {
  event.preventDefault();
  page = 0;
  applySearch();
});
for (const id of ["kind", "directory"]) {
  $(id).addEventListener("change", () => { page = 0; applySearch(); });
}
$("previous").addEventListener("click", () => { page--; renderResults(); });
$("next").addEventListener("click", () => { page++; renderResults(); });
$("show-symbol").addEventListener("click", () => { fullFile = false; renderCode(); });
$("show-file").addEventListener("click", () => { fullFile = true; renderCode(); });
$("copy-code").addEventListener("click", () => {
  if (!sourceLines || !selection) return;
  const content = fullFile ? sourceLines : sourceLines.slice(selection.start - 1, selection.end);
  copyText(content.join("\n"), $("copy-code"));
});
$("copy-link").addEventListener("click", () => copyText(location.href, $("copy-link")));
document.addEventListener("keydown", event => {
  if (event.key === "/" && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) {
    event.preventDefault();
    $("query").focus();
  }
});

async function initialize() {
  try {
    const response = await fetch("./data/index.json");
    if (!response.ok) throw new Error("HTTP " + response.status);
    data = await response.json();
    symbols = SemanticSearch.prepare(data);
    byId = new Map(symbols.map(symbol => [symbol.id, symbol]));
    populateFilters();
    renderSummary();
    const params = new URLSearchParams(location.search);
    $("query").value = params.get("q") || "";
    $("kind").value = params.get("kind") || "";
    $("directory").value = params.get("dir") || "";
    applySearch(byId.get(params.get("symbol")));
  } catch (error) {
    $("repository").textContent = "読み込み失敗";
    $("result-count").textContent = "エラー";
    $("results").append(el("p", "検索データを読み込めませんでした。HTTPサーバーからページを開いてください。", "no-results"));
    console.error(error);
  }
}
initialize();
