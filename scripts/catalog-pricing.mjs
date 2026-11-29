const STOP_WORDS = new Set([
  "con", "de", "del", "el", "en", "la", "las", "los", "para", "por", "tipo", "un", "una", "y",
]);

export function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function parsePrice(value) {
  const text = String(value ?? "").trim().replace(/[^0-9,.-]/g, "").replace(/\s/g, "");
  if (!text || text === "-") return null;
  let normalized = text;
  if (text.includes(",") && text.includes(".")) {
    normalized = text.lastIndexOf(",") > text.lastIndexOf(".") ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  } else if (text.includes(",")) normalized = text.replace(",", ".");
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

function stem(word) {
  if (word.length > 5 && word.endsWith("s")) return word.slice(0, -1);
  return word;
}

function meaningfulTokens(value) {
  return normalizeText(value).split(" ").filter((word) => word.length >= 3 && !STOP_WORDS.has(word)).map(stem);
}

function levenshtein(left, right) {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    let diagonal = previous[0];
    previous[0] = row;
    for (let column = 1; column <= right.length; column += 1) {
      const saved = previous[column];
      previous[column] = Math.min(
        previous[column] + 1,
        previous[column - 1] + 1,
        diagonal + (left[row - 1] === right[column - 1] ? 0 : 1),
      );
      diagonal = saved;
    }
  }
  return previous[right.length];
}

export function nameSimilarity(leftValue, rightValue) {
  const left = normalizeText(leftValue), right = normalizeText(rightValue);
  if (!left || !right) return 0;
  const editScore = 1 - levenshtein(left, right) / Math.max(left.length, right.length, 1);
  const leftTokens = new Set(meaningfulTokens(left));
  const rightTokens = new Set(meaningfulTokens(right));
  const intersection = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  const union = new Set([...leftTokens, ...rightTokens]).size || 1;
  const tokenScore = intersection / union;
  const containsScore = left.includes(right) || right.includes(left) ? 0.92 : 0;
  return Math.max(editScore, tokenScore, containsScore);
}

function hasDistinctiveTokenInCommon(leftValue, rightValue) {
  const left = new Set(meaningfulTokens(leftValue).filter((token) => token.length >= 5));
  return meaningfulTokens(rightValue).some((token) => token.length >= 5 && left.has(token));
}

export function relativePriceDistance(left, right) {
  const pairs = [
    [left.lyuUnit, right.lyuUnit],
    [left.lyuWholesale, right.lyuWholesale],
    [left.lyuBox, right.lyuBox],
  ];
  if (pairs.some(([a, b]) => !Number.isFinite(a) || !Number.isFinite(b))) return Number.POSITIVE_INFINITY;
  return pairs.reduce((total, [a, b]) => total + Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1), 0);
}

function hasStorePrices(candidate) {
  return [
    candidate.qhathuUnit, candidate.qhathuWholesale,
    candidate.shopixUnit, candidate.shopixWholesale,
    candidate.novaUnit, candidate.novaWholesale,
  ].every(Number.isFinite);
}

export function choosePriceReference(product, candidates) {
  const ranked = candidates.filter((candidate) => candidate.id !== product.id && hasStorePrices(candidate)).map((candidate) => {
    const distance = relativePriceDistance(product, candidate);
    const sameCategory = normalizeText(product.category) === normalizeText(candidate.category);
    const sameType = hasDistinctiveTokenInCommon(product.name, candidate.name);
    const inherited = /^basado en id\b/i.test(String(candidate.note ?? "").trim());
    const score = distance - (sameCategory ? 0.08 : 0) - (sameType ? 0.35 : 0) + (inherited ? 0.02 : 0);
    return { candidate, distance, sameCategory, sameType, score };
  }).filter((entry) => Number.isFinite(entry.score)).sort((left, right) =>
    left.score - right.score || left.distance - right.distance || left.candidate.id - right.candidate.id,
  );
  if (!ranked.length) throw new Error(`No hay productos de referencia con precios completos para ${product.name}.`);
  const selected = ranked[0];
  const reasons = [];
  if (selected.sameType) reasons.push("producto");
  if (selected.sameCategory) reasons.push("categoría");
  reasons.push("precios LYU similares");
  return { ...selected, reason: reasons.join(" y ") };
}

function priceSimilarity(left, right) {
  const pairs = [
    [left.lyuUnit, right.lyuUnit],
    [left.lyuWholesale, right.lyuWholesale],
    [left.lyuBox, right.lyuBox],
  ];
  let exact = 0, closeness = 0;
  for (const [a, b] of pairs) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    if (Math.abs(a - b) < 0.01) exact += 1;
    closeness += Math.max(0, 1 - Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1));
  }
  return exact * 8 + closeness;
}

export function chooseStockRecord(product, candidates) {
  const ranked = candidates.map((candidate) => ({
    candidate,
    nameScore: nameSimilarity(product.name, candidate.name),
    score: nameSimilarity(product.name, candidate.name) * 100 + priceSimilarity(product, candidate),
  })).sort((left, right) => right.score - left.score || left.candidate.code.localeCompare(right.candidate.code, "es"));
  if (!ranked.length || ranked[0].nameScore < 0.35) {
    throw new Error(`No se encontró una relación confiable en la hoja de stock para ${product.name}.`);
  }
  return ranked[0];
}

export function inferCatalogCategory(stockCategory, productName) {
  const category = normalizeText(stockCategory);
  const name = normalizeText(productName);
  if (/cocina/.test(category)) return "Cocina";
  if (/belleza/.test(category) || /parche|masaje|maquill|cosmetic|cabello|migrana|cinturon/.test(name)) return "Belleza y Cuidado Personal";
  if (/limpieza/.test(category) || /trapeador|escoba|aspirador|lavar|pelusa|limpieza|mopa/.test(name)) return "Limpieza";
  if (/iluminacion|decoracion/.test(category) || /lampara|foco|luz|navidad|decorativ/.test(name)) return "Iluminación y Decoración";
  if (/nino|vehiculo|electronico/.test(category) || /dron|juguete|auto|carro|moto|audifono|parlante|microfono/.test(name)) return "Niños, Auto y Más";
  return "Hogar y Organización";
}

export function keywordsFromName(name) {
  return [...new Set(meaningfulTokens(name))].join(", ");
}
