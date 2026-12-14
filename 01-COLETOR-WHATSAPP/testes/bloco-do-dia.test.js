"use strict";

// Bloco do dia (pedido do Yan, 14/12/2026): tudo o que o operador manda do cabecalho com
// data ate o proximo cabecalho e lido. "5 pessoas" depois da foto, nomes na legenda,
// "6 pessoas" no fim do dia e "02 almoço" escrito a mao na nota viram pessoas.

const test = require("node:test");
const assert = require("node:assert/strict");

const banco = require("../src/central/banco");
const orquestrador = require("../src/central/orquestrador");
const { interpretar, extrair, nomesNaLinha } = require("../src/central/interpretador");

const ALMIR = "5511999990000@s.whatsapp.net";
const cad = () => ({
    pessoas: [
        { id: "almir", nome: "Almir", telefone: "5511999990000", papel: "OPERADOR", pasta_drive: "Almir" },
        { id: "everson", nome: "Everson", telefone: "5561900000008", papel: "OPERADOR" },
        { id: "cris", nome: "Cris VMAC", telefone: "5561900000007", papel: "OPERADOR", apelidos: ["Cris", "Barba"] },
    ],
    projetos: [], centros: [], veiculos: [], cartoes: [], categorias: [], fornecedores: { recorrentes: [] },
});

function cenario() {
    const db = banco.abrir(":memory:"); const c = cad();
    const texto = (id, t, hora) => orquestrador.processarMensagemTexto(db, c,
        { grupoId: "g@g.us", mensagemId: id, remetenteId: ALMIR, remetenteNome: "Almir VMAC", texto: t, enviadaEm: `2026-12-12T${hora}:00Z` });
    const foto = (id, hora, legenda = "", { valor = 120, manuscrito = null } = {}) => {
        const conteudo = `RESTAURANTE ${id}\nALMOCO\nTOTAL ${valor},00${manuscrito ? `\n${manuscrito}` : ""}`;
        const styles = manuscrito ? [{ isHandwritten: true, confidence: 0.9, spans: [{ offset: conteudo.indexOf(manuscrito), length: manuscrito.length }] }] : [];
        return orquestrador.processarFoto(db, c, {
            arquivo: `f-${id}.jpg`, sha256: `h-${id}`, hoje: new Date("2026-12-12T23:00:00Z"),
            brutoAzure: { analyzeResult: { content: conteudo, styles, documents: [{ fields: { Total: { type: "currency", valueCurrency: { amount: valor } } } }] } },
            meta: { id_mensagem: id, id_grupo: "g@g.us", remetente: ALMIR, remetente_nome: "Almir VMAC", legenda, recebido_em_ms: Date.parse(`2026-12-12T${hora}:00Z`) },
        }).despesas[0];
    };
    const pessoas = (id) => JSON.parse(db.prepare("SELECT campos FROM despesas WHERE id = ?").get(id).campos).pessoas;
    return { db, texto, foto, pessoas };
}

test("nomes na legenda viram pessoas; lugar, tipos e conversa nao", () => {
    const c = cad();
    assert.deepEqual(nomesNaLinha(c, "Já tá Almir / barba"), ["Almir", "barba"]);
    assert.equal(nomesNaLinha(c, "Gustavo/Everson/Guilherme").length, 3);
    assert.equal(nomesNaLinha(c, "Almir e Gustavo").length, 2);
    for (const nao of ["SP / rio  Dutra", "Mercado / cafe", "Obrigado", "Lorran", "Despesas 12/12"]) assert.equal(nomesNaLinha(c, nao), null, nao);
    assert.equal(interpretar(c, { texto: "Gustavo/Everson/Guilherme", temMidia: true }).dados.pessoas.quantidade, 3);
});

test("escrito a mao: 'N almoço/refeição' conta pessoas, nome de garcom nao", () => {
    const c = cad();
    assert.equal(extrair(c, "29/10/26\n02 almoço\n94,00", { manuscrito: true }).pessoas.quantidade, 2);
    assert.equal(extrair(c, "Kebin\n3 janTas", { manuscrito: true }).pessoas.quantidade, 3);
    assert.equal(extrair(c, "Taboada\n6 Refeição\n197,00", { manuscrito: true }).pessoas.quantidade, 6);
    assert.equal(extrair(c, "Lucio", { manuscrito: true }).pessoas, null);
    assert.equal(extrair(c, "Flávia\n40,00", { manuscrito: true }).pessoas, null);
});

test("'5 pessoas' mandado logo depois da foto vale para ela; 'Obrigado' e ignorado", () => {
    const { texto, foto, pessoas } = cenario();
    texto("h", "Despesas 12/12/2026\nCartão inter credito\nQtd 1 abastecimento", "20:00");
    const almoco = foto("a", "20:08", "Almoço");
    texto("t1", "5 pessoas", "20:09");
    texto("t2", "Obrigado", "20:10");
    const p = pessoas(almoco);
    assert.equal(p.valor, 5);
    assert.equal(p.origem, "mensagem_depois_da_foto");
});

test("nomes na legenda vencem o 'Qtd' do cabecalho (so 3 comeram)", () => {
    const { texto, foto, pessoas } = cenario();
    texto("h", "Despesas 12/12/2026\nCartão inter credito\nQtd 6 janta", "20:00");
    const janta = foto("j", "20:34", "Gustavo/Everson/Guilherme");
    assert.equal(pessoas(janta).valor, 3);
    assert.equal(pessoas(janta).origem, "nomes_na_legenda");
});

test("'6 pessoas' no fim do dia vale para as refeicoes sem informacao e vence o 'Qtd' do cabecalho", () => {
    const { texto, foto, pessoas } = cenario();
    texto("h", "Despesas 12/12/2026\nCartão inter credito\nQtd 5 almoço", "20:00");
    const almoco = foto("a", "20:33", "Almoço");
    const janta = foto("j", "20:34", "Já tá Almir / barba");
    texto("fim", "6 pessoas", "20:37");
    assert.equal(pessoas(almoco).valor, 6);
    assert.equal(pessoas(almoco).origem, "mensagem_do_bloco");
    assert.equal(pessoas(janta).valor, 2); // a legenda da foto continua valendo primeiro
});

test("o bloco termina no proximo cabecalho com data", () => {
    const { texto, foto, pessoas } = cenario();
    texto("h1", "Despesas 11/12/2026\nCartão inter credito", "20:00");
    const almoco = foto("a", "20:10", "Almoço");
    texto("h2", "Despesas 12/12/2026\nCartão inter credito", "20:20");
    texto("t", "9 pessoas", "20:21");
    assert.notEqual(pessoas(almoco).valor, 9);
});

test("'02 almoço' escrito a mao na nota vira 2 pessoas quando a legenda nao diz", () => {
    const { texto, foto, pessoas } = cenario();
    texto("h", "Despesas 12/12/2026\nCartão inter credito", "20:00");
    const almoco = foto("m", "20:10", "", { manuscrito: "02 almoço" });
    assert.equal(pessoas(almoco).valor, 2);
    assert.equal(pessoas(almoco).origem, "escrito_na_nota");
});
