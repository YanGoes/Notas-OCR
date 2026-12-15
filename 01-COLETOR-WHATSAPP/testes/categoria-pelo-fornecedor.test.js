"use strict";

// Fornecedor que ja diz a categoria (Yan, 15/12/2026): LAVANDERIA no fornecedor = categoria
// Lavanderia, FARMÁCIA = Farmácia etc. (configuracao/fornecedores_recorrentes.json).

const test = require("node:test");
const assert = require("node:assert/strict");

const cadastros = require("../src/central/cadastros");
const { categoriaPeloFornecedor, TIPOS_CATEGORIA_PROPRIA } = require("../src/central/regras-vmac");

const cad = cadastros.carregar();

test("lavanderia, farmacia, estacionamento e ferragens dizem a categoria", () => {
    assert.equal(categoriaPeloFornecedor(cad, "LAVANDERIA DE ROUPAS")?.nome, "Lavanderia");
    assert.equal(categoriaPeloFornecedor(cad, null, "Drogaria São Paulo")?.nome, "Farmácia");
    assert.equal(categoriaPeloFornecedor(cad, "Estacionamento Central")?.nome, "Estacionamento");
    assert.equal(categoriaPeloFornecedor(cad, "Loja de Ferragens")?.nome, "MATERIAL DE CAMPO");
    assert.equal(categoriaPeloFornecedor(cad, "LAVA JATO - TIAGO TOMAZ DA SILVA")?.nome, "Lavagem de Veículo");
});

test("fornecedor generico ou palavra no meio de outra nao muda a categoria", () => {
    assert.equal(categoriaPeloFornecedor(cad, "RESTAURANTES"), null);
    assert.equal(categoriaPeloFornecedor(cad, "SUPERMERCADO"), null);
    assert.equal(categoriaPeloFornecedor(cad, "Recargas"), null);
    assert.equal(categoriaPeloFornecedor(cad), null);
});

test("refeicao, hospedagem, abastecimento e manutencao mantem a categoria do tipo", () => {
    for (const tipo of ["ALMOCO", "JANTAR", "HOSPEDAGEM", "ABASTECIMENTO", "MANUTENCAO"]) assert.ok(TIPOS_CATEGORIA_PROPRIA.has(tipo));
    assert.ok(!TIPOS_CATEGORIA_PROPRIA.has("OUTROS"));
});
