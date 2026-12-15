"use strict";

// =============================================================================
// CONTA AZUL PARA O ASSISTENTE (pedido do Yan, 15/12/2026)
// =============================================================================
//
// O assistente procura, confere e le direto no Conta Azul (oficial por padrao):
//   - buscar: lancamentos de contas a pagar por periodo, valor, texto, conta
//     financeira (banco/cartao), centro de custo, situacao;
//   - conciliar: lista de compras (fatura de cartao, extrato) x lancamentos;
//   - detalhar: um lancamento (parcela) completo, com as outras parcelas;
//   - api: qualquer GET da API (para o que as acoes acima nao cobrem);
//   - alterar: POST/PATCH/PUT/DELETE na API (grava: passa pelo fluxo de acoes).
//
// Tudo roda NO PROCESSO PRINCIPAL (rota /api/assistente/conta-azul): o token
// do Conta Azul muda a cada renovacao e dois processos renovando ao mesmo
// tempo derrubariam a conexao.
// =============================================================================

const contaAzul = require("../conta-azul");

const espera = (ms) => new Promise((ok) => setTimeout(ok, ms));
const DIA = 864e5;
const semAcento = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const perfil = (conta) => (String(conta || "oficial").toLowerCase() === "teste" ? "teste" : "oficial");
const isoDia = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Todas as paginas de uma busca de contas a pagar (o Conta Azul limita 10 req/s). */
async function paginas(filtros) {
    const saida = [];
    for (let p = 1; p <= 200; p++) {
        const r = await contaAzul.buscarContasPagar({ ...filtros, pagina: p, tamanho_pagina: 100 });
        const itens = r?.itens || r?.items || [];
        saida.push(...itens);
        if (itens.length < 100) break;
        await espera(120);
    }
    return saida;
}

/** O Conta Azul aceita no maximo 365 dias por busca: quebra o periodo em janelas. */
async function buscarPeriodo(filtros, campo, de, ate) {
    const saida = [];
    let ini = Date.parse(de);
    const fim = Date.parse(ate);
    while (ini <= fim) {
        const fimJanela = Math.min(fim, ini + 360 * DIA);
        saida.push(...await paginas({ ...filtros, [`${campo}_de`]: isoDia(ini), [`${campo}_ate`]: isoDia(fimJanela) }));
        ini = fimJanela + DIA;
    }
    const vistos = new Set();
    return saida.filter((l) => !vistos.has(l.id) && vistos.add(l.id));
}

let cacheContas = { em: 0, perfil: null, lista: [] };
async function contasFinanceiras() {
    const p = contaAzul.perfilAtivo();
    if (cacheContas.perfil === p && Date.now() - cacheContas.em < 10 * 60 * 1000) return cacheContas.lista;
    const lista = await contaAzul.listarContasFinanceiras();
    cacheContas = { em: Date.now(), perfil: p, lista };
    return lista;
}

function resumo(l, conta) {
    return {
        id: l.id, descricao: l.descricao, valor: l.total, pago: l.pago, falta_pagar: l.nao_pago,
        competencia: l.data_competencia, vencimento: l.data_vencimento, situacao: l.status_traduzido || l.status,
        fornecedor: l.fornecedor?.nome || null, categoria: (l.categorias || []).map((c) => c.nome).join(", ") || null,
        centro: (l.centros_de_custo || []).map((c) => c.nome).join(", ") || null, conta_financeira: conta || null,
    };
}

/**
 * Busca lancamentos. Filtros: de/ate (AAAA-MM-DD; padrao: ultimos 60 dias), por
 * ("competencia" padrao, "vencimento" ou "pagamento"), valor (exato, +-0,01),
 * valor_min/valor_max, texto (descricao, fornecedor, categoria ou centro),
 * conta_financeira e centro (parte do nome), situacao, limite (padrao 200).
 */
async function buscar(p = {}) {
    return contaAzul.comPerfil(perfil(p.conta), async () => {
        const hoje = Date.now();
        const de = p.de || isoDia(hoje - 60 * DIA);
        const ate = p.ate || isoDia(hoje + 31 * DIA);
        // A API exige intervalo de VENCIMENTO: por competencia, busca o vencimento de
        // `de` ate `ate` + 120 dias (parcelas vencem depois) e filtra a competencia aqui.
        const porCompetencia = p.por !== "vencimento";
        const campo = "data_vencimento";
        const ateBusca = porCompetencia ? isoDia(Date.parse(ate) + 120 * DIA) : ate;
        const filtros = {};
        if (p.valor != null && p.valor !== "") { filtros.valor_de = String(Number(p.valor) - 0.01); filtros.valor_ate = String(Number(p.valor) + 0.01); }
        if (p.valor_min != null && p.valor_min !== "") filtros.valor_de = String(p.valor_min);
        if (p.valor_max != null && p.valor_max !== "") filtros.valor_ate = String(p.valor_max);
        const contas = await contasFinanceiras();
        const escolhidas = p.conta_financeira ? contas.filter((c) => semAcento(c.nome).includes(semAcento(p.conta_financeira))) : contas;
        if (p.conta_financeira && !escolhidas.length) throw new Error(`Nenhuma conta financeira com "${p.conta_financeira}". Contas: ${contas.map((c) => c.nome).join("; ")}`);
        // Uma busca por conta financeira: assim cada lancamento sai com o banco/cartao dele.
        const achados = new Map();
        for (const c of escolhidas) {
            for (const l of await buscarPeriodo({ ...filtros, ids_contas_financeiras: [c.id] }, campo, de, ateBusca)) achados.set(l.id, { l, conta: c.nome });
            await espera(120);
        }
        // Lancamento sem conta financeira (raro): so na busca geral, que custa uma volta a mais.
        if (!p.conta_financeira && !p._so_por_conta) for (const l of await buscarPeriodo(filtros, campo, de, ateBusca)) if (!achados.has(l.id)) achados.set(l.id, { l, conta: null });
        let lista = [...achados.values()].map(({ l, conta }) => resumo(l, conta));
        if (porCompetencia) lista = lista.filter((x) => x.competencia >= de && x.competencia <= ate);
        if (p.texto) {
            const termos = semAcento(p.texto).split(/\s+/).filter(Boolean);
            lista = lista.filter((x) => { const t = semAcento(`${x.descricao} ${x.fornecedor} ${x.categoria} ${x.centro}`); return termos.every((termo) => t.includes(termo)); });
        }
        if (p.centro) lista = lista.filter((x) => semAcento(x.centro).includes(semAcento(p.centro)));
        if (p.situacao) lista = lista.filter((x) => semAcento(x.situacao).includes(semAcento(p.situacao)));
        lista.sort((a, b) => String(a.competencia).localeCompare(String(b.competencia)) || a.valor - b.valor);
        const limite = p._todos ? Infinity : Math.max(1, Math.min(Number(p.limite) || 200, 1000));
        const total = Math.round(lista.reduce((s, x) => s + (Number(x.valor) || 0), 0) * 100) / 100;
        return { conta: perfil(p.conta), periodo: { de, ate, por: porCompetencia ? "competencia" : "vencimento" }, encontrados: lista.length, total, lancamentos: lista.slice(0, limite), cortado: lista.length > limite };
    });
}

/**
 * Concilia uma lista de compras (fatura, extrato) com os lancamentos.
 * itens: [{ data: AAAA-MM-DD, valor, descricao }]. Pareia primeiro pelo mesmo dia,
 * depois ate `tolerancia_dias` (padrao 3); parcela ("PARC 02/03") procura em qualquer
 * data perto do vencimento. Cada lancamento so serve para uma compra.
 */
async function conciliar(p = {}) {
    const itens = (p.itens || []).map((x, i) => ({ n: i + 1, data: String(x.data || "").slice(0, 10), valor: Math.abs(Number(String(x.valor).replace(",", "."))), descricao: x.descricao || "" }))
        .filter((x) => x.data && x.valor > 0);
    if (!itens.length) throw new Error("Mande os itens: [{ data: 'AAAA-MM-DD', valor, descricao }].");
    const datas = itens.map((x) => Date.parse(x.data)).filter(Number.isFinite);
    const tol = Number(p.tolerancia_dias ?? 3);
    // Vencimento de 45 dias antes da 1a compra a 150 depois da ultima (parcelas vencem depois).
    const r = await buscar({ conta: p.conta, de: isoDia(Math.min(...datas) - 45 * DIA), ate: isoDia(Math.max(...datas) + 150 * DIA), por: "vencimento", _todos: true, _so_por_conta: true });
    const todos = r.lancamentos;
    const usados = new Set();
    const resultado = itens.map((x) => ({ ...x, lancado: null }));
    // Parcela da fatura ("PARC 02/03"): prefere o lancamento "2/3" (o 1/3 tem o mesmo valor e data).
    const parcelaDe = (texto) => { const m = String(texto).match(/PARC\s*0?(\d+)\s*\/\s*0?(\d+)/i); return m ? `${Number(m[1])}/${Number(m[2])}` : null; };
    const temParcela = (l, n) => Boolean(n) && String(l.descricao || "").replace(/\b0(\d)/g, "$1").includes(n);
    for (const janela of [0, 1, tol]) {
        for (const x of resultado) {
            if (x.lancado) continue;
            const n = parcelaDe(x.descricao);
            const alvo = Date.parse(x.data);
            const c = todos.filter((l) => !usados.has(l.id) && Math.abs(l.valor - x.valor) < 0.015)
                .map((l) => ({ l, d: Math.min(Math.abs(Date.parse(l.competencia) - alvo), Math.abs(Date.parse(l.vencimento) - alvo)) / DIA }))
                .filter((y) => y.d <= janela).sort((a, b) => (temParcela(b.l, n) - temParcela(a.l, n)) || a.d - b.d || (b.l.conta_financeira === p.preferir_conta) - (a.l.conta_financeira === p.preferir_conta))[0];
            if (c) { usados.add(c.l.id); x.lancado = c.l; }
        }
    }
    for (const x of resultado) {
        if (x.lancado) continue;
        const alvo = Date.parse(x.data);
        // Pistas: mesmo valor em outra data (ate 30 dias) ou valor parecido no mesmo dia.
        x.parecidos = todos.filter((l) => !usados.has(l.id) && ((Math.abs(l.valor - x.valor) < 0.015 && Math.abs(Date.parse(l.competencia) - alvo) <= 30 * DIA)
            || (Math.abs(Date.parse(l.competencia) - alvo) <= DIA && Math.abs(l.valor - x.valor) <= Math.max(5, x.valor * 0.4)))).slice(0, 5);
    }
    const faltando = resultado.filter((x) => !x.lancado);
    return {
        conta: r.conta, itens: resultado.length, lancados: resultado.length - faltando.length, nao_encontrados: faltando.length,
        valor_nao_encontrado: Math.round(faltando.reduce((s, x) => s + x.valor, 0) * 100) / 100,
        observacao: "Confira os pareados em conta financeira diferente da do cartão/banco da fatura: podem ser outra compra do mesmo valor.",
        resultado,
    };
}

/** Um lancamento (parcela) completo e as outras parcelas do mesmo evento. */
async function detalhar(p = {}) {
    if (!p.id) throw new Error("Informe o id do lançamento (o campo id que a busca devolve).");
    return contaAzul.comPerfil(perfil(p.conta), async () => {
        const parcela = await contaAzul.obterParcelaFinanceira(p.id);
        const evento = parcela?.evento?.id || parcela?.id_evento || null;
        let parcelas = null;
        if (evento) { try { parcelas = await contaAzul.buscarParcelasDoEvento(evento); } catch (_) { /* opcional */ } }
        return { conta: perfil(p.conta), parcela, parcelas_do_evento: parcelas };
    });
}

/** GET livre na API (ex.: /v1/pessoas?busca=..., /v1/categorias, /v1/financeiro/...). */
async function api(p = {}) {
    const caminho = String(p.caminho || "");
    if (!caminho.startsWith("/v1/")) throw new Error("O caminho começa com /v1/ (ex.: /v1/conta-financeira?pagina=1&tamanho_pagina=50).");
    return contaAzul.comPerfil(perfil(p.conta), () => contaAzul.requisicao(caminho));
}

/** Escrita livre na API (POST/PATCH/PUT/DELETE). So pelo fluxo de acoes (grava). */
async function alterar(p = {}) {
    const caminho = String(p.caminho || "");
    const metodo = String(p.metodo || "").toUpperCase();
    if (!caminho.startsWith("/v1/")) throw new Error("O caminho começa com /v1/.");
    if (!["POST", "PATCH", "PUT", "DELETE"].includes(metodo)) throw new Error("Método: POST, PATCH, PUT ou DELETE.");
    const opcoes = { method: metodo, headers: { "Content-Type": "application/json" } };
    if (p.corpo !== undefined && metodo !== "DELETE") opcoes.body = typeof p.corpo === "string" ? p.corpo : JSON.stringify(p.corpo);
    return contaAzul.comPerfil(perfil(p.conta), () => contaAzul.requisicao(caminho, opcoes));
}

const ACOES = { buscar, conciliar, detalhar, api, alterar };

async function executar(acao, parametros) {
    const fn = ACOES[acao];
    if (!fn) throw new Error(`Ação "${acao}" não existe.`);
    return fn(parametros || {});
}

/** Chamado pelas ferramentas do assistente (processo do MCP): repassa ao processo principal. */
async function viaServidor(acao, parametros) {
    const porta = Number(process.env.PORT || 3211);
    const r = await fetch(`http://127.0.0.1:${porta}/api/assistente/conta-azul`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ acao, parametros }), signal: AbortSignal.timeout(9 * 60 * 1000),
    });
    const dados = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(dados.erro || dados.error || `HTTP ${r.status}`);
    return dados;
}

module.exports = { executar, viaServidor, buscar, conciliar, detalhar, api, alterar };
