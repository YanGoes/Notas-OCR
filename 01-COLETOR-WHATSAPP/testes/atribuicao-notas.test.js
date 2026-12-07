"use strict";

// "Notas a seguir sao do Everson" (pedido do Yan, 23/11/2026): gestor ou
// administrativo manda as proximas notas para a aba de outra pessoa. Banco em memoria.
const test = require("node:test");
const assert = require("node:assert/strict");

const banco = require("../src/central/banco");
const { atribuicaoNaFrase, interpretar, INTENCOES } = require("../src/central/interpretador");
const contexto = require("../src/central/contexto");
const orquestrador = require("../src/central/orquestrador");
const revisao = require("../src/central/revisao");

const GRUPO_YAN = "eu-e-eu@g.us";
const GRUPO_EVERSON = "everson@g.us";
const YAN = "5561900000010@s.whatsapp.net";
const EVERSON = "5561900000011@s.whatsapp.net";
const ALMIR = "5561900000012@s.whatsapp.net";

const cad = {
    pessoas: [
        { id: "yan", nome: "Yan", telefone: "5561900000010", papel: "ADMINISTRATIVO", autoridade_financeira: false },
        { id: "everson", nome: "Everson", telefone: "5561900000011", papel: "OPERADOR" },
        { id: "almir", nome: "Almir", telefone: "5561900000012", papel: "OPERADOR" },
        { id: "rodrigo", nome: "Rodrigo", telefone: "5561900000013", papel: "GESTOR" },
    ],
    projetos: [{ nome_oficial: "GOINFRA FWD", id_conta_azul: "11111111-1111-4111-8111-111111111111", ativo: true, apelidos: [] }, { nome_oficial: "GOINFRA VDROD", id_conta_azul: "22222222-2222-4222-8222-222222222222", ativo: true, apelidos: [] }],
    centros: [], veiculos: [], cartoes: [], categorias: [],
    fornecedores: { fornecedor_generico_mercado: "MERCADO", recorrentes: [] },
};
const pessoa = (id) => cad.pessoas.find((p) => p.id === id);

const BRUTO = { analyzeResult: { content: "RESTAURANTE X\nTOTAL R$ 50,00\n", documents: [{ docType: "receipt", confidence: 0.99, spans: [{ offset: 0, length: 30 }],
    fields: { MerchantName: { valueString: "RESTAURANTE X", confidence: 0.99 }, Total: { type: "currency", valueCurrency: { amount: 50 }, confidence: 0.99 },
        TransactionDate: { type: "date", valueDate: "2026-11-20", confidence: 0.99 } } }] } };

function texto(db, grupo, remetente, mensagem, em) {
    return orquestrador.processarMensagemTexto(db, cad, { grupoId: grupo, mensagemId: `t-${Math.random()}`, remetenteId: remetente, remetenteNome: "", enviadaEm: em, texto: mensagem });
}
function foto(db, grupo, remetente, em) {
    const arquivo = `f-${Math.random()}.jpg`;
    const r = orquestrador.processarFoto(db, cad, { arquivo, sha256: `h-${Math.random()}`, brutoAzure: BRUTO, hoje: new Date("2026-11-23T12:00:00Z"),
        meta: { id_mensagem: `m-${arquivo}`, id_grupo: grupo, remetente, legenda: "", recebido_em_ms: Date.parse(em) } });
    return orquestrador.lerDespesa(db, r.despesas[0]);
}
const operadorDa = (db, id) => revisao.listar(db, { aba: "revisar", cad }).itens.find((item) => item.id === id)?.operador;

test("frases de atribuicao e de encerramento", () => {
    assert.equal(atribuicaoNaFrase(cad, "Notas a seguir lançar na conta do Everson")?.pessoa_id, "everson");
    assert.equal(atribuicaoNaFrase(cad, "notas referentes ao everson")?.pessoa_id, "everson");
    assert.equal(atribuicaoNaFrase(cad, "as próximas são do Almir")?.pessoa_id, "almir");
    assert.deepEqual(atribuicaoNaFrase(cad, "fim"), { encerrar: true });
    assert.deepEqual(atribuicaoNaFrase(cad, "notas a seguir são minhas"), { encerrar: true });
    for (const conversa of ["Bom dia Everson", "Everson foi pro posto", "almoço do everson 3 pessoas", "notas do everson e do almir a seguir"]) {
        assert.equal(atribuicaoNaFrase(cad, conversa), null, conversa);
    }
});

test("'pronto' de operador continua sendo conversa, nao encerra nada", () => {
    assert.notEqual(interpretar(cad, { pessoa: pessoa("almir"), texto: "pronto" }).intencao, INTENCOES.ATRIBUICAO_OPERADOR);
    assert.equal(interpretar(cad, { pessoa: pessoa("yan"), texto: "pronto" }).intencao, INTENCOES.ATRIBUICAO_OPERADOR);
});

test("Yan manda 'notas a seguir do Everson' no grupo dele: as fotos seguintes caem na aba do Everson, com o contexto dele, ate o 'fim'", () => {
    const db = banco.abrir(":memory:");
    // Everson ja falou no grupo dele qual o projeto atual.
    texto(db, GRUPO_EVERSON, EVERSON, "Centro de custo GOINFRA FWD", "2026-11-20T08:00:00-03:00");
    const antes = foto(db, GRUPO_YAN, YAN, "2026-11-23T09:00:00-03:00");
    const r = texto(db, GRUPO_YAN, YAN, "Notas a seguir lançar na conta do Everson", "2026-11-23T10:00:00-03:00");
    assert.equal(r.interpretacao.intencao, INTENCOES.ATRIBUICAO_OPERADOR);
    assert.equal(r.interpretacao.autorizada, true);
    const d1 = foto(db, GRUPO_YAN, YAN, "2026-11-23T10:01:00-03:00");
    const d2 = foto(db, GRUPO_YAN, YAN, "2026-11-23T10:02:00-03:00");
    texto(db, GRUPO_YAN, YAN, "fim", "2026-11-23T10:05:00-03:00");
    const depois = foto(db, GRUPO_YAN, YAN, "2026-11-23T10:06:00-03:00");

    assert.equal(operadorDa(db, antes.id), "yan");
    assert.equal(operadorDa(db, d1.id), "everson");
    assert.equal(operadorDa(db, d2.id), "everson");
    assert.equal(operadorDa(db, depois.id), "yan");
    assert.ok(d1.avisos.some((a) => /Nota do Everson: enviada por Yan/.test(a)), JSON.stringify(d1.avisos));
    // Projeto do Everson (do grupo dele), nao do grupo do Yan.
    assert.match(JSON.stringify(d1.campos), /GOINFRA FWD/);

    // Regerar a previa (ex.: cadastro mudou) mantem o Everson.
    orquestrador.regenerarPrevia(db, cad, d1.id, { hoje: new Date("2026-11-23T12:00:00Z") });
    assert.equal(operadorDa(db, d1.id), "everson");
    // Vincular o remetente do Yan de novo nao tira a nota do Everson.
    contexto.vincularRemetente(db, YAN, "yan");
    assert.equal(operadorDa(db, d1.id), "everson");
});

test("operador nao pode mandar nota para a conta de outro; vale so para quem escreveu e por ate 12 h", () => {
    const db = banco.abrir(":memory:");
    const r = texto(db, GRUPO_EVERSON, ALMIR, "notas a seguir são do Everson", "2026-11-23T10:00:00-03:00");
    assert.equal(r.interpretacao.autorizada, false);
    assert.equal(operadorDa(db, foto(db, GRUPO_EVERSON, ALMIR, "2026-11-23T10:01:00-03:00").id), "almir");

    texto(db, GRUPO_YAN, YAN, "notas a seguir são do Everson", "2026-11-23T10:00:00-03:00");
    // Outra pessoa no mesmo grupo: nao e afetada.
    assert.equal(operadorDa(db, foto(db, GRUPO_YAN, ALMIR, "2026-11-23T10:01:00-03:00").id), "almir");
    // 13 h depois: ja venceu.
    assert.equal(operadorDa(db, foto(db, GRUPO_YAN, YAN, "2026-11-23T23:30:00-03:00").id), "yan");
});

test("datas na mensagem de atribuicao: periodo, lista de dias e 'em diante'", () => {
    const { diasDaAtribuicao, atribuicaoNaFrase: frase } = require("../src/central/interpretador");
    const ref = "2026-11-23T12:00:00Z";
    assert.deepEqual(diasDaAtribuicao("As notas dos dias 18/11 a 22/11 devem ser lançadas na aba do Everson", ref), { de: "2026-11-18", ate: "2026-11-22" });
    assert.deepEqual(diasDaAtribuicao("notas dos dias 18, 19 e 20 devem ir para o Everson", ref), { dias: ["2026-11-18", "2026-11-19", "2026-11-20"] });
    assert.deepEqual(diasDaAtribuicao("notas a seguir do everson dos dias 18, 19 e 20 de outubro", ref), { dias: ["2026-10-18", "2026-10-19", "2026-10-20"] });
    assert.deepEqual(diasDaAtribuicao("as notas do dia 20/11 são do Everson", ref), { dias: ["2026-11-20"] });
    assert.deepEqual(diasDaAtribuicao("Notas do dia 20/11 em diante pertencem ao Everson", ref), { de: "2026-11-20" });
    assert.equal(diasDaAtribuicao("Notas a seguir lançar na conta do Everson", ref), null);
    assert.equal(frase(cad, "notas dos dias 18, 19 e 20 devem ir para o Everson")?.pessoa_id, "everson");
    assert.equal(frase(cad, "o Everson vai ir para casa"), null);
});

test("nota fora dos dias informados vai para o Everson, mas vem marcada para conferir", () => {
    const db = banco.abrir(":memory:");
    texto(db, GRUPO_YAN, YAN, "As notas dos dias 18/11 a 22/11 devem ser lançadas na aba do Everson", "2026-11-23T10:00:00-03:00");
    const dentro = foto(db, GRUPO_YAN, YAN, "2026-11-23T10:01:00-03:00"); // BRUTO e de 20/11
    assert.equal(operadorDa(db, dentro.id), "everson");
    assert.ok(!dentro.pendencias.some((p) => /fora dos dias/.test(p)), JSON.stringify(dentro.pendencias));

    const db2 = banco.abrir(":memory:");
    texto(db2, GRUPO_YAN, YAN, "notas do dia 22/11 são do Everson", "2026-11-23T10:00:00-03:00");
    const fora = foto(db2, GRUPO_YAN, YAN, "2026-11-23T10:01:00-03:00");
    assert.equal(operadorDa(db2, fora.id), "everson");
    assert.ok(fora.pendencias.some((p) => /Nota de 20\/11, fora dos dias .*\(22\/11\)/.test(p)), JSON.stringify(fora.pendencias));
    assert.equal(fora.estado, "AGUARDANDO_REVISAO");
});

test("nota atribuida vai para a pasta do Everson no Drive (e 'lançadas no nome do' / 'laçadas' tambem valem)", () => {
    const { fotosParaArquivar } = require("../src/central/arquivo-drive");
    for (const frase of ["notas a seguir devem ser laçadas na conta do everson", "as notas abaixo devem ser lançadas no nome do everson", "notas a seguir lançadas no everson"]) {
        assert.equal(atribuicaoNaFrase(cad, frase)?.pessoa_id, "everson", frase);
    }
    const db = banco.abrir(":memory:");
    texto(db, GRUPO_YAN, YAN, "as notas abaixo devem ser lançadas no nome do everson", "2026-11-23T10:00:00-03:00");
    const nota = foto(db, GRUPO_YAN, YAN, "2026-11-23T10:01:00-03:00");
    db.prepare("UPDATE despesas SET estado = 'APROVADO' WHERE id = ?").run(nota.id);
    const arquivo = fotosParaArquivar(db, cad).find((f) => f.despesas.some((d) => d.id === nota.id));
    assert.equal(arquivo.operador, "Everson");
});

test("Central: nota em 'Nao identificado' atribuida a uma pessoa (so a foto, ou o numero inteiro)", () => {
    const db = banco.abrir(":memory:");
    const DESCONHECIDO = "99999999999@lid";
    const n1 = foto(db, GRUPO_EVERSON, DESCONHECIDO, "2026-11-23T10:00:00-03:00");
    const n2 = foto(db, GRUPO_EVERSON, DESCONHECIDO, "2026-11-23T10:05:00-03:00");
    assert.equal(operadorDa(db, n1.id), "nao_identificado");
    assert.equal(revisao.detalhar(db, n1.id).operador, null);

    // So esta nota.
    const r1 = revisao.atribuirNota(db, cad, n1.id, "everson", "Yan", { hoje: new Date("2026-11-23T12:00:00Z") });
    assert.equal(r1.numero_vinculado, false);
    assert.equal(operadorDa(db, n1.id), "everson");
    assert.equal(operadorDa(db, n2.id), "nao_identificado");
    assert.ok(orquestrador.lerDespesa(db, n1.id).avisos.some((a) => /atribuída a Everson por Yan na Central/.test(a)));

    // O numero inteiro: a outra nota e as proximas fotos vao para o Everson.
    const r2 = revisao.atribuirNota(db, cad, n2.id, "everson", "Yan", { todasDoNumero: true, hoje: new Date("2026-11-23T12:00:00Z") });
    assert.equal(r2.numero_vinculado, true);
    assert.equal(operadorDa(db, n2.id), "everson");
    assert.equal(operadorDa(db, foto(db, GRUPO_EVERSON, DESCONHECIDO, "2026-11-23T11:00:00-03:00").id), "everson");

    // Trocar de novo (mandou pela pessoa errada): vai para o Almir.
    revisao.atribuirNota(db, cad, n1.id, "almir", "Yan");
    assert.equal(operadorDa(db, n1.id), "almir");
    assert.throws(() => revisao.atribuirNota(db, cad, n1.id, "ninguem", "Yan"), /Escolha uma pessoa/);
});

test("atribuir tira a pasta do Drive escolhida a mao (a foto vai para a pasta da pessoa)", () => {
    const { fotosParaArquivar } = require("../src/central/arquivo-drive");
    const db = banco.abrir(":memory:");
    const nota = foto(db, GRUPO_EVERSON, "88888888888@lid", "2026-11-23T10:00:00-03:00");
    db.prepare("UPDATE despesas SET estado = 'APROVADO', pasta_drive_operador = 'Kelvyn' WHERE id = ?").run(nota.id);
    revisao.atribuirNota(db, cad, nota.id, "everson", "Yan");
    assert.equal(fotosParaArquivar(db, cad).find((f) => f.despesas.some((d) => d.id === nota.id)).operador, "Everson");
});

test("mensagem real do Yan (23/11) com 15 datas, uma por linha, e reconhecida", () => {
    const { diasDaAtribuicao } = require("../src/central/interpretador");
    const msg = "Notas nas datas a seguir sao todas do Everson, lança-la na aba dele\n\n25/10\n26/10\n28/10\n04/11\n05/11\n06/11\n07/11\n08/11\n09/11\n10/11\n11/11\n12/11\n13/11\n16/11\n17/11";
    assert.equal(atribuicaoNaFrase(cad, msg)?.pessoa_id, "everson");
    const dias = diasDaAtribuicao(msg, "2026-11-23T16:16:11Z");
    assert.equal(dias.dias.length, 15);
    assert.equal(dias.dias[0], "2026-10-25");
    assert.equal(interpretar(cad, { pessoa: pessoa("yan"), texto: msg, referencia: "2026-11-23T16:16:11Z" }).intencao, INTENCOES.ATRIBUICAO_OPERADOR);
});

test("cabecalho do Everson encaminhado depois da atribuicao vale; o que o Yan disse antes nao", () => {
    const db = banco.abrir(":memory:");
    texto(db, GRUPO_EVERSON, EVERSON, "Centro de custo GOINFRA FWD", "2026-11-20T08:00:00-03:00");
    texto(db, GRUPO_YAN, YAN, "Despesas do dia 19/11/26\nCentro de custo: GOINFRA VDROD", "2026-11-23T09:00:00-03:00"); // do Yan, antes
    texto(db, GRUPO_YAN, YAN, "notas a seguir são do Everson", "2026-11-23T10:00:00-03:00");
    const semCabecalho = foto(db, GRUPO_YAN, YAN, "2026-11-23T10:01:00-03:00");
    assert.match(JSON.stringify(semCabecalho.campos), /GOINFRA FWD/);
    texto(db, GRUPO_YAN, YAN, "Despesas do dia 20/11/26\nCentro de custo: GOINFRA VDROD", "2026-11-23T10:02:00-03:00"); // encaminhado, depois
    const comCabecalho = foto(db, GRUPO_YAN, YAN, "2026-11-23T10:03:00-03:00");
    assert.match(JSON.stringify(comCabecalho.campos), /GOINFRA VDROD/);
});

test("cartao do cabecalho do Everson: 'Cartao bb : crédito' e CREDITO BB, 'dento' e DEBITO BB; ambiguo continua sem cartao", () => {
    const { pagamentoDaLinha } = require("../src/central/interpretador");
    const comCartoes = { ...cad, cartoes: [
        { codigo: "BB", rotulo: "CRÉDITO BB", forma_pagamento: "CARTAO_CREDITO", apelidos: ["credito bb", "cartao bb credito"] },
        { codigo: "BB_DEBITO", rotulo: "DÉBITO BB", forma_pagamento: "CARTAO_DEBITO", apelidos: ["debito bb", "cartao bb debito", "cartao bb", "bb"] },
        { codigo: "INTER", rotulo: "CRÉDITO INTER", forma_pagamento: "CARTAO_CREDITO", apelidos: ["credito inter", "inter"] },
        { codigo: "C6", rotulo: "CRÉDITO C6", forma_pagamento: "CARTAO_CREDITO", apelidos: ["credito c6", "c6"] },
    ] };
    assert.equal(pagamentoDaLinha(comCartoes, "Cartao bb : crédito")?.cartao, "BB");
    assert.equal(pagamentoDaLinha(comCartoes, "Cartao bb : débito")?.cartao, "BB_DEBITO");
    assert.equal(pagamentoDaLinha(comCartoes, "credito inter e c6")?.cartao ?? null, null);
});

test("outras formas comuns: 'notas do Everson' + datas, 'Seguem as notas do Everson'; conversa sobre notas nao", () => {
    assert.equal(atribuicaoNaFrase(cad, "notas do Everson\n\n25/10\n26/10\n28/10")?.pessoa_id, "everson");
    assert.equal(atribuicaoNaFrase(cad, "Seguem as notas do Almir")?.pessoa_id, "almir");
    assert.equal(atribuicaoNaFrase(cad, "as notas do Everson de 25/10 estão com o valor errado, confere depois"), null);
    assert.equal(atribuicaoNaFrase(cad, "notas do Everson"), null);
});

test("'Segue a nota do almoço, Everson pagou' nao e atribuicao", () => {
    assert.equal(atribuicaoNaFrase(cad, "Segue a nota do almoço, Everson pagou"), null);
    assert.equal(atribuicaoNaFrase(cad, "seguem comprovantes do Almir")?.pessoa_id, "almir");
});
