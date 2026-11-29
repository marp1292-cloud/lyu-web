#!/usr/bin/env node

import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  choosePriceReference,
  chooseStockRecord,
  inferCatalogCategory,
  keywordsFromName,
  parsePrice,
} from "./catalog-pricing.mjs";

function requiredEnvironmentVariable(name) {
  const value = String(process.env[name] ?? "").trim();
  if (!value) throw new Error(`Falta configurar la variable privada ${name}.`);
  return value;
}

const CATALOG_SHEET_ID = requiredEnvironmentVariable("CATALOG_SHEET_ID");
const STOCK_SHEET_ID = requiredEnvironmentVariable("STOCK_SHEET_ID");
const FIRESTORE_PROJECT_ID = requiredEnvironmentVariable("FIRESTORE_PROJECT_ID");
const CATALOG_SYNC_URL = String(process.env.CATALOG_SYNC_URL ?? "").trim();
const CATALOG_SYNC_TOKEN = String(process.env.CATALOG_SYNC_TOKEN ?? "").trim();
const CHECK_ONLY = process.argv.includes("--check");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RAW_IMAGE_BASE = "https://raw.githubusercontent.com/marp1292-cloud/lyu-web/main/img";
const EXCLUDED_SYSTEM_IDS = new Set(["p1", "p2", "p3"]);

const CATEGORY_CODES = new Map([
  ["hogar y organizacion", "hogar"],
  ["cocina", "cocina"],
  ["limpieza", "limpieza"],
  ["iluminacion y decoracion", "iluminacion"],
  ["belleza y cuidado personal", "belleza"],
  ["ninos, auto y mas", "variados"],
]);

const STORES = [
  { key: "lyu", file: "index.html", sheetName: "IMPORTADORA LYU", badgeMap: { mas_vendido: "mas_vendido", nuevo: "nuevo", oferta: "oferta" } },
  { key: "qhathu", file: "qhathu/index.html", sheetName: "QHATHU", unitColumn: 8, wholesaleColumn: 9, badgeMap: { mas_vendido: "exclusivo", nuevo: "nuevo", oferta: "destacado" } },
  { key: "shopix", file: "shopix/index.html", sheetName: "SHOPIX", unitColumn: 12, wholesaleColumn: 13, badgeMap: { mas_vendido: "popular", nuevo: "nuevo", oferta: "oferta" } },
  { key: "nova", file: "nova/index.html", sheetName: "NOVA MARKET", unitColumn: 16, wholesaleColumn: 17, badgeMap: { mas_vendido: "favorito", nuevo: "nuevo", oferta: "ahorra" } },
];

function normalize(value) {
  return String(value ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().toLowerCase();
}

function parseNumber(value) {
  return parsePrice(value);
}

function requiredNumber(value, label) {
  const number = parseNumber(value);
  if (number === null) throw new Error(`Falta un valor numérico válido en ${label}.`);
  return number;
}

function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else cell += character;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === ",") { row.push(cell); cell = ""; }
    else if (character === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (character !== "\r") cell += character;
  }
  if (quoted) throw new Error("El CSV recibido tiene comillas sin cerrar.");
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((currentRow) => currentRow.some((currentCell) => String(currentCell).trim() !== ""));
}

async function fetchWithRetry(url, label, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "user-agent": "catalogos-multitienda-sync/2.0" } });
      if (!response.ok) throw new Error(`${label} respondió ${response.status}.`);
      return response;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
  throw lastError;
}

async function fetchSheetCsv(sheetId, sheetName) {
  const params = new URLSearchParams({ tqx: "out:csv", sheet: sheetName, _ts: String(Date.now()) });
  const url = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?${params}`;
  const response = await fetchWithRetry(url, `Google Sheets/${sheetName}`);
  return parseCsv(await response.text());
}

function decodeFirestoreValue(value) {
  if (!value) return null;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("booleanValue" in value) return value.booleanValue;
  if ("nullValue" in value) return null;
  if ("arrayValue" in value) return (value.arrayValue.values ?? []).map(decodeFirestoreValue);
  if ("mapValue" in value) return Object.fromEntries(Object.entries(value.mapValue.fields ?? {}).map(([key, current]) => [key, decodeFirestoreValue(current)]));
  throw new Error("InventarioPro devolvió un tipo de dato no reconocido.");
}

async function fetchSystemProducts() {
  const products = [];
  let pageToken = "";
  do {
    const url = new URL(`https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/productos`);
    url.searchParams.set("pageSize", "300");
    for (const field of ["id", "codigo", "nombre", "cat", "desc", "uniCaja", "precioUni", "precioDoc", "precioCaja", "minDoc", "activo", "inactivo", "estado"]) {
      url.searchParams.append("mask.fieldPaths", field);
    }
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await fetchWithRetry(url, "InventarioPro/productos");
    const payload = await response.json();
    products.push(...(payload.documents ?? []).map((document) => ({
      documentId: document.name.split("/").at(-1),
      ...Object.fromEntries(Object.entries(document.fields ?? {}).map(([key, value]) => [key, decodeFirestoreValue(value)])),
    })));
    pageToken = payload.nextPageToken ?? "";
  } while (pageToken);
  const realProducts = products.filter((product) => !EXCLUDED_SYSTEM_IDS.has(String(product.id ?? product.documentId)));
  if (realProducts.length < 100) throw new Error(`InventarioPro devolvió solo ${realProducts.length} productos; se conserva el catálogo anterior.`);
  return realProducts;
}

async function fetchSystemPhoto(product) {
  const documentId = String(product.documentId ?? product.id);
  const url = new URL(`https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/productos/${encodeURIComponent(documentId)}`);
  url.searchParams.append("mask.fieldPaths", "fotos");
  const response = await fetchWithRetry(url, `InventarioPro/foto/${product.id}`);
  const payload = await response.json();
  return {
    ...product,
    ...Object.fromEntries(Object.entries(payload.fields ?? {}).map(([key, value]) => [key, decodeFirestoreValue(value)])),
  };
}

function rowsToObjects(rows) {
  const [headers, ...dataRows] = rows;
  if (!headers) throw new Error("La hoja no contiene encabezados.");
  return dataRows.map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""])));
}

function systemIsActive(product) {
  const state = normalize(product.estado);
  return product.activo !== false && product.inactivo !== true && !["inactivo", "eliminado", "eliminada"].includes(state);
}

function stockIndex(rows) {
  const index = new Map();
  for (const record of rowsToObjects(rows)) {
    const code = String(record.Codigo ?? "").trim();
    if (!code || normalize(code) === "total") continue;
    if (index.has(code)) throw new Error(`El código ${code} está duplicado en INVENTARIO.`);
    index.set(code, parseNumber(record["Stock Actual"]) ?? 0);
  }
  if (index.size < 100) throw new Error(`El Sheets de stock devolvió solo ${index.size} productos; se conserva el catálogo anterior.`);
  return index;
}

function stockCatalogRecords(rows) {
  return rowsToObjects(rows).map((record) => ({
    code: String(record.Codigo ?? "").trim(),
    name: String(record.Producto ?? "").trim(),
    category: String(record.Categoria ?? "").trim(),
    lyuUnit: parseNumber(record["Precio Unidad"]),
    lyuWholesale: parseNumber(record["Precio Docena (4+u)"]),
    lyuBox: parseNumber(record["Precio Caja"]),
  })).filter((record) => record.code && record.name);
}

function priceReferenceRecords(priceRows) {
  return priceRows.slice(2).map((row) => ({
    id: parseNumber(row[0]),
    name: String(row[1] ?? "").trim(),
    category: String(row[2] ?? "").trim(),
    lyuUnit: parseNumber(row[4]),
    lyuWholesale: parseNumber(row[5]),
    lyuBox: parseNumber(row[6]),
    qhathuUnit: parseNumber(row[8]),
    qhathuWholesale: parseNumber(row[9]),
    shopixUnit: parseNumber(row[12]),
    shopixWholesale: parseNumber(row[13]),
    novaUnit: parseNumber(row[16]),
    novaWholesale: parseNumber(row[17]),
    note: String(row[25] ?? "").trim(),
  })).filter((record) => record.id !== null && record.name);
}

async function postCatalogProducts(products) {
  if (!CATALOG_SYNC_URL || !CATALOG_SYNC_TOKEN) {
    throw new Error("Hay productos nuevos, pero faltan los secretos CATALOG_SYNC_URL y CATALOG_SYNC_TOKEN.");
  }
  if (!CATALOG_SYNC_URL.startsWith("https://script.google.com/")) {
    throw new Error("CATALOG_SYNC_URL no es una dirección segura de Google Apps Script.");
  }
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(CATALOG_SYNC_URL, {
        method: "POST",
        redirect: "follow",
        headers: { "content-type": "text/plain;charset=UTF-8", "user-agent": "catalogos-multitienda-sync/3.0" },
        body: JSON.stringify({ action: "upsertNewProducts", token: CATALOG_SYNC_TOKEN, products }),
      });
      if (!response.ok) throw new Error(`El escritor del Catálogo Maestro respondió ${response.status}.`);
      const result = await response.json();
      if (!result.ok) throw new Error(`El escritor del Catálogo Maestro rechazó la actualización: ${result.error ?? "error desconocido"}.`);
      return result;
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
    }
  }
  throw lastError;
}

async function prepareNewProducts(productsRows, priceRows, stockProductRows, stock, systemProducts) {
  const existing = rowsToObjects(productsRows);
  const mappedSystemIds = new Set(existing.map((record) => String(record.SISTEMA_ID ?? "").trim()).filter(Boolean));
  const usedStockCodes = new Set(existing.map((record) => String(record.CODIGO_STOCK ?? "").trim()).filter(Boolean));
  const newSystemProducts = systemProducts.filter((product) => systemIsActive(product) && !mappedSystemIds.has(String(product.id ?? product.documentId)));
  if (!newSystemProducts.length) return { payloads: [], photoCache: new Map() };
  if (CHECK_ONLY) throw new Error(`InventarioPro contiene productos nuevos: ${newSystemProducts.map((product) => product.nombre).join(" | ")}`);

  const availableStockRecords = stockCatalogRecords(stockProductRows).filter((record) => !usedStockCodes.has(record.code));
  const references = priceReferenceRecords(priceRows);
  const payloads = [], photoCache = new Map();
  for (const system of newSystemProducts.sort((left, right) => String(left.id).localeCompare(String(right.id), "es"))) {
    const systemId = String(system.id ?? system.documentId);
    const matchingProduct = {
      name: String(system.nombre ?? "").trim(),
      lyuUnit: requiredNumber(system.precioUni, `InventarioPro/precioUni (${systemId})`),
      lyuWholesale: requiredNumber(system.precioDoc, `InventarioPro/precioDoc (${systemId})`),
      lyuBox: requiredNumber(system.precioCaja, `InventarioPro/precioCaja (${systemId})`),
    };
    if (!matchingProduct.name) throw new Error(`El producto nuevo ${systemId} no tiene nombre.`);
    const stockMatch = chooseStockRecord(matchingProduct, availableStockRecords);
    const stockRecord = stockMatch.candidate;
    usedStockCodes.add(stockRecord.code);
    availableStockRecords.splice(availableStockRecords.indexOf(stockRecord), 1);
    if (!stock.has(stockRecord.code)) throw new Error(`El código ${stockRecord.code} de ${matchingProduct.name} no aparece en INVENTARIO.`);

    const category = inferCatalogCategory(stockRecord.category, matchingProduct.name);
    const referenceMatch = choosePriceReference({ ...matchingProduct, category }, references);
    const reference = referenceMatch.candidate;
    const photographed = await fetchSystemPhoto(system);
    const photo = imageData(photographed);
    if (!photo) throw new Error(`El producto nuevo ${matchingProduct.name} no tiene una imagen válida en InventarioPro.`);
    photoCache.set(systemId, photo);
    const imageFilename = `system-${systemId}.${photo.extension}`;
    const description = String(system.desc ?? "").trim() || `${matchingProduct.name}.`;
    payloads.push({
      systemId,
      systemCode: String(system.codigo ?? "").trim(),
      stockCode: stockRecord.code,
      stock: stock.get(stockRecord.code),
      name: matchingProduct.name,
      category,
      description,
      shortDescription: description,
      keywords: keywordsFromName(matchingProduct.name),
      lyuUnit: matchingProduct.lyuUnit,
      lyuWholesale: matchingProduct.lyuWholesale,
      lyuBox: matchingProduct.lyuBox,
      minWholesale: requiredNumber(system.minDoc, `InventarioPro/minDoc (${systemId})`),
      unitsPerBox: requiredNumber(system.uniCaja, `InventarioPro/uniCaja (${systemId})`),
      qhathuUnit: reference.qhathuUnit,
      qhathuWholesale: reference.qhathuWholesale,
      shopixUnit: reference.shopixUnit,
      shopixWholesale: reference.shopixWholesale,
      novaUnit: reference.novaUnit,
      novaWholesale: reference.novaWholesale,
      referenceId: reference.id,
      imageFilename,
      imageLink: `${RAW_IMAGE_BASE}/${imageFilename}`,
      note: `Basado automáticamente en ID ${reference.id} (${reference.name}), por ${referenceMatch.reason}; QHATHU, SHOPIX y NOVA no venden por caja`,
    });
    console.log(`NUEVO: ${matchingProduct.name} → stock ${stockRecord.code}; precios de referencia ID ${reference.id} (${reference.name}).`);
  }
  return { payloads, photoCache };
}

async function waitForCatalogRows(systemIds) {
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const [productsRows, priceRows] = await Promise.all([
      fetchSheetCsv(CATALOG_SHEET_ID, "Productos"),
      fetchSheetCsv(CATALOG_SHEET_ID, "Precios"),
    ]);
    const present = new Set(rowsToObjects(productsRows).map((record) => String(record.SISTEMA_ID ?? "").trim()));
    if (systemIds.every((systemId) => present.has(systemId))) return { productsRows, priceRows };
    await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
  }
  throw new Error("El Catálogo Maestro no reflejó a tiempo los productos nuevos; se conserva la publicación anterior.");
}

function productIndex(productsRows, systemProducts, stock) {
  const systemById = new Map(systemProducts.map((product) => [String(product.id ?? product.documentId), product]));
  const mappedSystemIds = new Set(), hiddenByStock = [], removedOrInactive = [], products = [];
  for (const record of rowsToObjects(productsRows)) {
    const id = parseNumber(record.ID);
    if (id === null) continue;
    const systemId = String(record.SISTEMA_ID ?? "").trim();
    const stockCode = String(record.CODIGO_STOCK ?? "").trim();
    if (!systemId) throw new Error(`El producto ${id} no tiene SISTEMA_ID en Catálogo Maestro.`);
    if (mappedSystemIds.has(systemId)) throw new Error(`El SISTEMA_ID ${systemId} está duplicado en Catálogo Maestro.`);
    mappedSystemIds.add(systemId);
    const system = systemById.get(systemId);
    if (!system || !systemIsActive(system)) { removedOrInactive.push(id); continue; }
    if (!stockCode || !stock.has(stockCode)) throw new Error(`El producto ${id} no tiene un CODIGO_STOCK válido.`);
    const available = stock.get(stockCode);
    if (available <= 0) { hiddenByStock.push(id); continue; }
    const category = CATEGORY_CODES.get(normalize(record.CATEGORIA));
    const image = String(record.IMAGEN_LINK ?? "").trim();
    if (!category) throw new Error(`La categoría "${record.CATEGORIA}" del producto ${id} no está configurada.`);
    if (!String(record.NOMBRE ?? "").trim()) throw new Error(`El producto ${id} no tiene nombre.`);
    if (!image.startsWith("https://")) throw new Error(`El producto ${id} no tiene un enlace HTTPS de imagen.`);
    products.push({
      id,
      nombre: String(record.NOMBRE).trim(),
      desc: String(record.DESCRIPCION_CORTA || record.DESCRIPCION || "").trim(),
      cat: category,
      sourceBadge: normalize(record.BADGE) || null,
      uc: requiredNumber(system.uniCaja, `InventarioPro/uniCaja (${systemId})`),
      img: image,
      system,
      stock: available,
    });
  }
  const newSystemProducts = systemProducts.filter((product) => systemIsActive(product) && !mappedSystemIds.has(String(product.id ?? product.documentId)));
  if (newSystemProducts.length) throw new Error(`InventarioPro contiene productos nuevos aún no incorporados al Catálogo Maestro: ${newSystemProducts.map((product) => `${product.id}:${product.nombre}`).join(" | ")}`);
  if (!products.length) throw new Error("Ningún producto quedó disponible; se conserva el catálogo anterior.");
  console.log(`Disponibles: ${products.length}; agotados ocultos: ${hiddenByStock.length}; retirados/inactivos: ${removedOrInactive.length}.`);
  return products.sort((left, right) => left.id - right.id);
}

function priceIndex(priceRows) {
  const prices = new Map();
  for (const row of priceRows.slice(1)) {
    const id = parseNumber(row[0]);
    if (id === null) continue;
    if (prices.has(id)) throw new Error(`El ID ${id} está duplicado en Precios.`);
    prices.set(id, row);
  }
  return prices;
}

function storePhones(storeRows) {
  const [headers, ...rows] = storeRows;
  const whatsappRow = rows.find((row) => normalize(row[0]) === "whatsapp");
  if (!headers || !whatsappRow) throw new Error('No se encontró la fila "WhatsApp" en Datos Tiendas.');
  return Object.fromEntries(headers.slice(1).map((storeName, index) => {
    const phone = String(whatsappRow[index + 1] ?? "").replace(/\D/g, "");
    if (!/^591\d{8}$/.test(phone)) throw new Error(`WhatsApp inválido para ${storeName}: "${phone}".`);
    return [storeName, phone];
  }));
}

function buildStoreProducts(products, prices, store) {
  const output = [];
  for (const product of products) {
    const priceRow = prices.get(product.id);
    if (!priceRow) throw new Error(`No existe una fila de precios para el producto ${product.id}.`);
    let unitPrice, wholesalePrice, boxPrice;
    if (store.key === "lyu") {
      unitPrice = requiredNumber(product.system.precioUni, `InventarioPro/precioUni (${product.system.id})`);
      wholesalePrice = requiredNumber(product.system.precioDoc, `InventarioPro/precioDoc (${product.system.id})`);
      boxPrice = requiredNumber(product.system.precioCaja, `InventarioPro/precioCaja (${product.system.id})`);
    } else {
      unitPrice = parseNumber(priceRow[store.unitColumn]);
      wholesalePrice = parseNumber(priceRow[store.wholesaleColumn]);
      if (unitPrice === null || wholesalePrice === null) {
        console.warn(`AVISO: ${store.key.toUpperCase()} omite el producto ${product.id} porque todavía no tiene precios propios.`);
        continue;
      }
    }
    const result = {
      id: product.id,
      nombre: product.nombre,
      desc: product.desc,
      cat: product.cat,
      badge: product.sourceBadge ? (store.badgeMap[product.sourceBadge] ?? "nuevo") : null,
      pu: unitPrice,
      pm: wholesalePrice,
      uc: product.uc,
      img: product.img,
    };
    if (store.key === "lyu") result.pc = boxPrice;
    if (result.pm > result.pu) console.warn(`AVISO: ${store.key.toUpperCase()} producto ${product.id} tiene MAYOR (${result.pm}) mayor que UNIDAD (${result.pu}).`);
    output.push(result);
  }
  return output;
}

function imageData(product) {
  const photo = Array.isArray(product.fotos) ? product.fotos.find((value) => String(value).startsWith("data:image/")) : null;
  if (!photo) return null;
  const match = String(photo).match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/s);
  if (!match) return null;
  const extension = match[1] === "jpeg" ? "jpg" : match[1];
  const bytes = Buffer.from(match[2], "base64");
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) throw new Error(`La imagen de ${product.id} tiene un tamaño inválido.`);
  return { extension, bytes };
}

async function syncManagedImages(productsRows, systemProducts, photoCache = new Map()) {
  const systemById = new Map(systemProducts.map((product) => [String(product.id), product]));
  const changed = [];
  for (const record of rowsToObjects(productsRows)) {
    const systemId = String(record.SISTEMA_ID ?? "").trim();
    const filename = String(record.ARCHIVO_IMAGEN ?? "").trim();
    if (!systemId || !filename.startsWith("system-")) continue;
    const system = systemById.get(systemId);
    const data = photoCache.get(systemId) ?? (system ? imageData(await fetchSystemPhoto(system)) : null);
    if (!data) throw new Error(`El producto ${systemId} no tiene una imagen válida en InventarioPro.`);
    const expectedFilename = `system-${systemId}.${data.extension}`;
    if (filename !== expectedFilename) throw new Error(`ARCHIVO_IMAGEN de ${systemId} debe ser ${expectedFilename}, no ${filename}.`);
    const filePath = path.join(ROOT, "img", filename);
    let current = null;
    try { await access(filePath); current = await readFile(filePath); } catch { current = null; }
    if (!current || !current.equals(data.bytes)) {
      changed.push(path.relative(ROOT, filePath));
      if (!CHECK_ONLY) { await mkdir(path.dirname(filePath), { recursive: true }); await writeFile(filePath, data.bytes); }
    }
    const expectedLink = `${RAW_IMAGE_BASE}/${filename}`;
    if (String(record.IMAGEN_LINK ?? "").trim() !== expectedLink) throw new Error(`IMAGEN_LINK de ${systemId} debe ser ${expectedLink}.`);
  }
  return changed;
}

function replaceOnce(text, pattern, replacement, label) {
  const matches = text.match(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`));
  if (!matches || matches.length !== 1) throw new Error(`${label}: se esperaba 1 coincidencia y se encontraron ${matches?.length ?? 0}.`);
  return text.replace(pattern, replacement);
}

function updateHtml(html, products, phone, store) {
  let updated = replaceOnce(html, /const PRODUCTOS = \[[\s\S]*?\];/, `const PRODUCTOS = ${JSON.stringify(products)};`, `${store.file}/PRODUCTOS`);
  updated = replaceOnce(updated, /<strong>\d+<\/strong>\s*productos disponibles/i, `<strong>${products.length}</strong> productos disponibles`, `${store.file}/contador`);
  if (store.key === "shopix") updated = replaceOnce(updated, /<div class="num">\d+\+<\/div>/, `<div class="num">${products.length}+</div>`, `${store.file}/contador destacado`);
  const currentPhoneMatch = updated.match(/const WHATSAPP = "(\d+)";/);
  if (!currentPhoneMatch) throw new Error(`${store.file}: no se encontró const WHATSAPP.`);
  return updated.split(currentPhoneMatch[1]).join(phone);
}

async function main() {
  let [productsRows, priceRows, storeRows, stockRows, stockProductRows, systemProducts] = await Promise.all([
    fetchSheetCsv(CATALOG_SHEET_ID, "Productos"),
    fetchSheetCsv(CATALOG_SHEET_ID, "Precios"),
    fetchSheetCsv(CATALOG_SHEET_ID, "Datos Tiendas"),
    fetchSheetCsv(STOCK_SHEET_ID, "INVENTARIO"),
    fetchSheetCsv(STOCK_SHEET_ID, "PRODUCTOS"),
    fetchSystemProducts(),
  ]);
  const stock = stockIndex(stockRows);
  const prepared = await prepareNewProducts(productsRows, priceRows, stockProductRows, stock, systemProducts);
  if (prepared.payloads.length) {
    const result = await postCatalogProducts(prepared.payloads);
    console.log(`Catálogo Maestro: ${result.created.length} productos creados; ${result.skipped.length} ya existían.`);
    ({ productsRows, priceRows } = await waitForCatalogRows(prepared.payloads.map((product) => product.systemId)));
  }
  const imageChanges = await syncManagedImages(productsRows, systemProducts, prepared.photoCache);
  const sourceProducts = productIndex(productsRows, systemProducts, stock);
  const prices = priceIndex(priceRows);
  const phones = storePhones(storeRows);
  const changedFiles = [...imageChanges];
  for (const store of STORES) {
    const products = buildStoreProducts(sourceProducts, prices, store);
    const filePath = path.join(ROOT, store.file);
    const currentHtml = await readFile(filePath, "utf8");
    const updatedHtml = updateHtml(currentHtml, products, phones[store.sheetName], store);
    if (updatedHtml !== currentHtml) { changedFiles.push(store.file); if (!CHECK_ONLY) await writeFile(filePath, updatedHtml, "utf8"); }
    console.log(`${store.key.toUpperCase()}: ${products.length} productos, WhatsApp ${phones[store.sheetName]}`);
  }
  if (CHECK_ONLY && changedFiles.length) { console.error(`Desactualizados: ${changedFiles.join(", ")}`); process.exitCode = 2; }
  else if (changedFiles.length) console.log(`Actualizados: ${changedFiles.join(", ")}`);
  else console.log("Los cuatro catálogos ya estaban actualizados.");
}

main().catch((error) => { console.error(error.stack ?? error.message); process.exitCode = 1; });
