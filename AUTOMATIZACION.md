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
   InventarioPro. Cuando aparece un producto nuevo, la automatización busca en
   el Catálogo Maestro un producto de precio LYU igual o cercano. Favorece el
   mismo tipo de producto y la misma categoría, copia de esa referencia los
   precios de unidad y mayor de QHATHU, SHOPIX y NOVA, y anota el ID de la
   referencia usada en la columna `NOTA` de `Precios`.
4. Las imágenes nuevas se guardan en `img/system-<SISTEMA_ID>.<extension>` a
   partir de la fotografía registrada en InventarioPro.
5. Si el producto es nuevo, crea automáticamente sus filas en `Productos` y
   `Precios` del Catálogo Maestro antes de publicar.
6. Actualiza los cuatro catálogos y guarda el cambio en GitHub.
7. Netlify vuelve a publicar cada sitio conectado al repositorio.

Los identificadores de las tres fuentes y las credenciales del escritor del
Catálogo Maestro se guardan como secretos privados de GitHub Actions
(`CATALOG_SHEET_ID`, `STOCK_SHEET_ID`, `FIRESTORE_PROJECT_ID`,
`CATALOG_SYNC_URL` y `CATALOG_SYNC_TOKEN`); no se publican dentro del código
del repositorio.

Si una fuente devuelve una lista incompleta, no se puede relacionar con
seguridad el producto de la hoja de stock, falta la imagen o no existe una
referencia con precios completos, la automatización se detiene y conserva la
última versión correcta.

## Archivos generados

- `index.html`: IMPORTADORA LYU
- `qhathu/index.html`: QHATHU
- `shopix/index.html`: SHOPIX
- `nova/index.html`: NOVA MARKET

No se debe editar manualmente `const PRODUCTOS` en esos archivos. Los cambios
de catálogo se hacen en Google Sheets.

## Nuevos productos

Para publicar un producto nuevo se necesita:

- nombre y categoría en el sistema/hoja de productos;
- precios de unidad, mayor y caja de LYU en InventarioPro;
- una relación inequívoca con el producto de la hoja de stock;
- una fotografía real registrada en InventarioPro.

La automatización asigna el siguiente ID y SKU, crea los enlaces de imagen,
completa `SISTEMA_ID`/`CODIGO_STOCK` y hereda los precios de las otras tiendas
de la mejor referencia disponible. No modifica los precios de productos que ya
existen en el Catálogo Maestro.

Si falta un dato obligatorio, la automatización se detiene y conserva la última
versión correcta de los catálogos.

Cuando un precio mayorista supera al precio unitario, la automatización lo
informa como advertencia, pero respeta el valor escrito en la hoja y no modifica
decisiones comerciales por su cuenta.

## Ejecución manual

Desde GitHub se puede abrir **Actions → Sincronizar catálogos → Run workflow**
para actualizar inmediatamente sin esperar la siguiente revisión horaria.
