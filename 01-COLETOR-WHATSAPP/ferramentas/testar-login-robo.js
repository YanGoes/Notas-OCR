"use strict";

// Testa o LOGIN AUTOMATICO do robo do Conta Azul sem mexer na janela do robo:
// abre um navegador com perfil novo (sem login), deixa o robo entrar sozinho com
// o e-mail e a senha do .env (CONTA_AZUL_ROBO_<CONTA>_EMAIL/_SENHA), confere a
// empresa logada e fecha tudo. Nao mostra nem grava a senha.
//
// Uso: node ferramentas/testar-login-robo.js [oficial|teste]

const fs = require("fs");
const os = require("os");
const path = require("path");
const { criarRobo, credenciaisDoRobo } = require("../src/central/anexo-conta-azul");
const navegador = require("../src/central/navegador-conta-azul");

async function fecharNavegador(perfil) {
    const porta = await navegador.portaAberta(perfil).catch(() => null);
    if (!porta) return;
    try {
        const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${porta}/json/version`)).json();
        const ws = new WebSocket(webSocketDebuggerUrl);
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
        await new Promise((r) => setTimeout(r, 1500));
    } catch (_) { /* ja fechou */ }
}

(async () => {
    const conta = process.argv[2] === "teste" ? "teste" : "oficial";
    if (!credenciaisDoRobo(conta)) {
        console.log(`Falta preencher CONTA_AZUL_ROBO_${conta.toUpperCase()}_EMAIL e CONTA_AZUL_ROBO_${conta.toUpperCase()}_SENHA no .env.`);
        process.exit(2);
    }
    const perfil = fs.mkdtempSync(path.join(os.tmpdir(), "robo-login-teste-"));
    const robo = criarRobo({ conta, perfil, esconderJanela: true });
    const inicio = Date.now();
    try {
        const r = await robo.verificar({ mostrar: false });
        console.log(`OK: entrou sozinho em ${Math.round((Date.now() - inicio) / 1000)} s — empresa ${r.empresa_id}${r.usuario ? ` (${r.usuario})` : ""}.`);
    } catch (erro) {
        console.log(`FALHOU: ${erro.message}`);
        process.exitCode = 1;
    } finally {
        robo.fechar();
        await fecharNavegador(perfil);
        try { fs.rmSync(perfil, { recursive: true, force: true }); } catch (_) { /* o Windows solta a pasta depois */ }
    }
})();
