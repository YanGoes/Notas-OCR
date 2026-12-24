"use strict";

// 429 (limite de 10 req/s) no Conta Azul: a requisicao espera e repete sozinha.
// Antes um 429 no comeco do envio derrubava o lote inteiro (24/12/2026).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

test("requisicao repete depois de 429 e devolve a resposta boa", async () => {
    const tokens = path.join(os.tmpdir(), `vmac-tokens-429-${process.pid}.json`);
    fs.writeFileSync(tokens, JSON.stringify({ access_token: "x", refresh_token: "y", expires_at: Date.now() + 3600000 }));
    process.env.CONTA_AZUL_TOKENS_PATH = tokens;
    const original = global.fetch;
    let chamadas = 0;
    global.fetch = async () => {
        chamadas += 1;
        if (chamadas === 1) return new Response(JSON.stringify({ error: "too_many_requests" }), { status: 429, headers: { "retry-after": "0.01" } });
        return new Response(JSON.stringify({ id: "3434571" }), { status: 200 });
    };
    try {
        const ca = require("../src/conta-azul");
        const r = await ca.comPerfil("teste", () => ca.requisicao("/v1/pessoas/conta-conectada"));
        assert.deepEqual(r, { id: "3434571" });
        assert.equal(chamadas, 2);
    } finally {
        global.fetch = original;
        delete process.env.CONTA_AZUL_TOKENS_PATH;
        fs.rmSync(tokens, { force: true });
    }
});
