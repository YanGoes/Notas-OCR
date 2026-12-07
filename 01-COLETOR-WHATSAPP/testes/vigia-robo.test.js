"use strict";

// Vigia do robo do Conta Azul (23/11/2026): mantem o login vivo sem mostrar a
// janela; se cair, avisa UMA vez na Central e nao fica repetindo.
const test = require("node:test");
const assert = require("node:assert/strict");
const { rodada } = require("../src/central/vigia-robo");

function roboFalso(respostas) {
    let i = 0;
    return { manterViva: async () => respostas[Math.min(i++, respostas.length - 1)] };
}

test("login caiu: avisa uma vez so, e volta a avisar depois que o login voltou e caiu de novo", async () => {
    const sem = { ok: false, erro: "A sessão do robô no Conta Azul expirou (conta oficial)" };
    const ok = { ok: true, token_h: 23.9, sessao_h: 84 };
    const robo = roboFalso([ok, sem, sem, sem, ok, sem]);
    const avisos = [];
    const estado = {};
    for (let k = 0; k < 6; k += 1) await rodada({ contas: ["oficial"], robos: () => robo, avisar: (a) => avisos.push(a), estado, log: () => {} });
    assert.equal(avisos.length, 2);
    assert.match(avisos[0].titulo, /precisa de login/);
});

test("robo em uso (envio rodando): o vigia nao mexe nem avisa", async () => {
    const avisos = [];
    const r = await rodada({ contas: ["oficial"], robos: () => roboFalso([{ ok: true, pulou: "robô em uso" }]), avisar: (a) => avisos.push(a), estado: {}, log: () => {} });
    assert.equal(r.oficial.pulou, "robô em uso");
    assert.equal(avisos.length, 0);
});

test("erro que nao e de login (sem internet) nao vira aviso de login", async () => {
    const avisos = [];
    await rodada({ contas: ["oficial"], robos: () => roboFalso([{ ok: false, erro: "não conseguiu falar com o Conta Azul (sem internet)" }]), avisar: (a) => avisos.push(a), estado: {}, log: () => {} });
    assert.equal(avisos.length, 0);
});

test("login renovado sozinho antes de vencer: registra a renovacao e quando a sessao vence", async () => {
    const linhas = [];
    const venc = new Date(Date.UTC(2026, 10, 30, 18, 0)).toISOString();
    await rodada({ contas: ["oficial"], robos: () => roboFalso([{ ok: true, token_h: 24, sessao_h: 84, relogou: true, sessao_antes_h: 2.4, sessao_vence_em: venc, login_automatico: true }]),
        estado: {}, log: (t) => linhas.push(t) });
    assert.match(linhas[0], /RENOVADO sozinho.*2\.4 h/);
    assert.match(linhas[1], /vence 30\/11\/2026, 15:00; renova sozinho/);
});

test("credenciais do robo: sem e-mail/senha no .env o login automatico fica desligado", () => {
    const { credenciaisDoRobo } = require("../src/central/anexo-conta-azul");
    const antes = { e: process.env.CONTA_AZUL_ROBO_TESTE_EMAIL, s: process.env.CONTA_AZUL_ROBO_TESTE_SENHA };
    process.env.CONTA_AZUL_ROBO_TESTE_EMAIL = "";
    process.env.CONTA_AZUL_ROBO_TESTE_SENHA = "";
    assert.equal(credenciaisDoRobo("teste"), null);
    process.env.CONTA_AZUL_ROBO_TESTE_EMAIL = "robo@exemplo.com";
    process.env.CONTA_AZUL_ROBO_TESTE_SENHA = "x";
    const c = credenciaisDoRobo("teste");
    assert.equal(c.email, "robo@exemplo.com");
    assert.match(c.assinatura, /^[0-9a-f]{64}$/);
    for (const [k, v] of [["CONTA_AZUL_ROBO_TESTE_EMAIL", antes.e], ["CONTA_AZUL_ROBO_TESTE_SENHA", antes.s]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
