/* Search and ranking are independent of the DOM. */
const SemanticSearch = (() => {
  const synonyms = [
    ["燃料噴射", "インジェクタ", "インジェクター", "injection", "injector"],
    ["点火", "点火時期", "ignition", "spark"],
    ["回転数", "エンジン回転数", "rpm"],
    ["アイドル", "idle"],
    ["スロットル", "throttle"],
    ["センサー", "センサ", "sensor"],
    ["冷却水温", "クーラント", "coolant"],
    ["空燃比", "afr", "lambda"],
    ["異常検知", "故障検知", "fault", "diagnostic"],
    ["通信", "communication"],
    ["初期化", "initialize", "initialization", "init"],
  ];

  function normalize(value) {
    return value.normalize("NFKC").toLowerCase().replace(/^#+/, "").trim();
  }

  function terms(query) {
    return normalize(query).split(/\s+/).filter(Boolean).map(term => term.replace(/^#+/, ""));
  }

  function alternatives(term) {
    return synonyms.find(group => group.includes(term)) || [term];
  }

  function prepare(data) {
    return data.symbols.map(symbol => {
      const file = data.files[symbol.file];
      const separator = file.path.lastIndexOf("/");
      return {
        ...symbol,
        path: file.path,
        directory: separator < 0 ? "." : file.path.slice(0, separator),
        nameSearch: normalize(symbol.name),
        pathSearch: normalize(file.path),
        tagSearch: symbol.tags.map(normalize),
      };
    });
  }

  function scoreTerm(symbol, term) {
    let score = 0;
    for (const tag of symbol.tagSearch) {
      if (tag === term) score = Math.max(score, 12);
      else if (tag.includes(term)) score = Math.max(score, 8);
    }
    if (symbol.nameSearch === term || symbol.nameSearch.endsWith("::" + term)) {
      score = Math.max(score, 11);
    } else if (symbol.nameSearch.includes(term)) {
      score = Math.max(score, 7);
    }
    if (symbol.pathSearch.includes(term)) score = Math.max(score, 4);
    if (score) return score;
    // Domain synonyms are eligible at lower priority than a literal match.
    for (const alias of alternatives(term)) {
      if (alias === term) continue;
      if (symbol.tagSearch.some(tag => tag.includes(alias))) score = Math.max(score, 3);
      if (symbol.nameSearch.includes(alias)) score = Math.max(score, 2);
      if (symbol.pathSearch.includes(alias)) score = Math.max(score, 1);
    }
    return score;
  }

  function search(symbols, query, kind = "", directory = "") {
    const words = terms(query);
    const results = [];
    for (const symbol of symbols) {
      if (kind && symbol.kind !== kind) continue;
      if (directory && symbol.directory !== directory && !symbol.directory.startsWith(directory + "/")) continue;
      let score = 0;
      let accepted = true;
      for (const word of words) {
        const value = scoreTerm(symbol, word);
        if (!value) {
          accepted = false;
          break;
        }
        score += value;
      }
      if (accepted) results.push({symbol, score});
    }
    if (words.length) {
      results.sort((a, b) => b.score - a.score ||
        (a.symbol.kind === "function_declaration") - (b.symbol.kind === "function_declaration"));
    }
    return results.map(result => result.symbol);
  }

  function tagMatches(tag, query) {
    const normalized = normalize(tag);
    return terms(query).some(term => alternatives(term).some(alias => normalized.includes(alias)));
  }

  function related(symbols, selection, limit = 6) {
    const tags = new Set(selection.tags);
    if (!tags.size) return [];
    return symbols.filter(symbol => symbol.id !== selection.id).map(symbol => ({
      symbol,
      shared: symbol.tags.filter(tag => tags.has(tag)).length,
    })).filter(result => result.shared > 0)
      .sort((a, b) => b.shared - a.shared).slice(0, limit);
  }

  return {normalize, terms, prepare, search, tagMatches, related};
})();
