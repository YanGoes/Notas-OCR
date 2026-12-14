"use strict";

// =============================================================================
// BLOCO DO DIA: do cabecalho com data ate o proximo cabecalho
// =============================================================================
//
// Pedido do Yan (14/12/2026): o operador nem sempre escreve tudo na legenda da
// foto. Ele manda "5 pessoas" DEPOIS da foto, escreve "Almir e Gustavo" A MAO na
// nota, ou manda "Qtd 5 almoco" no fim do dia, antes das notas do outro dia. Tudo
// o que o MESMO operador mandou no mesmo grupo, do cabecalho com data ate o
// proximo cabecalho, e lido e separado:
//
//   - texto LOGO DEPOIS da foto (antes da proxima foto) -> vale para essa foto;
//   - escrito A MAO na propria nota                     -> vale para essa nota;
//   - "Qtd 5 almoco" / "5 pessoas almoco" no bloco       -> vale para as notas
//     desse tipo do dia (como o cabecalho, e o mais recente vence);
//   - "5 pessoas" depois da ULTIMA foto do bloco          -> tambem vale para as
//     refeicoes do dia que ficaram sem pessoas;
//   - "Obrigado", conversa                               -> ignorado.
//
// Nada disso apaga o que ja existe: a legenda da foto continua valendo primeiro;
// isto so preenche o que ela nao disse.
// =============================================================================

const fs = require("fs");
const path = require("path");
const { interpretar, extrair, INTENCOES } = require("./interpretador");
const { manuscritoDaRespostaBruta } = require("./documentos");

const RAIZ = path.resolve(__dirname, "..", "..");
const HORAS_BLOCO = 36;

// Mensagens que tem papel proprio e nao sao complemento de nota.
const IGNORAR = new Set([
    INTENCOES.INICIO_LOTE_DIARIO, INTENCOES.ATRIBUICAO_OPERADOR, INTENCOES.ORIENTACAO_GERENCIA,
    INTENCOES.DEFINICAO_CARTAO_POR_PROJETO, INTENCOES.CORRECAO_DESPESA,
].filter(Boolean));

const iso = (momento) => new Date(momento || Date.now()).toISOString();
const somaHoras = (momento, horas) => new Date(new Date(momento).getTime() + horas * 3600 * 1000).toISOString();

/** Onde o bloco da foto termina: no proximo cabecalho com data do operador (ou em 36 h). */
function fimDoBloco(db, { grupoId, remetenteId, momento }) {
    const teto = somaHoras(momento, HORAS_BLOCO);
    const proximo = db.prepare(`SELECT criado_em FROM lotes WHERE grupo_id = ? AND remetente_id = ? AND criado_em > ?
        ORDER BY criado_em, id LIMIT 1`).get(String(grupoId), String(remetenteId), iso(momento));
    return proximo && proximo.criado_em < teto ? proximo.criado_em : teto;
}

/** Inicio do bloco de um momento: o cabecalho com data mais recente do operador (ou 36 h antes). */
function inicioDoBloco(db, { grupoId, remetenteId, momento }) {
    const piso = somaHoras(momento, -HORAS_BLOCO);
    const anterior = db.prepare(`SELECT criado_em FROM lotes WHERE grupo_id = ? AND remetente_id = ? AND criado_em <= ?
        ORDER BY criado_em DESC, id DESC LIMIT 1`).get(String(grupoId), String(remetenteId), iso(momento));
    return anterior && anterior.criado_em > piso ? anterior.criado_em : piso;
}

const temAlgoUtil = (dados) => Boolean(dados?.pessoas || (dados?.tipos || []).length || dados?.placa || (dados?.quantidades || []).some((q) => q.tipo));

/**
 * O que as mensagens de TEXTO mandadas depois da foto (no mesmo bloco) dizem.
 * @returns {{ direto: Array<{texto, dados, em}>, tipados: Array<object>, geral: object|null }}
 */
function complementosDaFoto(db, cad, { grupoId, remetenteId, momento, pessoa = null }) {
    const vazio = { direto: [], tipados: [], geral: null };
    if (!grupoId || !remetenteId || !momento) return vazio;
    const ate = fimDoBloco(db, { grupoId, remetenteId, momento });
    const mensagens = db.prepare(`SELECT id, texto, tem_midia, intencao, citado_id, enviada_em FROM mensagens
        WHERE grupo_id = ? AND remetente_id = ? AND enviada_em > ? AND enviada_em < ? ORDER BY enviada_em, id`)
        .all(String(grupoId), String(remetenteId), iso(momento), ate);
    const resultado = { direto: [], tipados: [], geral: null };
    // "6 pessoas" logo DEPOIS do cabecalho e ANTES da primeira foto do dia: total do dia
    // (#773/#774, Almir 12/12). Um total mandado depois das fotos vence este.
    const desde = inicioDoBloco(db, { grupoId, remetenteId, momento });
    const antesDasFotos = db.prepare(`SELECT texto, tem_midia, intencao, citado_id, enviada_em FROM mensagens
        WHERE grupo_id = ? AND remetente_id = ? AND enviada_em > ? AND enviada_em <= ? ORDER BY enviada_em, id`)
        .all(String(grupoId), String(remetenteId), desde, iso(momento));
    for (const m of antesDasFotos) {
        if (m.tem_midia) break;
        if (IGNORAR.has(m.intencao) || m.citado_id || !String(m.texto || "").trim()) continue;
        const dados = interpretar(cad, { texto: m.texto, temMidia: true, pessoa, referencia: m.enviada_em }).dados || {};
        for (const q of dados.quantidades || []) if (q.tipo) resultado.tipados.push({ ...q, texto: m.texto, em: m.enviada_em });
        if (dados.pessoas && !dados.pessoas.tipo) resultado.geral = { ...dados.pessoas, texto: m.texto, em: m.enviada_em };
    }
    let antesDaProximaFoto = true;
    mensagens.forEach((m, i) => {
        if (m.tem_midia) { antesDaProximaFoto = false; return; }
        if (IGNORAR.has(m.intencao) || m.citado_id || !String(m.texto || "").trim()) return;
        const dados = interpretar(cad, { texto: m.texto, temMidia: true, pessoa, referencia: m.enviada_em }).dados || {};
        if (!temAlgoUtil(dados)) return; // "Obrigado", conversa
        const item = { texto: m.texto, dados, em: m.enviada_em };
        if (antesDaProximaFoto) resultado.direto.push(item);
        for (const q of dados.quantidades || []) if (q.tipo) resultado.tipados.push({ ...q, texto: m.texto, em: m.enviada_em });
        if (dados.pessoas?.tipo) resultado.tipados.push({ tipo: dados.pessoas.tipo, quantidade: dados.pessoas.quantidade, semantica: "PESSOAS", texto: m.texto, em: m.enviada_em });
        // "5 pessoas" sem tipo depois da ULTIMA foto do bloco: total de pessoas do dia.
        const depoisDaUltimaFoto = !mensagens.slice(i + 1).some((outra) => outra.tem_midia);
        if (dados.pessoas && !dados.pessoas.tipo && depoisDaUltimaFoto) resultado.geral = { ...dados.pessoas, texto: m.texto, em: m.enviada_em };
    });
    return resultado;
}

/** Junta ao cabecalho do dia o que o bloco disse depois ("Qtd 5 almoco" no fim do dia). */
function contextoComBloco(ctx, complementos) {
    if (!ctx?.lote || (!complementos?.tipados?.length && !complementos?.geral)) return ctx;
    const quantidades = { ...(ctx.lote.quantidades || {}) };
    const lista = [...(quantidades.refeicoes_e_tipos || [])];
    for (const item of complementos.tipados) {
        const novo = { tipo: item.tipo, quantidade: item.quantidade, semantica: item.semantica || "PESSOAS", texto: item.texto, origem: "mensagem_do_bloco" };
        const i = lista.findIndex((x) => x.tipo === item.tipo);
        if (i >= 0) lista[i] = novo; else lista.push(novo);
    }
    if (complementos.geral) {
        // Total de pessoas mandado em TEXTO no dia ("6 pessoas") vale mais que o "Qtd" de
        // pessoas do cabecalho (o operador manda o total certo depois; #764/#773/#774).
        // A legenda/nomes/escrito na nota de cada foto continuam valendo primeiro.
        const geral = complementos.geral;
        for (let i = 0; i < lista.length; i += 1) {
            if (lista[i].semantica === "PESSOAS" && lista[i].origem !== "mensagem_do_bloco") {
                lista[i] = { ...lista[i], quantidade: geral.quantidade, origem: "mensagem_do_bloco", texto: geral.texto, cabecalho_dizia: lista[i].quantidade };
            }
        }
        quantidades.pessoas = { quantidade: geral.quantidade, tipo: null, origem: "mensagem_do_bloco", texto: geral.texto };
    }
    quantidades.refeicoes_e_tipos = lista;
    return { ...ctx, lote: { ...ctx.lote, quantidades } };
}

const ROTULO = { escrito_na_nota: "escrito na nota", mensagem_depois_da_foto: "mensagem mandada depois da foto" };

/**
 * Completa a legenda da foto com o que foi escrito A MAO na nota e com o texto
 * mandado LOGO DEPOIS da foto. So preenche o que a legenda nao disse.
 */
function completarLegenda(cad, legenda, { manuscrito = null, direto = [], pessoa = null } = {}) {
    const fontes = [];
    if (manuscrito) fontes.push({ origem: "escrito_na_nota", texto: manuscrito, dados: extrair(cad, manuscrito, { manuscrito: true, pessoa, nomeRemetente: pessoa?.nome || "" }) });
    for (const d of direto) fontes.push({ origem: "mensagem_depois_da_foto", texto: d.texto, dados: d.dados });
    const novo = { ...legenda };
    const avisos = [];
    const citar = (texto) => `"${String(texto).replace(/\s+/g, " ").trim().slice(0, 60)}"`;
    for (const f of fontes) {
        if (!novo.pessoas && f.dados.pessoas?.quantidade) {
            novo.pessoas = { ...f.dados.pessoas, fonte: f.origem };
            avisos.push(`${f.dados.pessoas.quantidade} pessoa(s) pelo ${ROTULO[f.origem]}: ${citar(f.texto)}${f.dados.pessoas.nomes ? ` (${f.dados.pessoas.nomes.join(", ")})` : ""}. Confira.`);
        }
        if (!(novo.tipos || []).length && (f.dados.tipos || []).length) {
            novo.tipos = [...f.dados.tipos];
            avisos.push(`Tipo pelo ${ROTULO[f.origem]}: ${citar(f.texto)}.`);
        }
        if (!novo.placa && f.dados.placa) {
            novo.placa = f.dados.placa;
            avisos.push(`Veículo pelo ${ROTULO[f.origem]}: ${citar(f.texto)}.`);
        }
    }
    if (legenda?.pessoas?.origem === "nomes" && !legenda.pessoas.fonte) {
        avisos.unshift(`${legenda.pessoas.quantidade} pessoa(s) pelos nomes na legenda (${legenda.pessoas.nomes.join(", ")}).`);
    }
    novo.avisos_do_bloco = avisos;
    return novo;
}

/** Letra de mao de uma nota antiga (antes de guardarmos), pela resposta bruta do Azure em dados/ocr-bruto. */
function manuscritoGuardado(arquivo, indice = 0) {
    if (!arquivo) return null;
    const caminho = path.join(RAIZ, "dados", "ocr-bruto", `${path.parse(String(arquivo)).name}.json`);
    try { return manuscritoDaRespostaBruta(JSON.parse(fs.readFileSync(caminho, "utf8")), indice); } catch (_) { return null; }
}

/** Notas em revisao do mesmo bloco de uma mensagem de texto (para refazer quando chega "5 pessoas"). */
function notasDoBloco(db, { grupoId, remetenteId, momento }) {
    const desde = inicioDoBloco(db, { grupoId, remetenteId, momento });
    return db.prepare(`SELECT d.id FROM despesas d JOIN midias md ON md.id = d.midia_id
        WHERE md.grupo_id = ? AND md.remetente_id = ? AND md.recebida_em >= ? AND md.recebida_em <= ?
          AND d.estado IN ('AGUARDANDO_REVISAO', 'CLASSIFICADO') ORDER BY d.id`)
        .all(String(grupoId), String(remetenteId), desde, iso(momento)).map((l) => l.id);
}

module.exports = { complementosDaFoto, contextoComBloco, completarLegenda, manuscritoGuardado, notasDoBloco, fimDoBloco, inicioDoBloco, temAlgoUtil };
