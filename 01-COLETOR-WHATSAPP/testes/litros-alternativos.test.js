"use strict";

// Litros e horario por caminhos alternativos (pedido do Yan, 24/12/2026): quando a
// linha do combustivel nao e lida, o cupom traz os litros no encerrante da bomba e
// na base do ICMS monofasico (Monoret); o horario sai da linha de emissao.
const test = require("node:test");
const assert = require("node:assert/strict");
const a = require("../src/azure-ocr");

test("encerrante da bomba: final - inicial, nos formatos dos postos", () => {
    assert.equal(a.litrosDoEncerrante("BI:12 BO:3 TQ:2 EI:211666,382 EF:211697,540", 185.39), 31.158);
    assert.equal(a.litrosDoEncerrante("nBico: 11 nBomba: 2 vEncIni: 258771.934 vEncFin:\n258796.519", 169.39), 24.585);
    assert.equal(a.litrosDoEncerrante("B9#EI4039022,65#EF4039088,58##", 454.26), 65.93);
    assert.equal(a.litrosDoEncerrante("sem encerrante"), null);
    assert.equal(a.litrosDoEncerrante("EI:100,000 EF:131,158", 5000), null, "preco por litro absurdo: nao e litragem");
});

test("base do Monoret: litros cortados em 2 casas", () => {
    assert.equal(a.litrosDoMonoret("CONVENIO ICMS 15/2023. BASE ICMS MONORET 31,150, VALOR ICMS M\nONORET R$ 46,91", 185.39), 31.15);
    assert.equal(a.litrosDoMonoret("Convenio ICMS 199/2022: Base Calculo: 32,29 (Litros)", 211.5), 32.29);
    assert.equal(a.litrosDoMonoret("BASE ICMS MONORET 66,050", 433.98), 66.05);
    assert.equal(a.litrosDoMonoret("Base de calculo ICMS 185,39"), null);
});

test("horario da emissao no texto", () => {
    assert.equal(a.horaDoTexto("NFC-e nº: 000643114 Série: 002 Emissão: 08/12/2026 12:30\nProt. 08/12/2026 12:30:27"), "12:30:00");
    assert.equal(a.horaDoTexto("Data.........: 08/12/2026 19h49"), "19:49:00");
    assert.equal(a.horaDoTexto("cielo 10/12/26 • 19:55 VIA CLIENTE"), "19:55:00");
    assert.equal(a.horaDoTexto("ROD BR 262 KM 169/KM 169"), null);
});

test("normalizacao usa o encerrante quando a linha do combustivel nao veio, e guarda para conferir", () => {
    const bruto = { analyzeResult: { content: "POSTO X\nVALOR TOTAL R$ 185,39\nEmissão 09/12/2026 17:18:05\nEI:211666,382 EF:211697,540\nPLACA: JKM0I96 KM: 212294",
        documents: [{ confidence: 0.9, fields: { Total: { type: "currency", valueCurrency: { amount: 185.39 }, confidence: 0.9 } } }] } };
    const ocr = a.normalizarResultadoAzure(bruto);
    assert.equal(ocr.litragem, 31.158);
    assert.equal(ocr.litragem_origem, "encerrante_da_bomba");
    assert.equal(ocr.litragem_encerrante, 31.158);
    assert.equal(ocr.hora, "17:18:05");
    assert.equal(ocr.odometro, 212294);
});
