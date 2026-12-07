"use strict";

// Foto com 2 recibos de pedagio um embaixo do outro (#579, 16/11/2026): o Azure
// devolve um documento so, com dois valores, e a nota ficava sem valor.
const test = require("node:test");
const assert = require("node:assert/strict");
const { dividirDocumentos, recibosEmpilhados } = require("../src/central/documentos");

const TEXTO = [
    "Registro de Passagem Veicular (RPV) 22:47",
    "CCRRIOSP CNPJ: 44.319.688/0001-42 16.11.2026",
    "P5 - JACAREI Via: 12 Norte Arrecadador:90153",
    "Placa:",
    "Valor:R$ 12.30 Credito",
    "TRIB .: 18,24% (IBPT)",
    "Recibo: T6GUVQVJ86AJ",
    "Registro de Passagem Veicular (RPV)",
    "CRRIOSP CNPJ: 44.319.688/0001-42 16.11.2026 21:34:",
    "P3 - GUARAREMA NORTE Via:09 Norte Arrecadador:62125",
    "DFE: 0015003009179487565301221003A Placa: RBT2E25",
    "Valor:R$ 4.60 Credito",
    "Recibo: T8JCALVJ84MI",
].join("\n");

test("recibos de pedagio empilhados viram uma nota cada, com o proprio valor e hora", () => {
    const bruto = { analyzeResult: { content: TEXTO, documents: [{ docType: "receipt", fields: {} }] } };
    const docs = dividirDocumentos(bruto);
    assert.equal(docs.length, 2);
    assert.deepEqual(docs.map((d) => d.ocr.valor), [12.3, 4.6]);
    assert.deepEqual(docs.map((d) => d.ocr.hora), ["22:47:00", "21:34:00"]);
    assert.deepEqual(docs.map((d) => d.ocr.data), ["2026-11-16", "2026-11-16"]);
    assert.ok(docs.every((d) => d.papel === "PRINCIPAL" && d.ocr.separada_da_foto.metodo === "recibos_empilhados"));
    assert.ok(docs.every((d) => /RBT-?2E25/.test(d.ocr.placa)), "placa da foto vale para os dois");
});

test("um recibo so, ou cabecalho repetido sem valor em cada parte, nao separa", () => {
    assert.equal(recibosEmpilhados(TEXTO.split("\n").slice(0, 7).join("\n")), null);
    assert.equal(recibosEmpilhados("Registro de Passagem\nValor:R$ 1.00\nRegistro de Passagem\nsem valor"), null);
    assert.equal(recibosEmpilhados("CUPOM FISCAL\nTOTAL R$ 10,00"), null);
});
