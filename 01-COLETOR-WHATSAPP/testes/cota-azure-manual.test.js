"use strict";

// Limite do Azure do mes acabou (pedido do Yan, 22/12/2026): a foto continua
// virando nota na Central, com a foto anexada e o cabecalho do dia, mas sem
// leitura, para ser preenchida a mao, aprovada e enviada ao Conta Azul.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const RAIZ = path.resolve(__dirname, "..");
let chamadasAzure = 0;
const azureOcrPath = require.resolve(path.join(RAIZ, "src", "azure-ocr"));
require.cache[azureOcrPath] = { id: azureOcrPath, filename: azureOcrPath, loaded: true,
    exports: { analisarDocumento: async () => { chamadasAzure += 1; throw new Error("nao devia chamar o Azure"); } } };

const pipeline = require(path.join(RAIZ, "src", "pipeline"));
const banco = require("../src/central/banco");
const orquestrador = require("../src/central/orquestrador");
const revisao = require("../src/central/revisao");

test("modo padrao quando a cota acaba e 'manual'; 'esperar' mantem a fila", () => {
    assert.equal(pipeline.modoSemCota({}), "manual");
    assert.equal(pipeline.modoSemCota(undefined), "manual");
    assert.equal(pipeline.modoSemCota({ quando_cota_azure_acabar: "esperar" }), "esperar");
    assert.equal(pipeline.modoSemCota({ quando_cota_azure_acabar: "MANUAL" }), "manual");
});

test("sem cota, a nota nasce sem leitura, em revisao, com o cabecalho do dia e achavel por 'sem leitura'", () => {
    const db = banco.abrir(":memory:");
    const cad = { pessoas: [{ id: "kelvyn", nome: "Kelvyn", telefone: "5561900000020", papel: "OPERADOR" }], projetos: [], centros: [], veiculos: [], cartoes: [], categorias: [],
        fornecedores: { fornecedor_generico_mercado: "MERCADO", recorrentes: [] } };
    const r = orquestrador.processarFoto(db, cad, { arquivo: "k.jpg", sha256: "h1", brutoAzure: null, erroLeitura: pipeline.MOTIVO_SEM_COTA,
        meta: { id_mensagem: "m1", id_grupo: "g@g.us", remetente: "5561900000020@s.whatsapp.net", legenda: "DESPESAS DO DIA 10/12/26", recebido_em_ms: Date.parse("2026-12-22T16:00:00Z") },
        hoje: new Date("2026-12-22T16:00:00Z") });
    assert.equal(r.despesas.length, 1);
    const d = orquestrador.lerDespesa(db, r.despesas[0]);
    assert.equal(d.estado, "AGUARDANDO_REVISAO");
    assert.match(d.pendencias[0], /^Limite do Azure do mês acabou/);
    assert.ok(!/Leitura automática falhou/.test(d.pendencias[0]));
    assert.deepEqual(revisao.buscar(db, "sem leitura").map((n) => n.id), [d.id]);
    assert.deepEqual(revisao.buscar(db, "Sem Leitura ").map((n) => n.id), [d.id]);
});

test("processar com semAzure nao chama o Azure e entrega a foto sem leitura para a Central", async () => {
    const fs = require("fs");
    const entrada = path.join(RAIZ, "dados", "entrada");
    const nome = `teste_sem_cota_${Date.now()}`;
    const imagem = path.join(entrada, `${nome}.png`);
    const indice = path.join(RAIZ, "dados", "auditoria", "indice-duplicidade.json");
    const backup = fs.existsSync(indice) ? fs.readFileSync(indice, "utf8") : null;
    fs.writeFileSync(imagem, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    fs.writeFileSync(path.join(entrada, `${nome}.json`), JSON.stringify({ id_mensagem: nome, remetente: "teste", legenda: "x", recebido_em_ms: Date.now() }));
    try {
        let recebido = null;
        await pipeline.processar(imagem, { modo: "simulacao", registrarNaCentral: (e) => { recebido = e; return { despesas: [1] }; } }, null, { semAzure: true });
        assert.equal(chamadasAzure, 0);
        assert.equal(recebido.brutoAzure, null);
        assert.equal(recebido.erroLeitura, pipeline.MOTIVO_SEM_COTA);
        assert.ok(!fs.existsSync(imagem), "a foto saiu da fila");
    } finally {
        for (const pasta of ["entrada", "simulacao", "revisao", "bloqueados", "erros", "auditoria", "ocr-bruto"]) {
            const dir = path.join(RAIZ, "dados", pasta);
            if (fs.existsSync(dir)) for (const a of fs.readdirSync(dir)) if (a.startsWith(nome)) fs.rmSync(path.join(dir, a), { force: true });
        }
        if (backup === null) fs.rmSync(indice, { force: true }); else fs.writeFileSync(indice, backup, "utf8");
    }
});
