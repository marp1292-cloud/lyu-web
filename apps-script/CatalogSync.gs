const PRODUCTS_SHEET = "Productos";
const PRICES_SHEET = "Precios";
const PRODUCTS_WIDTH = 21;
const PRICES_WIDTH = 26;

function jsonResponse(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return jsonResponse({ ok: true, service: "catalog-sync" });
}

function doPost(event) {
  try {
    const body = JSON.parse(event.postData && event.postData.contents || "{}");
    const expectedToken = PropertiesService.getScriptProperties().getProperty("SYNC_TOKEN");
    if (!expectedToken || body.token !== expectedToken) return jsonResponse({ ok: false, error: "No autorizado" });
    if (body.action !== "upsertNewProducts" || !Array.isArray(body.products)) {
      return jsonResponse({ ok: false, error: "Solicitud inválida" });
    }
    return jsonResponse(upsertNewProducts(body.products));
  } catch (error) {
    return jsonResponse({ ok: false, error: String(error && error.stack || error) });
  }
}

function appendStyledRow(sheet, headerRows, width, values) {
  const lastRow = Math.max(sheet.getLastRow(), headerRows);
  const targetRow = lastRow + 1;
  if (targetRow > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 1);
  if (lastRow > headerRows) {
    const source = sheet.getRange(lastRow, 1, 1, width);
    const target = sheet.getRange(targetRow, 1, 1, width);
    source.copyTo(target, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    source.copyTo(target, SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
  }
  sheet.getRange(targetRow, 1, 1, width).setValues([values]);
  return targetRow;
}

function productRowsBySystemId(sheet) {
  const lastRow = sheet.getLastRow();
  const result = {};
  if (lastRow < 2) return result;
  const values = sheet.getRange(2, 1, lastRow - 1, PRODUCTS_WIDTH).getValues();
  values.forEach(function(row, index) {
    const systemId = String(row[18] || "").trim();
    if (systemId) result[systemId] = { id: Number(row[0]), row: index + 2 };
  });
  return result;
}

function nextProductId(productsSheet) {
  const lastRow = productsSheet.getLastRow();
  if (lastRow < 2) return 1;
  return Math.max.apply(null, productsSheet.getRange(2, 1, lastRow - 1, 1).getValues().map(function(row) {
    return Number(row[0]) || 0;
  })) + 1;
}

function upsertNewProducts(products) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    if (!spreadsheet) throw new Error("No se pudo abrir el Catálogo Maestro.");
    const productsSheet = spreadsheet.getSheetByName(PRODUCTS_SHEET);
    const pricesSheet = spreadsheet.getSheetByName(PRICES_SHEET);
    if (!productsSheet || !pricesSheet) throw new Error("No se encontraron las pestañas Productos y Precios.");
    const existing = productRowsBySystemId(productsSheet);
    let id = nextProductId(productsSheet);
    const created = [], skipped = [];
    products.forEach(function(product) {
      const systemId = String(product.systemId || "").trim();
      if (!systemId) throw new Error("Un producto no contiene systemId.");
      if (existing[systemId]) {
        skipped.push({ systemId: systemId, id: existing[systemId].id });
        return;
      }
      const currentId = id++;
      const sku = "PROD-" + String(currentId).padStart(3, "0");
      appendStyledRow(productsSheet, 1, PRODUCTS_WIDTH, [
        currentId, sku, product.category, product.name, product.description, product.keywords,
        product.lyuUnit, product.lyuWholesale, product.lyuBox, product.minWholesale, product.unitsPerBox,
        product.stock > 0 ? "Disponible" : "Agotado", product.imageLink, product.imageFilename,
        product.shortDescription, "nuevo", "Sí", product.stock > 0 ? "Sí" : "No",
        systemId, product.systemCode, product.stockCode,
      ]);
      appendStyledRow(pricesSheet, 2, PRICES_WIDTH, [
        currentId, product.name, product.category, product.unitsPerBox,
        product.lyuUnit, product.lyuWholesale, product.lyuBox, product.minWholesale,
        product.qhathuUnit, product.qhathuWholesale, "", product.minWholesale,
        product.shopixUnit, product.shopixWholesale, "", product.minWholesale,
        product.novaUnit, product.novaWholesale, "", product.minWholesale,
        "", "", "", "", "Completo", product.note,
      ]);
      existing[systemId] = { id: currentId };
      created.push({ systemId: systemId, id: currentId, referenceId: product.referenceId });
    });
    SpreadsheetApp.flush();
    return { ok: true, created: created, skipped: skipped };
  } finally {
    lock.releaseLock();
  }
}
