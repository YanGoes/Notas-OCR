"use strict";

// "Notas a seguir no nome do Everson": as fotos seguintes do remetente sao do Everson.

const test = require("node:test");
const assert = require("node:assert/strict");

const banco = require("../src/central/banco");
const orquestrador = require("../src/central/orquestrador");
const { interpretar, INTENCOES } = require("../src/central/interpretador");

const YAN = "11112222333344@lid";
const cad = () => ({
    pessoas: [
        { id: "yan", nome: "Yan", telefone: "5561900000009", papel: "OPERADOR", pasta_drive: "Yan" },
        { id: "everson", nome: "Everson", telefone: "5561900000008", papel: "OPERADOR", pasta_drive: "Everson" },
    ],
    projetos: [], centros: [], veiculos: [], cartoes: [], categorias: [], fornecedores: { recorrentes: [] },
});
const vinculado = (db) => db.prepare("INSERT INTO remetentes_vinculados (whatsapp_id, pessoa_id, origem, vinculado_em) VALUES (?,?,?,?)")
    .run(YAN, "yan", "teste", new Date().toISOString());

test("interpreta a instrucao e a volta ao proprio nome", () => {
    const c = cad();
    const a = interpretar(c, { texto: "Notas a seguir no nome do Everson" });
    assert.equal(a.intencao, INTENCOES.NOTAS_NO_NOME_DE);
    assert.equal(a.dados.em_nome_de, "everson");
    assert.equal(interpretar(c, { texto: "Notas no nome da Lilian" }).dados.em_nome_de, "lilian");
    assert.equal(interpretar(c, { texto: "voltei pro meu nome" }).dados.voltar_ao_proprio_nome, true);
    assert.notEqual(interpretar(c, { texto: "Despesas do dia 20/11/26\nCartao bb" }).intencao, INTENCOES.NOTAS_NO_NOME_DE);
});

test("fotos depois da instrucao saem no nome do Everson; depois de voltar, no do Yan", () => {
    const db = banco.abrir(":memory:"); const c = cad(); vinculado(db);
    const texto = (id, t, hora) => orquestrador.processarMensagemTexto(db, c,
        { grupoId: "g@g.us", mensagemId: id, remetenteId: YAN, remetenteNome: "Yanzin", texto: t, enviadaEm: `2026-12-03T${hora}:00Z` });
    const foto = (id, hora) => orquestrador.processarFoto(db, c, {
        arquivo: `f-${id}.jpg`, sha256: `h-${id}`, hoje: new Date("2026-12-03T15:00:00Z"),
        brutoAzure: { analyzeResult: { content: `PADARIA ${id}\nTOTAL 20,00`, documents: [{ fields: { Total: { type: "currency", valueCurrency: { amount: 20 + id.length } } } }] } },
        meta: { id_mensagem: id, id_grupo: "g@g.us", remetente: YAN, remetente_nome: "Yanzin", legenda: "Lanche", recebido_em_ms: Date.parse(`2026-12-03T${hora}:00Z`) },
    }).despesas[0];
    const op = (id) => JSON.parse(db.prepare("SELECT campos FROM despesas WHERE id = ?").get(id).campos).remetente.valor;

    const antes = foto("a", "12:30");
    texto("t1", "Notas a seguir no nome do Everson", "12:38");
    const durante = foto("bb", "12:40");
    texto("t2", "voltei pro meu nome", "12:50");
    const depois = foto("ccc", "12:55");
    assert.equal(op(antes), "Yan");
    assert.equal(op(durante), "Everson");
    assert.equal(op(depois), "Yan");
});
