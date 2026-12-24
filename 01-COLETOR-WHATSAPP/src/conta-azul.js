"use strict";

const fs = require("fs");
const path = require("path");
const { AsyncLocalStorage } = require("async_hooks");

const RAIZ = path.resolve(__dirname, "..");
// Perfil valido so dentro de uma chamada (comPerfil): o envio para a conta de
// teste nao muda o perfil que o resto do programa esta usando, e vice-versa.
const perfilDaChamada = new AsyncLocalStorage();
// auth.contaazul.com/oauth2/token e o endpoint LEGADO: so reconhece apps
// criados antes do Portal do Desenvolvedor atual (caso da conta de teste).
// Apps novos (ex.: a conta oficial, criada em 11/11/2026) dao "invalid_client"
// nele e precisam do endpoint novo, api-v2.contaazul.com/oauth/token
// (descoberto testando na propria conta oficial; nao documentado publicamente).
const TOKEN_URL = "https://auth.contaazul.com/oauth2/token";
const TOKEN_URL_NOVO = "https://api-v2.contaazul.com/oauth/token";
const API_URL = "https://api-v2.contaazul.com";
// CONTA_AZUL_TOKENS_PATH permite que duas copias do programa usem o MESMO
// arquivo de tokens. Cada renovacao troca o refresh_token e invalida o
// anterior: copiar o arquivo faria uma das copias perder a conexao.
const TOKENS_PATH_PADRAO = path.join(RAIZ, "tokens_conta_azul.json");
// Perfil da conta: "teste" (padrao) ou "oficial". Fica em dados/ e vale para
// o programa inteiro. A conta oficial tem credenciais e tokens PROPRIOS; o
// envio de lancamentos continua travado pela empresa de teste (central/envio.js).
const PERFIL_ARQUIVO = path.join(RAIZ, "dados", "conta-azul-perfil.json");
const TOKENS_OFICIAL = path.join(RAIZ, "tokens_conta_azul_oficial.json");
function perfilAtivo() {
    const daChamada = perfilDaChamada.getStore();
    if (daChamada) return daChamada;
    // CONTA_AZUL_PERFIL vale so para o processo que a define (ex.: um teste na
    // conta de teste) e nao muda o perfil gravado, que o programa aberto usa.
    if (["teste", "oficial"].includes(process.env.CONTA_AZUL_PERFIL)) return process.env.CONTA_AZUL_PERFIL;
    try {
        const p = JSON.parse(fs.readFileSync(PERFIL_ARQUIVO, "utf8")).perfil;
        return p === "oficial" ? "oficial" : "teste";
    } catch (_) { return "teste"; }
}
/** Roda `fn` usando a conta indicada ("teste" ou "oficial"), sem trocar o perfil gravado. */
function comPerfil(perfil, fn) {
    if (!["teste", "oficial"].includes(perfil)) throw new Error("Perfil invalido: use teste ou oficial.");
    return perfilDaChamada.run(perfil, fn);
}
function definirPerfil(perfil) {
    if (!["teste", "oficial"].includes(perfil)) throw new Error("Perfil invalido: use teste ou oficial.");
    if (perfil === "oficial") {
        const env = { ...carregarEnv(), ...process.env };
        if (!env.CONTA_AZUL_OFICIAL_CLIENT_ID || !env.CONTA_AZUL_OFICIAL_CLIENT_SECRET) {
            throw new Error("Preencha CONTA_AZUL_OFICIAL_CLIENT_ID e CONTA_AZUL_OFICIAL_CLIENT_SECRET no .env antes de usar a conta oficial.");
        }
    }
    fs.mkdirSync(path.dirname(PERFIL_ARQUIVO), { recursive: true });
    fs.writeFileSync(PERFIL_ARQUIVO, JSON.stringify({ perfil, alterado_em: new Date().toISOString() }, null, 2), "utf8");
    renovacoesEmCurso.clear();
    return perfil;
}
function statusPerfis() {
    const env = { ...carregarEnv(), ...process.env };
    return {
        perfil: perfilAtivo(),
        teste: { credenciais: Boolean(env.CONTA_AZUL_CLIENT_ID && env.CONTA_AZUL_CLIENT_SECRET), conectada: fs.existsSync(caminhoTokens("teste")) },
        oficial: { credenciais: Boolean(env.CONTA_AZUL_OFICIAL_CLIENT_ID && env.CONTA_AZUL_OFICIAL_CLIENT_SECRET), conectada: fs.existsSync(TOKENS_OFICIAL) },
    };
}
function caminhoTokens(perfil = perfilAtivo()) {
    if (perfil === "oficial") return TOKENS_OFICIAL;
    const env = { ...carregarEnv(), ...process.env };
    return env.CONTA_AZUL_TOKENS_PATH ? path.resolve(RAIZ, env.CONTA_AZUL_TOKENS_PATH) : TOKENS_PATH_PADRAO;
}
const extensoes = new Set([".jpg", ".jpeg", ".png", ".bmp", ".pdf"]);
let emExecucao = false;
const renovacoesEmCurso = new Map();

function carregarEnv() {
    const arquivo = path.join(RAIZ, ".env");
    if (!fs.existsSync(arquivo)) return {};
    return Object.fromEntries(fs.readFileSync(arquivo, "utf8").split(/\r?\n/)
        .map((linha) => linha.trim()).filter((linha) => linha && !linha.startsWith("#") && linha.includes("="))
        .map((linha) => { const i = linha.indexOf("="); return [linha.slice(0, i).trim(), linha.slice(i + 1).trim().replace(/^['"]|['"]$/g, "")]; }));
}

function credenciais() {
    const env = { ...carregarEnv(), ...process.env };
    const p = perfilAtivo() === "oficial" ? "CONTA_AZUL_OFICIAL_" : "CONTA_AZUL_";
    const dados = {
        clientId: env[`${p}CLIENT_ID`],
        clientSecret: env[`${p}CLIENT_SECRET`],
        redirectUri: env[`${p}REDIRECT_URI`] || env.CONTA_AZUL_REDIRECT_URI,
    };
    if (!dados.clientId || !dados.clientSecret) throw new Error("Credenciais ausentes no arquivo .env.");
    return dados;
}

function lerTokens() {
    const TOKENS_PATH = caminhoTokens();
    if (!fs.existsSync(TOKENS_PATH)) throw new Error("Conta Azul ainda nao conectada. Execute npm run conta-azul:conectar.");
    return JSON.parse(fs.readFileSync(TOKENS_PATH, "utf8"));
}

function salvarTokens(resposta) {
    const TOKENS_PATH = caminhoTokens();
    const anterior = fs.existsSync(TOKENS_PATH) ? JSON.parse(fs.readFileSync(TOKENS_PATH, "utf8")) : {};
    const tokens = {
        access_token: resposta.access_token,
        refresh_token: resposta.refresh_token || anterior.refresh_token,
        token_type: resposta.token_type || "Bearer",
        expires_at: Date.now() + (Number(resposta.expires_in || 3600) * 1000) - 60000,
    };
    fs.writeFileSync(TOKENS_PATH, JSON.stringify(tokens, null, 2), { encoding: "utf8", mode: 0o600 });
    return tokens;
}

async function trocarToken(parametros) {
    const { clientId, clientSecret } = credenciais();
    const url = perfilAtivo() === "oficial" ? TOKEN_URL_NOVO : TOKEN_URL;
    const resposta = await fetch(url, {
        method: "POST",
        signal: AbortSignal.timeout(30000),
        headers: {
            Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
            "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(parametros),
    });
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok) throw new Error(`Falha OAuth Conta Azul (${resposta.status}): ${JSON.stringify(dados)}`);
    return salvarTokens(dados);
}

async function trocarCodigo(codigo) {
    const { redirectUri } = credenciais();
    if (!redirectUri) throw new Error("CONTA_AZUL_REDIRECT_URI ausente no .env.");
    return trocarToken({ code: codigo, grant_type: "authorization_code", redirect_uri: redirectUri });
}

async function tokenValido(forcar = false) {
    const tokens = lerTokens();
    if (!forcar && tokens.access_token && Date.now() < Number(tokens.expires_at || 0)) return tokens.access_token;
    if (!tokens.refresh_token) throw new Error("Refresh token ausente. Conecte novamente.");
    const perfil = perfilAtivo();
    if (!renovacoesEmCurso.has(perfil)) {
        const promessa = trocarToken({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });
        renovacoesEmCurso.set(perfil, promessa);
        promessa.finally(() => { if (renovacoesEmCurso.get(perfil) === promessa) renovacoesEmCurso.delete(perfil); }).catch(() => {});
    }
    return (await renovacoesEmCurso.get(perfil)).access_token;
}

// Limite da API: 10 requisicoes por segundo por conta conectada. Resposta 429 nao
// processa nada (nem cria lancamento), entao e seguro esperar e repetir. Antes so o
// laco das notas repetia: um 429 no comeco do envio (empresa, categorias, centros,
// contas) derrubava o envio inteiro ("O envio nao comecou", 24/12/2026).
const ESPERAS_429_MS = [1500, 4000, 10000];
const dormir = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function requisicao(endpoint, opcoes = {}, repetir = true, tentativa429 = 0) {
    const token = await tokenValido();
    const resposta = await fetch(`${API_URL}${endpoint}`, {
        signal: AbortSignal.timeout(60000),
        ...opcoes,
        headers: { Accept: "application/json", Authorization: `Bearer ${token}`, ...(opcoes.headers || {}) },
    });
    if (resposta.status === 401 && repetir) {
        await tokenValido(true);
        return requisicao(endpoint, opcoes, false);
    }
    if (resposta.status === 429 && tentativa429 < ESPERAS_429_MS.length) {
        await resposta.text().catch(() => null);
        const pedido = Number(resposta.headers.get("retry-after"));
        await dormir(Number.isFinite(pedido) && pedido > 0 ? Math.min(pedido * 1000, 30000) : ESPERAS_429_MS[tentativa429]);
        return requisicao(endpoint, opcoes, repetir, tentativa429 + 1);
    }
    const texto = await resposta.text();
    let dados = texto;
    try { dados = texto ? JSON.parse(texto) : null; } catch (_) { /* resposta textual */ }
    if (!resposta.ok) throw new Error(`Conta Azul ${resposta.status}: ${typeof dados === "string" ? dados : JSON.stringify(dados)}`);
    return dados;
}

function opcoesJson(method, corpo) {
    return {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corpo),
    };
}

async function empresaConectada() {
    return requisicao("/v1/pessoas/conta-conectada");
}

async function listarContasFinanceiras() {
    const resposta = await requisicao("/v1/conta-financeira?pagina=1&tamanho_pagina=1000&apenas_ativo=true");
    return resposta?.itens || resposta?.items || [];
}

async function listarCentrosCusto() {
    const resposta = await requisicao("/v1/centro-de-custo?pagina=1&tamanho_pagina=1000&filtro_rapido=ATIVO&campo_ordenado_ascendente=nome");
    return resposta?.items || resposta?.itens || [];
}

async function listarCategoriasDespesa() {
    const resposta = await requisicao("/v1/categorias?pagina=1&tamanho_pagina=1000&tipo=DESPESA&permite_apenas_filhos=false");
    return resposta?.itens || resposta?.items || [];
}

function adicionarListaParametros(parametros, chave, valores) {
    const unicos = [...new Set((Array.isArray(valores) ? valores : [valores])
        .map((valor) => String(valor || "").trim()).filter(Boolean))];
    for (const valor of unicos) parametros.append(chave, valor);
}

async function buscarContasPagar(filtros = {}) {
    const parametros = new URLSearchParams({
        pagina: String(filtros.pagina || 1),
        tamanho_pagina: String(filtros.tamanho_pagina || 100),
    });
    const camposSimples = [
        "campo_ordenado_ascendente", "campo_ordenado_descendente", "descricao",
        "data_vencimento_de", "data_vencimento_ate",
        "data_competencia_de", "data_competencia_ate",
        "data_pagamento_de", "data_pagamento_ate",
        "data_alteracao_de", "data_alteracao_ate", "valor_de", "valor_ate",
    ];
    for (const campo of camposSimples) {
        const valor = String(filtros[campo] ?? "").trim();
        if (valor) parametros.set(campo, valor);
    }
    for (const campo of ["status", "ids_contas_financeiras", "ids_categorias", "ids_centros_de_custo"]) {
        adicionarListaParametros(parametros, campo, filtros[campo] || []);
    }
    return requisicao(`/v1/financeiro/eventos-financeiros/contas-a-pagar/buscar?${parametros.toString()}`);
}

async function criarContaPagar(corpo) {
    return requisicao("/v1/financeiro/eventos-financeiros/contas-a-pagar", opcoesJson("POST", corpo));
}

// Endpoint novo (resposta direta, sem protocolo): grava fornecedor, conta,
// categoria, centro e observacao. Nao aceita anexo.
async function criarContaPagarDireta(corpo) {
    return requisicao("/v1/financeiro/contas-a-pagar", opcoesJson("POST", corpo));
}

async function buscarPessoas(filtros = {}) {
    const parametros = new URLSearchParams({ pagina: "1", tamanho_pagina: "20", ...filtros });
    const resposta = await requisicao(`/v1/pessoas?${parametros.toString()}`);
    return resposta?.items || resposta?.itens || [];
}

// O documento vai em `cnpj`/`cpf` (o campo `documento` e aceito e descartado).
async function criarFornecedor({ nome, documento = null }) {
    const digitos = String(documento || "").replace(/\D/g, "");
    const corpo = { nome, tipo_pessoa: digitos.length === 11 ? "Física" : "Jurídica", perfis: [{ tipo_perfil: "Fornecedor" }] };
    if (digitos.length === 14) corpo.cnpj = digitos;
    else if (digitos.length === 11) corpo.cpf = digitos;
    return requisicao("/v1/pessoas", opcoesJson("POST", corpo));
}

async function obterParcelaFinanceira(idParcela) {
    return requisicao(`/v1/financeiro/eventos-financeiros/parcelas/${encodeURIComponent(idParcela)}`);
}

async function obterPessoaPorId(idPessoa) {
    return requisicao(`/v1/pessoas/${encodeURIComponent(idPessoa)}`);
}

async function criarCentroCusto({ nome, codigo = null }) {
    return requisicao("/v1/centro-de-custo", opcoesJson("POST", { nome, codigo: codigo || null }));
}

function comentarioDaImagem(imagem) {
    const jsonPath = imagem.replace(/\.[^.]+$/, ".json");
    if (fs.existsSync(jsonPath)) {
        const metadados = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
        return String(metadados.legenda || "").trim();
    }
    return "";
}

function descricaoDaImagem(imagem) {
    const auditoriaPath = path.join(RAIZ, "dados", "auditoria", `${path.parse(imagem).name}.json`);
    if (fs.existsSync(auditoriaPath)) {
        const auditoria = JSON.parse(fs.readFileSync(auditoriaPath, "utf8"));
        if (auditoria.conta_azul?.descricao_sugerida) return String(auditoria.conta_azul.descricao_sugerida).slice(0, 255);
    }
    return comentarioDaImagem(imagem).slice(0, 255);
}

async function enviarDocumento(imagem) {
    const stat = fs.statSync(imagem);
    if (!extensoes.has(path.extname(imagem).toLowerCase())) throw new Error("Formato nao aceito pela Captura.");
    if (stat.size > 10 * 1024 * 1024) throw new Error("Arquivo maior que 10 MB.");
    const form = new FormData();
    form.append("arquivo", new Blob([fs.readFileSync(imagem)]), path.basename(imagem));
    const descricao = descricaoDaImagem(imagem);
    if (descricao) form.append("descricao", descricao);
    return requisicao("/v1/captura/documentos", { method: "POST", body: form });
}

const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function aguardarCaptura(idDocumento, timeoutSegundos) {
    const inicio = Date.now();
    while ((Date.now() - inicio) / 1000 < timeoutSegundos) {
        const status = await requisicao(`/v1/captura/documentos/status?ids=${encodeURIComponent(idDocumento)}&tamanho_pagina=20`);
        const item = status?.itens?.find((x) => x.id_documento === idDocumento) || status?.itens?.[0];
        const captura = item?.capturas?.[0];
        if (captura?.status_captura === "PENDENTE") return captura.id_captura;
        if (["FALHA", "REJEITADA"].includes(captura?.status_captura) || ["ERRO", "IGNORADO", "EXCLUIDO"].includes(item?.status_documento)) {
            throw new Error(`Processamento falhou: ${JSON.stringify(item)}`);
        }
        await esperar(5000);
    }
    throw new Error("Tempo limite da extracao excedido; o arquivo permanecera na entrada para nova tentativa.");
}

async function obterPreviaCaptura(idCaptura) {
    return requisicao(`/v1/captura/${encodeURIComponent(idCaptura)}`);
}

async function aceitarCaptura(idCaptura) {
    return requisicao(`/v1/captura/${encodeURIComponent(idCaptura)}`, { method: "POST" });
}

async function buscarParcelasDoEvento(eventoId) {
    return requisicao(`/v1/financeiro/eventos-financeiros/${encodeURIComponent(eventoId)}/parcelas`);
}

async function patchParcela(idParcela, corpo) {
    return requisicao(
        `/v1/financeiro/eventos-financeiros/parcelas/${encodeURIComponent(idParcela)}`,
        opcoesJson("PATCH", corpo)
    );
}

function moverConjunto(imagem, destino) {
    fs.mkdirSync(destino, { recursive: true });
    const base = imagem.replace(/\.[^.]+$/, "");
    for (const arquivo of [imagem, `${base}.txt`, `${base}.json`]) {
        if (fs.existsSync(arquivo)) fs.renameSync(arquivo, path.join(destino, path.basename(arquivo)));
    }
}

async function processarImagem(imagem, pastaEntrada, opcoes) {
    const respostas = path.join(RAIZ, "respostas_conta_azul");
    fs.mkdirSync(respostas, { recursive: true });
    const estadoPath = path.join(respostas, `${path.parse(imagem).name}_estado.json`);
    let estado = fs.existsSync(estadoPath) ? JSON.parse(fs.readFileSync(estadoPath, "utf8")) : {};
    const envio = estado.envio || await enviarDocumento(imagem);
    if (!estado.envio) {
        estado = { arquivo: path.basename(imagem), envio };
        fs.writeFileSync(estadoPath, JSON.stringify(estado, null, 2), "utf8");
    }
    const idCaptura = await aguardarCaptura(envio.id, Number(opcoes.timeout_processamento_segundos || 300));
    const extracao = await requisicao(`/v1/captura/${encodeURIComponent(idCaptura)}`);
    const registro = { arquivo: path.basename(imagem), comentario_whatsapp: comentarioDaImagem(imagem), envio, extracao };
    if (opcoes.aceitar_despesa_automaticamente) {
        if (extracao?.previa_evento_financeiro?.tipo !== "DESPESA") throw new Error("A previa nao foi identificada como DESPESA; aceite bloqueado.");
        registro.aceite = await requisicao(`/v1/captura/${encodeURIComponent(idCaptura)}`, { method: "POST" });
    }
    fs.writeFileSync(path.join(respostas, `${path.parse(imagem).name}_conta_azul.json`), JSON.stringify(registro, null, 2), "utf8");
    if (fs.existsSync(estadoPath)) fs.unlinkSync(estadoPath);
    moverConjunto(imagem, path.join(RAIZ, "processados_conta_azul"));
    console.log(`Conta Azul: ${path.basename(imagem)} processado${registro.aceite ? " e despesa criada" : "; aguardando revisao manual"}.`);
}

async function processarPendentes(pastaEntrada, opcoes) {
    if (emExecucao) return;
    emExecucao = true;
    try {
        const imagens = fs.readdirSync(pastaEntrada).filter((nome) => extensoes.has(path.extname(nome).toLowerCase()));
        for (const nome of imagens) {
            const imagem = path.join(pastaEntrada, nome);
            try { await processarImagem(imagem, pastaEntrada, opcoes); }
            catch (erro) {
                console.error(`Conta Azul: erro em ${nome}: ${erro.message}`);
                const erroTemporario = /Tempo limite|Credenciais ausentes|ainda nao conectada|401|429|Conta Azul 5\d\d/i.test(erro.message);
                if (!erroTemporario) moverConjunto(imagem, path.join(RAIZ, "erros_conta_azul"));
            }
        }
    } finally { emExecucao = false; }
}

function iniciarMonitor(pastaEntrada, opcoes) {
    if (!opcoes?.habilitada) return;
    console.error("Monitor automatico legado desativado por seguranca. Use a fila aprovada no painel para enviar ao Conta Azul.");
}

module.exports = {
    API_URL, TOKEN_URL, credenciais, caminhoTokens, perfilAtivo, comPerfil, definirPerfil, statusPerfis, trocarCodigo, tokenValido, requisicao,
    empresaConectada, listarContasFinanceiras, listarCentrosCusto, listarCategoriasDespesa, criarCentroCusto,
    buscarContasPagar, criarContaPagar, criarContaPagarDireta, buscarPessoas, criarFornecedor,obterParcelaFinanceira, obterPessoaPorId,
    buscarParcelasDoEvento, patchParcela,
    enviarDocumento, aguardarCaptura, obterPreviaCaptura, aceitarCaptura,
    iniciarMonitor, descricaoDaImagem,
};
