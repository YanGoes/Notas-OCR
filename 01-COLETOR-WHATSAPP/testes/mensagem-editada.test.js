"use strict";

// Mensagem EDITADA no WhatsApp (caso do Everson, 17/12/2026): ele mandou o
// cabecalho "Despesas do dia 09/12 ... Centro de custo: adm" e depois editou
// para "08/12 ... fwd Dutra". A Central continuava com o texto antigo (adm).
const test = require("node:test");
const assert = require("node:assert/strict");

const banco = require("../src/central/banco");
const orquestrador = require("../src/central/orquestrador");

const GRUPO = "everson@g.us";
const EVERSON = "5561900000011@s.whatsapp.net";

const cad = {
    pessoas: [{ id: "everson", nome: "Everson", telefone: "5561900000011", papel: "OPERADOR" }],
    projetos: [
        { nome_oficial: "VMAC ADM", id_conta_azul: "11111111-1111-4111-8111-111111111111", ativo: true, apelidos: ["adm"] },
        { nome_oficial: "MOTIVA RIO/SP", id_conta_azul: "22222222-2222-4222-8222-222222222222", ativo: true, apelidos: ["fwd Dutra", "Dutra"] },
    ],
    centros: [], veiculos: [], cartoes: [], categorias: [],
    fornecedores: { fornecedor_generico_mercado: "MERCADO", recorrentes: [] },
};

const BRUTO = { analyzeResult: { content: "RESTAURANTE X\nTOTAL R$ 50,00\n", documents: [{ docType: "receipt", confidence: 0.99, spans: [{ offset: 0, length: 30 }],
    fields: { MerchantName: { valueString: "RESTAURANTE X", confidence: 0.99 }, Total: { type: "currency", valueCurrency: { amount: 50 }, confidence: 0.99 },
        TransactionDate: { type: "date", valueDate: "2026-12-08", confidence: 0.99 } } }] } };

const cabecalho = (dia, centro) => `Despesas do dia \n${dia}/12/26\nCartao bb : debto\nCentro de custo: ${centro}\nObs:`;

function texto(db, id, mensagem, em) {
    return orquestrador.processarMensagemTexto(db, cad, { grupoId: GRUPO, mensagemId: id, remetenteId: EVERSON, remetenteNome: "Everson", enviadaEm: em, texto: mensagem });
}
function foto(db, em, legenda = "") {
    const arquivo = `f-${Math.random()}.jpg`;
    const r = orquestrador.processarFoto(db, cad, { arquivo, sha256: `h-${Math.random()}`, brutoAzure: BRUTO, hoje: new Date("2026-12-17T12:00:00Z"),
        meta: { id_mensagem: `m-${arquivo}`, id_grupo: GRUPO, remetente: EVERSON, remetente_nome: "Everson", legenda, recebido_em_ms: Date.parse(em) } });
    return r.despesas[0];
}
const centro = (db, id) => orquestrador.lerDespesa(db, id).campos.centro_custo?.nome || null;
const editar = (db, id, novo) => orquestrador.editarMensagem(db, cad, { grupoId: GRUPO, mensagemId: id, texto: novo, editadaEm: "2026-12-17T23:39:00Z" });

test("cabecalho editado de 'adm' para 'fwd Dutra': as notas daquele dia passam para o Dutra, as do dia anterior continuam adm", () => {
    const db = banco.abrir(":memory:");
    texto(db, "h1", cabecalho("07", "adm"), "2026-12-17T20:35:57-03:00");
    const dia7 = foto(db, "2026-12-17T20:36:06-03:00");
    texto(db, "h2", cabecalho("09", "adm"), "2026-12-17T20:37:00-03:00");
    // O coletor junta o texto mandado logo antes a foto seguinte (vira a legenda dela).
    const dia8a = foto(db, "2026-12-17T20:37:08-03:00", cabecalho("09", "adm"));
    const dia8b = foto(db, "2026-12-17T20:37:19-03:00");
    texto(db, "h3", cabecalho("09", "fwd Dutra"), "2026-12-17T20:42:10-03:00");
    const dia9 = foto(db, "2026-12-17T20:42:22-03:00");
    assert.equal(centro(db, dia8a), "VMAC ADM");
    assert.equal(centro(db, dia8b), "VMAC ADM");

    const r = editar(db, "h2", cabecalho("08", "fwd Dutra"));
    assert.equal(r.mudou, true);
    assert.deepEqual(r.refeitas.sort(), [dia8a, dia8b].sort());
    assert.equal(centro(db, dia8a), "MOTIVA RIO/SP");
    assert.equal(centro(db, dia8b), "MOTIVA RIO/SP");
    assert.equal(centro(db, dia7), "VMAC ADM");
    assert.equal(centro(db, dia9), "MOTIVA RIO/SP");

    // A mensagem guarda o texto novo e o antigo.
    const msg = db.prepare("SELECT texto, interpretacao FROM mensagens WHERE mensagem_id = 'h2'").get();
    assert.match(msg.texto, /fwd Dutra/);
    assert.match(JSON.parse(msg.interpretacao).edicoes[0].texto_anterior, /adm/);
    assert.equal(db.prepare("SELECT data_declarada FROM lotes WHERE mensagem_ref = (SELECT id FROM mensagens WHERE mensagem_id = 'h2')").get().data_declarada, "2026-12-08");
});

test("nota ja corrigida por pessoa nao e refeita: ganha aviso e pendencia para conferir", () => {
    const db = banco.abrir(":memory:");
    texto(db, "h1", cabecalho("09", "adm"), "2026-12-17T20:37:00-03:00");
    const nota = foto(db, "2026-12-17T20:37:19-03:00");
    db.prepare(`INSERT INTO correcoes (despesa_id, campo, valor_anterior, valor_novo, tipo_erro, autor, em) VALUES (?, 'valor', '50', '55', 'LEITURA', 'Yan', ?)`)
        .run(nota, new Date().toISOString());

    const r = editar(db, "h1", cabecalho("08", "fwd Dutra"));
    assert.deepEqual(r.refeitas, []);
    assert.deepEqual(r.avisadas.map((a) => a.id), [nota]);
    const d = orquestrador.lerDespesa(db, nota);
    assert.equal(d.campos.centro_custo?.nome, "VMAC ADM");
    assert.ok(d.avisos.some((a) => /editou a mensagem/.test(a)));
    assert.ok(d.pendencias.some((p) => /editou a mensagem/.test(p)));

    // A mesma edicao chegando de novo nao repete o aviso.
    assert.equal(editar(db, "h1", cabecalho("08", "fwd Dutra")).mudou, false);
});

test("edicao chega antes da foto: a foto que ainda levava o texto antigo usa o texto novo", () => {
    const db = banco.abrir(":memory:");
    texto(db, "h1", cabecalho("09", "adm"), "2026-12-17T20:37:00-03:00");
    editar(db, "h1", cabecalho("08", "fwd Dutra"));
    const nota = foto(db, "2026-12-17T20:37:08-03:00", cabecalho("09", "adm"));
    assert.equal(centro(db, nota), "MOTIVA RIO/SP");
});

test("mensagem que o programa nunca viu: nada acontece", () => {
    const db = banco.abrir(":memory:");
    assert.deepEqual(editar(db, "nao-existe", "qualquer coisa"), { encontrada: false });
});
