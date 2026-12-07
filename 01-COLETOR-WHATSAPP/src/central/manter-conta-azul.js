"use strict";

// Mantem vivo o acesso da conta OFICIAL do Conta Azul. O programa so renovava o
// token quando usava a API; parado por dias, o acesso vencia e era preciso pedir
// um codigo novo a quem tem o login da empresa. Agora renova a cada 6 horas.

const fs = require("fs");
const contaAzul = require("../conta-azul");

const SEIS_HORAS = 6 * 3600 * 1000;

function agendar({ avisar = null, intervaloMs = SEIS_HORAS } = {}) {
    let ultimoAviso = 0;
    const renovar = async () => {
        const arquivo = contaAzul.comPerfil("oficial", () => contaAzul.caminhoTokens());
        if (!fs.existsSync(arquivo)) return;
        try {
            await contaAzul.comPerfil("oficial", () => contaAzul.tokenValido(true));
        } catch (erro) {
            console.error(`Conta Azul oficial: nao consegui renovar o acesso (${erro.message}).`);
            if (avisar && Date.now() - ultimoAviso > 24 * 3600 * 1000) {
                ultimoAviso = Date.now();
                try {
                    avisar({ titulo: "Conta Azul oficial desconectada", nivel: "atencao",
                        texto: "O acesso da conta oficial nao renovou. Gere um link novo (ferramentas/efetivar-conta-azul-oficial.js link) e peca a autorizacao." });
                } catch (_) { /* aviso e so conveniencia */ }
            }
        }
    };
    setTimeout(renovar, 60 * 1000).unref?.();
    setInterval(renovar, intervaloMs).unref?.();
}

module.exports = { agendar };
