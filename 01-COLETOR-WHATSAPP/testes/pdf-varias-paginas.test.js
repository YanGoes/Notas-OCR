"use strict";

// PDF de varias paginas (fatura do Mercado Livre + DANFE) virava DUAS notas
// (#745/#746, 09/12/2026). Mesma compra = uma nota so.

const test = require("node:test");
const assert = require("node:assert/strict");
const { dividirDocumentos } = require("../src/central/documentos");

function pagina(numero, texto, { total = null, data = null } = {}) {
    const fields = {};
    if (total) fields.Total = { type: "currency", valueCurrency: { amount: total }, confidence: 0.95, content: String(total) };
    if (data) fields.TransactionDate = { type: "date", valueDate: data, confidence: 0.9, content: data };
    return { texto, documento: { docType: "receipt.retailMeal", boundingRegions: [{ pageNumber: numero }], fields } };
}

function pdf(...paginas) {
    let conteudo = "";
    const documents = paginas.map((p) => {
        const offset = conteudo.length;
        conteudo += `${p.texto}\n`;
        return { ...p.documento, spans: [{ offset, length: p.texto.length }] };
    });
    return { analyzeResult: { content: conteudo, documents, pages: paginas.map((_, i) => ({ pageNumber: i + 1 })) } };
}

const CHAVE = "35261208339569000198550010003236001001296186";

test("fatura + DANFE do mesmo PDF (pagina 2 sem valor) = UMA nota, com a chave da DANFE", () => {
    const docs = dividirDocumentos(pdf(
        pagina(1, "Fatura Mercado Livre\nSuporte para monitor\nTotal R$ 534,00", { total: 534, data: "2026-12-09" }),
        pagina(2, `DANFE\nDocumento auxiliar da nota fiscal eletronica\nChave de acesso ${CHAVE}`),
    ));
    const principais = docs.filter((d) => d.papel === "PRINCIPAL");
    assert.equal(principais.length, 1);
    assert.equal(principais[0].ocr.valor, 534);
    assert.equal(docs.find((d) => d.papel === "COMPLEMENTAR").principal_indice, principais[0].indice);
});

test("PDF com o MESMO valor nas duas paginas = uma nota", () => {
    const docs = dividirDocumentos(pdf(
        pagina(1, "Pedido 123\nTotal R$ 221,90", { total: 221.9 }),
        pagina(2, "Nota fiscal\nValor total R$ 221,90", { total: 221.9, data: "2026-12-08" }),
    ));
    assert.equal(docs.filter((d) => d.papel === "PRINCIPAL").length, 1);
    assert.equal(docs.find((d) => d.papel === "PRINCIPAL").ocr.data, "2026-12-08");
});

test("PDF com valores DIFERENTES em cada pagina continua sendo duas compras", () => {
    const docs = dividirDocumentos(pdf(
        pagina(1, "Nota 1\nTotal R$ 100,00", { total: 100 }),
        pagina(2, "Nota 2\nTotal R$ 250,00", { total: 250 }),
    ));
    assert.equal(docs.filter((d) => d.papel === "PRINCIPAL").length, 2);
});

test("foto com duas notas (mesma pagina) nao e afetada: continua separando", () => {
    const bruto = pdf(pagina(1, "Nota A\nTotal R$ 30,00", { total: 30 }), pagina(1, "Nota B", {}));
    const docs = dividirDocumentos(bruto);
    assert.equal(docs.filter((d) => d.papel === "PRINCIPAL").length, 2);
});
