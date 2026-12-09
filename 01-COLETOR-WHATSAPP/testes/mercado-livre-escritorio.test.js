"use strict";

// Mensagem "mercado livre / despesa escritório" junto da foto (Rodrigo, 09/12/2026, #745/#746):
// o fornecedor e o Mercado Livre, o centro e o administrativo e a categoria e a de escritorio.

const test = require("node:test");
const assert = require("node:assert/strict");

const cadastros = require("../src/central/cadastros");
const regrasVmac = require("../src/central/regras-vmac");
const interpretador = require("../src/central/interpretador");

const HOJE = new Date("2026-12-09T15:00:00Z");
const RODRIGO = { id: "rodrigo", nome: "Rodrigo", papel: "GESTOR" };

function cad() {
    return { ...cadastros.carregar(), pessoas: [RODRIGO] };
}

function legendaDe(texto) {
    return interpretador.interpretar(cad(), { texto, temMidia: true, pessoa: RODRIGO, nomeRemetente: "Rodrigo" }).dados;
}

function previa(texto, ocr = {}) {
    const legenda = { ...legendaDe(texto), texto };
    return regrasVmac.montarPrevia({
        ocr: { data: "2026-12-09", valor: 534, confianca: 0.95, fornecedor: "LTDA", itens: [], ...ocr }, legenda,
        identificacao: { pessoa: RODRIGO, origem: "telefone" }, cad: cad(), hoje: HOJE, modelo: null,
    });
}

test("'mercado livre' na mensagem vira fornecedor e 'despesa escritório' vira centro administrativo", () => {
    const dados = legendaDe("mercado livre\ndespesa escritório");
    assert.equal(dados.fornecedor_texto, "MERCADO LIVRE");
    assert.equal(dados.escritorio, true);
    assert.equal(dados.projeto_texto, "Escritório");
    assert.deepEqual(dados.observacoes, []);
});

test("nota do Mercado Livre com razao social estranha: fornecedor, centro, categoria e cartao Inter", () => {
    const resultado = previa("mercado livre\ndespesa escritório");
    assert.equal(resultado.campos.fornecedor.valor, "MERCADO LIVRE");
    assert.match(resultado.campos.centro_custo.nome, /DESPESAS ADMINISTRATIVAS/);
    assert.equal(resultado.campos.categoria.nome, "Materiais p/ Escritório");
    assert.equal(resultado.campos.pagamento.cartao, "INTER");
    assert.ok(!resultado.pendencias.some((p) => /^Categoria n/.test(p)));
    assert.ok(!resultado.pendencias.some((p) => /Projeto\/centro de custo n/.test(p)));
});

test("sem 'escritório' na mensagem: so o fornecedor muda, o centro continua pendente", () => {
    const resultado = previa("mercado livre");
    assert.equal(resultado.campos.fornecedor.valor, "MERCADO LIVRE");
    assert.equal(resultado.campos.centro_custo.nome, null);
});

test("frases parecidas com escritorio", () => {
    for (const frase of ["escritório", "Despesas administrativas", "compra para o escritório", "Administrativo"]) {
        assert.equal(legendaDe(frase).escritorio, true, frase);
    }
    assert.notEqual(legendaDe("Almoço 3 pessoas").escritorio, true);
});
