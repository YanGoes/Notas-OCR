"use strict";

// =============================================================================
// VIGIA DO ROBO DO CONTA AZUL
// =============================================================================
//
// O robo que anexa as fotos usa uma janela do Chrome logada no Conta Azul. O
// login do site vence (token de 24 h) e, parado, ninguem renovava: no envio
// seguinte a janela pulava na tela pedindo login (19 e 23/11/2026).
//
// Este vigia roda a cada 10 min, com o programa aberto:
//   - deixa a janela da conta oficial ABERTA e ESCONDIDA (abre se fechou);
//   - confere o login e recarrega o site de tempos em tempos (o site renova o
//     login sozinho enquanto a sessao de fundo vale);
//   - se a sessao cair, tenta renovar sem mostrar nada;
//   - so se nao der, avisa na Central (uma vez) — nunca abre a janela na tela.
// Nao mexe enquanto um envio usa o robo. Registro em dados/logs/robo-conta-azul.log.
//
// config.json: central.robo_conta_azul.vigia = false desliga;
//              central.robo_conta_azul.vigia_contas = ["oficial"] (padrao).
// =============================================================================

const fs = require("fs");
const path = require("path");

const RAIZ = path.resolve(__dirname, "..", "..");
const LOG = path.join(RAIZ, "dados", "logs", "robo-conta-azul.log");

function registrarLog(texto) {
    try {
        fs.mkdirSync(path.dirname(LOG), { recursive: true });
        fs.appendFileSync(LOG, `${new Date().toISOString()} ${texto}\n`, "utf8");
    } catch (_) { /* log nao derruba o vigia */ }
}

/**
 * Uma rodada: para cada conta, manterViva(). Devolve o resultado por conta.
 * `robos(conta)` da o robo compartilhado com o envio (mesma janela, mesma fila).
 */
async function rodada({ contas, robos, avisar = null, estado = {}, log = registrarLog }) {
    const resultados = {};
    for (const conta of contas) {
        let r;
        try { r = await robos(conta).manterViva(); } catch (erro) { r = { ok: false, erro: erro.message }; }
        resultados[conta] = r;
        if (r.pulou) continue;
        if (r.ok) {
            const vence = r.sessao_vence_em ? new Date(r.sessao_vence_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : "?";
            if (r.relogou) log(`[${conta}] login RENOVADO sozinho antes de vencer (faltavam ${r.sessao_antes_h ?? "?"} h)`);
            log(`[${conta}] ok — login vale mais ${r.token_h ?? "?"} h (sessao de fundo ${r.sessao_h ?? "?"} h, vence ${vence}; ${r.login_automatico ? "renova sozinho ~3 h antes" : "SEM login automático: falta e-mail/senha no .env"})`);
            if (estado[conta] === "sem_login") log(`[${conta}] login voltou`);
            estado[conta] = "ok";
        } else {
            log(`[${conta}] FALHOU — ${r.erro}`);
            // Avisa uma vez por queda (nao enche a Central de avisos a cada 10 min).
            if (estado[conta] !== "sem_login" && /login|sess[aã]o|expirou/i.test(String(r.erro)) && avisar) {
                try {
                    avisar({
                        titulo: `Robô do Conta Azul (${conta}) precisa de login`,
                        texto: `A sessão do Conta Azul na janela do robô venceu e o login automático não resolveu (${String(r.erro).slice(0, 220)}). Antes do próximo envio, abra a janela pelo ícone verde perto do relógio (Robô do Conta Azul) e entre com o usuário.`,
                        nivel: "atencao",
                    });
                } catch (_) { /* aviso e extra */ }
            }
            if (/login|sess[aã]o|expirou/i.test(String(r.erro))) estado[conta] = "sem_login";
        }
    }
    return resultados;
}

function agendar({ config = {}, robos, avisar = null, intervaloMs = 10 * 60 * 1000, primeiraMs = 90 * 1000 } = {}) {
    const opcoes = config.central?.robo_conta_azul || {};
    if (opcoes.vigia === false || process.env.NODE_TEST_CONTEXT) return null;
    const contas = Array.isArray(opcoes.vigia_contas) && opcoes.vigia_contas.length ? opcoes.vigia_contas : ["oficial"];
    const estado = {};
    let rodando = false;
    const rodar = async () => {
        if (rodando) return;
        rodando = true;
        try { await rodada({ contas, robos, avisar, estado }); } catch (erro) { registrarLog(`erro: ${erro.message}`); } finally { rodando = false; }
    };
    setTimeout(rodar, primeiraMs).unref();
    return setInterval(rodar, intervaloMs).unref();
}

module.exports = { agendar, rodada, LOG };
