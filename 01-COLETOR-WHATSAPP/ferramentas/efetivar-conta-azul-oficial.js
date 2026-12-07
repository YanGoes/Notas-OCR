"use strict";

// Conecta a conta OFICIAL do Conta Azul sem desperdicar o codigo do chefe.
//
//   node ferramentas/efetivar-conta-azul-oficial.js link
//       -> gera o link para quem tem o login da empresa autorizar.
//   node ferramentas/efetivar-conta-azul-oficial.js "<endereco inteiro ou so o code>"
//       -> troca o codigo NA HORA, confere de quem e a conta e so entao grava.
//
// Se a conta estiver errada (login de teste do Portal do Desenvolvedor, outra
// empresa, plano sem API), o acesso anterior volta para o lugar e nada de bom e
// sobrescrito. O motivo aparece em portugues.

const fs = require("fs");
const path = require("path");
const contaAzul = require("../src/conta-azul");
const { usuarioDoToken, explicarErro } = require("../src/conta-azul-diagnostico");

const RAIZ = path.resolve(__dirname, "..");
const ESTADO = path.join(RAIZ, "dados", "conta-azul-oficial-link.json");
const TOKENS = contaAzul.comPerfil("oficial", () => contaAzul.caminhoTokens());
const ANTERIOR = `${TOKENS}.anterior`;
const RECUSADO = TOKENS.replace(/\.json$/, ".recusado.json");

function empresaLiberada() {
    try { return String(require(path.join(RAIZ, "config.json")).central?.envio_conta_azul?.oficial?.empresa_id || "").trim(); } catch (_) { return ""; }
}

function gerarLink() {
    const { clientId, redirectUri } = contaAzul.comPerfil("oficial", () => contaAzul.credenciais());
    if (!redirectUri) throw new Error("CONTA_AZUL_OFICIAL_REDIRECT_URI ausente no .env.");
    const state = `vmac-${Date.now()}`;
    const parametros = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, state,
        scope: "openid profile aws.cognito.signin.user.admin" });
    fs.mkdirSync(path.dirname(ESTADO), { recursive: true });
    fs.writeFileSync(ESTADO, JSON.stringify({ state, gerado_em: new Date().toISOString() }, null, 2));
    console.log("\nLink para autorizar a conta OFICIAL (mande para quem tem o login da empresa):\n");
    console.log(`https://login.contaazul.com/#/oauth/authorize?${parametros.toString()}\n`);
    console.log("Peca para abrir numa JANELA ANONIMA, entrar com o login da EMPRESA, autorizar e");
    console.log("mandar de volta, EM ATE 3 MINUTOS, o endereco inteiro da pagina que abrir (contaazul.com/?code=...).");
}

/** Aceita o endereco inteiro ("https://contaazul.com/?code=X&state=Y") ou so o codigo. */
function lerEntrada(texto) {
    const bruto = String(texto || "").trim().replace(/^["']|["']$/g, "");
    if (!bruto) throw new Error("Cole o endereco que o Conta Azul abriu (ou so o codigo).");
    if (/[?&#](code|error)=/.test(bruto)) {
        const p = new URLSearchParams(bruto.slice(bruto.indexOf("?") + 1).split("#")[0]);
        if (p.get("error")) throw new Error(`O Conta Azul recusou a autorizacao: ${p.get("error_description") || p.get("error")}.`);
        const code = p.get("code");
        if (!code) throw new Error("Nao achei o codigo (code=...) no endereco colado.");
        return { code, state: p.get("state") };
    }
    if (/\s|\//.test(bruto)) throw new Error("Isto nao parece um codigo nem o endereco do Conta Azul.");
    return { code: bruto, state: null };
}

function restaurar(motivo) {
    if (fs.existsSync(TOKENS)) fs.renameSync(TOKENS, RECUSADO);
    if (fs.existsSync(ANTERIOR)) fs.renameSync(ANTERIOR, TOKENS);
    throw new Error(motivo);
}

async function efetivar(texto) {
    const { code, state } = lerEntrada(texto);
    let esperado = null;
    try { esperado = JSON.parse(fs.readFileSync(ESTADO, "utf8")).state; } catch (_) { /* link gerado fora daqui */ }
    if (state && esperado && state !== esperado) console.log("Aviso: este codigo veio de um link antigo. Tentando mesmo assim.");

    if (fs.existsSync(TOKENS)) fs.copyFileSync(TOKENS, ANTERIOR);
    // A troca e imediata: o codigo vale uma vez so e por pouco tempo.
    try {
        await contaAzul.comPerfil("oficial", () => contaAzul.trocarCodigo(code));
    } catch (erro) {
        if (fs.existsSync(ANTERIOR)) fs.renameSync(ANTERIOR, TOKENS);
        if (/invalid_grant|TTL|consumido|expirou/i.test(erro.message)) {
            throw new Error("O codigo ja foi usado ou venceu: ele vale UMA vez so e por 3 MINUTOS. Gere um link novo e cole o endereco aqui assim que ele chegar.");
        }
        throw new Error(`O Conta Azul nao aceitou o codigo: ${erro.message}`);
    }

    const usuario = usuarioDoToken(TOKENS);
    if (/@devportal\.com$/i.test(String(usuario || ""))) {
        restaurar("O login foi feito com a conta de TESTE do Portal do Desenvolvedor, nao com a da empresa. Nada foi trocado. Peca para autorizar numa janela anonima, com o login da EMPRESA.");
    }
    let empresa;
    try {
        empresa = await contaAzul.comPerfil("oficial", () => contaAzul.empresaConectada());
    } catch (erro) {
        restaurar(`A autorizacao foi aceita, mas a API recusou a conta.\n${explicarErro(erro, usuario)}`);
    }
    const id = String(empresa?.id_empresa || empresa?.id || "");
    const nome = empresa?.razao_social || empresa?.nome || "";
    const liberada = empresaLiberada();
    if (liberada && id !== liberada) {
        restaurar(`A conta autorizada e de outra empresa (${id} ${nome}), nao da empresa oficial ${liberada}. Nada foi trocado.`);
    }
    if (fs.existsSync(ANTERIOR)) fs.unlinkSync(ANTERIOR);
    try { fs.unlinkSync(ESTADO); } catch (_) { /* ja apagado */ }
    console.log(`\nCONTA OFICIAL CONECTADA: ${nome || "empresa"} (id ${id}).`);
    console.log("O programa aberto renova este acesso sozinho a cada 6 horas; nao precisa pedir o codigo de novo.");
}

const argumento = process.argv.slice(2).join(" ").trim();
(argumento === "link" ? Promise.resolve().then(gerarLink) : efetivar(argumento))
    .catch((erro) => { console.error(`\nNAO CONECTOU: ${erro.message}`); process.exitCode = 1; });
