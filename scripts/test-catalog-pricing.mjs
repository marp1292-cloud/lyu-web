#!/usr/bin/env node

import assert from "node:assert/strict";
import { choosePriceReference, inferCatalogCategory } from "./catalog-pricing.mjs";

const complete = { qhathuUnit: 1, qhathuWholesale: 1, shopixUnit: 1, shopixWholesale: 1, novaUnit: 1, novaWholesale: 1 };
const examples = [
  {
    product: { id: 126, name: "Moledor de Granos de 8 cuchillas", category: "Cocina", lyuUnit: 130, lyuWholesale: 120, lyuBox: 110 },
    expected: 102,
    candidates: [
      { id: 4, name: "Alcancía Electrónica", category: "Hogar y Organización", lyuUnit: 130, lyuWholesale: 120, lyuBox: 105, ...complete },
      { id: 102, name: "Set de 7 Tapers Herméticos", category: "Cocina", lyuUnit: 140, lyuWholesale: 125, lyuBox: 110, ...complete },
    ],
  },
  {
    product: { id: 127, name: "Parche para Varices (12u)", category: "Belleza y Cuidado Personal", lyuUnit: 20, lyuWholesale: 17, lyuBox: 11 },
    expected: 124,
    candidates: [
      { id: 50, name: "Rodillo Quita Pelusas", category: "Limpieza", lyuUnit: 19, lyuWholesale: 15, lyuBox: 11, ...complete },
      { id: 124, name: "Parches Desintoxicantes Kinoki", category: "Belleza y Cuidado Personal", lyuUnit: 15, lyuWholesale: 13, lyuBox: 10, ...complete },
    ],
  },
  {
    product: { id: 128, name: "Masajeador de Cuello y Espalda tipo Manito", category: "Belleza y Cuidado Personal", lyuUnit: 160, lyuWholesale: 150, lyuBox: 145 },
    expected: 42,
    candidates: [
      { id: 42, name: "Set Magnético 128 Piezas", category: "Niños, Auto y Más", lyuUnit: 170, lyuWholesale: 150, lyuBox: 150, ...complete },
      { id: 86, name: "Grifo Calentador", category: "Cocina", lyuUnit: 175, lyuWholesale: 150, lyuBox: 140, ...complete },
    ],
  },
  {
    product: { id: 129, name: "Trapeador Auto Exprimible", category: "Limpieza", lyuUnit: 35, lyuWholesale: 30, lyuBox: 25 },
    expected: 17,
    candidates: [
      { id: 117, name: "Purificador de Agua", category: "Cocina", lyuUnit: 35, lyuWholesale: 30, lyuBox: 25, ...complete },
      { id: 17, name: "Trapeador Giratorio 360", category: "Limpieza", lyuUnit: 39, lyuWholesale: 30, lyuBox: 25, ...complete },
    ],
  },
  {
    product: { id: 130, name: "Dron Espada a Control Remoto", category: "Niños, Auto y Más", lyuUnit: 160, lyuWholesale: 150, lyuBox: 137 },
    expected: 42,
    candidates: [
      { id: 86, name: "Grifo Calentador", category: "Cocina", lyuUnit: 175, lyuWholesale: 150, lyuBox: 140, ...complete },
      { id: 42, name: "Set Magnético 128 Piezas", category: "Niños, Auto y Más", lyuUnit: 170, lyuWholesale: 150, lyuBox: 150, ...complete },
    ],
  },
];

for (const example of examples) {
  assert.equal(choosePriceReference(example.product, example.candidates).candidate.id, example.expected, example.product.name);
}
assert.equal(inferCatalogCategory("Hogar", "Trapeador auto exprimible"), "Limpieza");
assert.equal(inferCatalogCategory("Varios", "Masajeador de cuello"), "Belleza y Cuidado Personal");
assert.equal(inferCatalogCategory("Niños", "Dron espada"), "Niños, Auto y Más");
console.log("Reglas de precios verificadas con los cinco productos incorporados manualmente.");
