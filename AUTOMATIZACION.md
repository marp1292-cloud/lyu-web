# Automatización de catálogos

La sincronización usa tres fuentes con responsabilidades separadas:

1. **InventarioPro LYU v9.7.2** decide qué productos existen, cuáles fueron
   eliminados o inactivados y los precios de LYU (unidad, mayor y caja).
2. **Operaciones LYU - Bot IA**, pestaña `INVENTARIO`, decide si un producto
   tiene stock y puede mostrarse.
3. **Catalogo Maestro Multitienda v2** conserva los textos públicos, las
   categorías, la relación de IDs, los precios propios de las otras tiendas y
   los números de WhatsApp.

## Funcionamiento

1. GitHub revisa las tres fuentes cada hora.
2. Un producto se publica únicamente si existe y está activo en InventarioPro,
   tiene una relación `SISTEMA_ID`/`CODIGO_STOCK` y su stock es mayor que cero.
3. LYU toma siempre `precioUni`, `precioDoc` y `precioCaja` directamente de
   InventarioPro. QHATHU, SHOPIX y NOVA conservan sus precios propios del
   Catálogo Maestro; si un producto nuevo aún no tiene esos precios, se omite
   solamente en esa tienda.
4. Las imágenes nuevas se guardan en `img/system-<SISTEMA_ID>.<extension>` a
   partir de la fotografía registrada en InventarioPro.
5. Actualiza los cuatro catálogos y guarda el cambio en GitHub.
6. Netlify vuelve a publicar cada sitio conectado al repositorio.

Los identificadores de las tres fuentes se guardan como secretos privados de
GitHub Actions (`CATALOG_SHEET_ID`, `STOCK_SHEET_ID` y
`FIRESTORE_PROJECT_ID`); no se publican dentro del código del repositorio.

Si una fuente devuelve una lista incompleta, falta una relación, falta la
imagen de un producto nuevo o aparece un producto nuevo todavía no incorporado
al Catálogo Maestro, la automatización se detiene y conserva la última versión
correcta.

## Archivos generados

- `index.html`: IMPORTADORA LYU
- `qhathu/index.html`: QHATHU
- `shopix/index.html`: SHOPIX
- `nova/index.html`: NOVA MARKET

No se debe editar manualmente `const PRODUCTOS` en esos archivos. Los cambios
de catálogo se hacen en Google Sheets.

## Nuevos productos

Para publicar un producto nuevo se necesita:

- un ID único;
- nombre, categoría y descripción corta;
- un enlace HTTPS público a la imagen;
- precios de unidad, mayor y caja de LYU en InventarioPro;
- precios propios de QHATHU, SHOPIX y NOVA solamente cuando también se quiera
  publicar el producto en esas tiendas;
- `SISTEMA_ID` y `CODIGO_STOCK` inequívocos;
- una fotografía real registrada en InventarioPro.

Si falta un dato obligatorio, la automatización se detiene y conserva la última
versión correcta de los catálogos.

Cuando un precio mayorista supera al precio unitario, la automatización lo
informa como advertencia, pero respeta el valor escrito en la hoja y no modifica
decisiones comerciales por su cuenta.

## Ejecución manual

Desde GitHub se puede abrir **Actions → Sincronizar catálogos → Run workflow**
para actualizar inmediatamente sin esperar la siguiente revisión horaria.
