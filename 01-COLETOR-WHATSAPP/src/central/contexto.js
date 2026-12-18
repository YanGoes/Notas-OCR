"use strict";

// =============================================================================
// CONTEXTO TEMPORAL DAS CONVERSAS
// =============================================================================
//
// Registra toda mensagem relevante no banco e responde, para uma foto que
// chegou num certo momento, qual era o contexto daquele operador naquele grupo:
//
//   - lote do dia (cabecalho "Despesas 30/09/2026 ..." enviado antes das fotos);
//   - projeto vigente (continua valendo entre dias ate o operador trocar);
//   - cartao declarado pelo operador no lote;
//   - politica de cartao do projeto definida pela gerencia (Vanessa), valida
//     desde a mensagem ate ser substituida.
//
// Contexto NUNCA atravessa operadores: o cabecalho do Almir nao vale para a
// foto do Vitor, mesmo no mesmo grupo.
// =============================================================================

const { agora, json, lerJson, transacao } = require("./banco");
const { normalizar } = require("./texto");
const cadastros = require("./cadastros");
const { interpretar, INTENCOES } = require("./interpretador");

/** Chave estavel do projeto: nome oficial quando resolvido, senao o texto normalizado. */
function chaveProjeto(cad, texto, pessoa = null) {
    const resolucao = cadastros.resolverProjeto(cad, texto, pessoa);
    return {
        chave: resolucao.projeto ? normalizar(resolucao.projeto.nome_oficial) : normalizar(texto),
        resolucao,
    };
}

function vinculosConfirmados(db) {
    return new Map(db.prepare("SELECT whatsapp_id, pessoa_id FROM remetentes_vinculados").all()
        .map((linha) => [linha.whatsapp_id, linha.pessoa_id]));
}

function identificar(db, cad, remetenteId, nomeExibido) {
    return cadastros.identificarPessoa(cad, remetenteId, { vinculos: vinculosConfirmados(db), nomeExibido });
}

/**
 * Registra uma mensagem (com ou sem foto) e o contexto que ela cria.
 * Idempotente: a mesma mensagem registrada duas vezes devolve o registro existente.
 *
 * @returns {{mensagemRef:number, interpretacao:object, pessoa:object, loteId:number|null, nova:boolean}}
 */
// Atribuicao ("notas a seguir sao do Everson") vale ate "fim", ate outra
// atribuicao de quem escreveu, ou por ate 12 h.
const HORAS_ATRIBUICAO = 12;

/**
 * Atribuicao vigente para as notas de um remetente num grupo, naquele momento.
 * @returns {{ pessoa_id, por, desde, evento_id } | null}
 */
function atribuicaoVigente(db, { grupoId, remetenteId, momento }) {
    const ate = new Date(momento || Date.now()).toISOString();
    const desde = new Date(new Date(ate).getTime() - HORAS_ATRIBUICAO * 3600 * 1000).toISOString();
    const evento = db.prepare(`
        SELECT * FROM eventos_contexto WHERE tipo = 'ATRIBUICAO_OPERADOR' AND status = 'VALIDO'
          AND grupo_id = ? AND remetente_id = ? AND valido_desde <= ? AND valido_desde >= ?
        ORDER BY valido_desde DESC, id DESC LIMIT 1`).get(String(grupoId), String(remetenteId), ate, desde);
    const dados = evento ? lerJson(evento.dados, {}) : null;
    if (!dados?.pessoa_id) return null; // nenhuma, ou a ultima foi "fim"
    return { pessoa_id: dados.pessoa_id, por: evento.autor_pessoa_id, desde: evento.valido_desde, evento_id: evento.id, dias: dados.dias || null };
}

/** Quem e o dono da nota desta mensagem: a pessoa atribuida, se houver; senao quem mandou. */
function identificacaoDaMensagem(db, cad, mensagem) {
    const atribuicao = lerJson(mensagem?.interpretacao, {})?.atribuicao;
    const pessoa = atribuicao?.pessoa_id ? (cad.pessoas || []).find((item) => item.id === atribuicao.pessoa_id) : null;
    if (pessoa) return { status: "IDENTIFICADA", pessoa, origem: "atribuida_por_mensagem", atribuicao };
    return identificar(db, cad, mensagem?.remetente_id, mensagem?.remetente_nome);
}

/**
 * Contexto da pessoa atribuida: o do grupo dela (projeto atual, orientacoes da
 * gerencia), pela ultima mensagem dela. Sem mensagens dela: null.
 */
function contextoDaPessoa(db, cad, pessoaId, momento) {
    const ultima = db.prepare(`SELECT grupo_id, remetente_id FROM mensagens WHERE pessoa_id = ? AND grupo_id <> 'manual'
        AND json_extract(COALESCE(interpretacao, '{}'), '$.atribuicao.pessoa_id') IS NULL ORDER BY enviada_em DESC LIMIT 1`).get(String(pessoaId));
    return ultima ? contextoPara(db, cad, { grupoId: ultima.grupo_id, remetenteId: ultima.remetente_id, momento }) : null;
}

function registrarMensagem(db, cad, msg) {
    const existente = db.prepare("SELECT * FROM mensagens WHERE grupo_id = ? AND mensagem_id = ?")
        .get(String(msg.grupoId), String(msg.mensagemId));
    if (existente) {
        const lote = db.prepare("SELECT id FROM lotes WHERE mensagem_ref = ?").get(existente.id);
        return {
            mensagemRef: existente.id, interpretacao: lerJson(existente.interpretacao, {}),
            pessoa: identificacaoDaMensagem(db, cad, existente),
            loteId: lote?.id || null, nova: false,
        };
    }

    const quemMandou = identificar(db, cad, msg.remetenteId, msg.remetenteNome);
    // Foto mandada depois de "notas a seguir sao do Everson": a nota e do Everson.
    const atribuicao = msg.temMidia ? atribuicaoVigente(db, { grupoId: msg.grupoId, remetenteId: msg.remetenteId, momento: msg.enviadaEm || Date.now() }) : null;
    const pessoaAtribuida = atribuicao ? (cad.pessoas || []).find((item) => item.id === atribuicao.pessoa_id) : null;
    const identificacao = pessoaAtribuida
        ? { status: "IDENTIFICADA", pessoa: pessoaAtribuida, origem: "atribuida_por_mensagem", atribuicao, enviada_por: quemMandou.pessoa?.id || null }
        : quemMandou;
    const enviadaEm = new Date(msg.enviadaEm || Date.now()).toISOString();
    const interpretacao = interpretar(cad, {
        texto: msg.texto, temMidia: Boolean(msg.temMidia),
        pessoa: pessoaAtribuida ? quemMandou.pessoa : identificacao.pessoa, nomeRemetente: msg.remetenteNome, referencia: enviadaEm,
    });
    if (pessoaAtribuida) interpretacao.atribuicao = { ...atribuicao, enviada_por: quemMandou.pessoa?.id || null };

    return transacao(db, () => {
        const { lastInsertRowid: mensagemRef } = db.prepare(`
            INSERT INTO mensagens (grupo_id, mensagem_id, remetente_id, remetente_nome, pessoa_id, enviada_em,
                texto, citado_id, tem_midia, intencao, interpretacao, registrada_em)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            String(msg.grupoId), String(msg.mensagemId), String(msg.remetenteId), msg.remetenteNome || null,
            identificacao.pessoa?.id || null, enviadaEm, msg.texto || null, msg.citadoId || null,
            msg.temMidia ? 1 : 0, interpretacao.intencao, json(interpretacao), agora());

        const loteId = registrarContexto(db, cad, { mensagemRef: Number(mensagemRef), msg, interpretacao, identificacao, quemMandou, enviadaEm });
        return { mensagemRef: Number(mensagemRef), interpretacao, pessoa: identificacao, loteId, nova: true };
    });
}

/**
 * Contexto que uma mensagem cria (lote do dia, projeto, cartao, atribuicao,
 * orientacao). Chamado na chegada e de novo quando o operador EDITA a mensagem
 * no WhatsApp: ai o lote ja existente e atualizado no lugar (loteExistente).
 */
function registrarContexto(db, cad, { mensagemRef, msg, interpretacao, identificacao, quemMandou, enviadaEm, loteExistente = null }) {
    const dados = interpretacao.dados;
    const evento = (tipo, extra) => db.prepare(`
        INSERT INTO eventos_contexto (tipo, grupo_id, remetente_id, autor_pessoa_id, projeto_texto, projeto_chave,
            cartao, valido_desde, mensagem_ref, status, dados, criado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        tipo, String(msg.grupoId), String(msg.remetenteId), quemMandou.pessoa?.id || null,
        extra.projetoTexto || null, extra.projetoChave || null, extra.cartao || null, enviadaEm,
        mensagemRef, extra.status || "VALIDO", json(extra.dados || null), agora());

    let loteId = null;
    if (interpretacao.intencao === INTENCOES.INICIO_LOTE_DIARIO) {
        const projeto = dados.projeto_texto ? chaveProjeto(cad, dados.projeto_texto, identificacao.pessoa) : null;
        const valores = [dados.data_declarada, dados.projeto_texto, projeto?.chave || null, dados.pagamento ? json(dados.pagamento) : null,
            json({ refeicoes_e_tipos: dados.quantidades, itens: dados.itens_citados, pessoas: dados.pessoas, tipos: dados.tipos }),
            json(dados.observacoes)];
        if (loteExistente) {
            // Mensagem editada: o MESMO lote passa a valer com o texto novo (as notas apontam para ele).
            db.prepare(`UPDATE lotes SET data_declarada = ?, projeto_texto = ?, projeto_chave = ?, cartao = ?, quantidades = ?,
                observacoes = ? WHERE id = ?`).run(...valores, loteExistente);
            loteId = Number(loteExistente);
        } else {
            ({ lastInsertRowid: loteId } = db.prepare(`
                INSERT INTO lotes (grupo_id, remetente_id, data_declarada, projeto_texto, projeto_chave, cartao,
                    quantidades, observacoes, mensagem_ref, criado_em)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
                String(msg.grupoId), String(msg.remetenteId), ...valores, mensagemRef, enviadaEm));
            loteId = Number(loteId);
        }
        if (projeto) evento("DEFINICAO_PROJETO", { projetoTexto: dados.projeto_texto, projetoChave: projeto.chave });
    } else if (interpretacao.intencao === INTENCOES.DEFINICAO_PROJETO) {
        const projeto = chaveProjeto(cad, dados.projeto_texto, identificacao.pessoa);
        evento("DEFINICAO_PROJETO", { projetoTexto: dados.projeto_texto, projetoChave: projeto.chave });
    } else if (interpretacao.intencao === INTENCOES.DEFINICAO_CARTAO_POR_PROJETO) {
        const projeto = chaveProjeto(cad, dados.projeto_texto, identificacao.pessoa);
        evento("DEFINICAO_CARTAO_POR_PROJETO", {
            projetoTexto: dados.projeto_texto, projetoChave: projeto.chave, cartao: dados.pagamento.cartao,
            // Instrucao de cartao de quem nao tem autoridade fica registrada, mas nao vale.
            status: interpretacao.autorizada ? "VALIDO" : "SEM_AUTORIDADE",
            dados: { resolucao_projeto: projeto.resolucao.status },
        });
    } else if (interpretacao.intencao === INTENCOES.ATRIBUICAO_OPERADOR) {
        // Quem nao pode atribuir fica registrado, mas nao vale.
        evento("ATRIBUICAO_OPERADOR", {
            status: interpretacao.autorizada ? "VALIDO" : "SEM_AUTORIDADE",
            dados: { pessoa_id: dados.atribuicao?.pessoa_id || null, encerrar: Boolean(dados.atribuicao?.encerrar), dias: dados.atribuicao?.dias || null },
        });
    } else if (interpretacao.intencao === INTENCOES.ORIENTACAO_GERENCIA) {
        // Vale para o GRUPO (o grupo e do operador), nao so para quem escreveu.
        const projeto = dados.projeto_texto ? chaveProjeto(cad, dados.projeto_texto, identificacao.pessoa) : null;
        evento("ORIENTACAO_GERENCIA", {
            projetoTexto: dados.projeto_texto || null, projetoChave: projeto?.chave || null, cartao: dados.pagamento?.cartao || null,
            dados: { periodo: dados.periodo || null, citado_id: msg.citadoId || null },
        });
    } else if (msg.temMidia && dados.projeto_texto) {
        // Projeto escrito na legenda de uma foto tambem passa a ser o projeto atual do operador.
        const projeto = chaveProjeto(cad, dados.projeto_texto, identificacao.pessoa);
        evento("DEFINICAO_PROJETO", { projetoTexto: dados.projeto_texto, projetoChave: projeto.chave });
    }
    return loteId;
}

/**
 * Contexto vigente para uma foto (ou despesa sem foto) de um operador.
 *
 * @param {object} db
 * @param {object} cad
 * @param {object} alvo — { grupoId, remetenteId, momento (ISO ou ms) }
 * @param {object} [opcoes]
 * @param {number} [opcoes.horasLote=36] — por quanto tempo um cabecalho de lote
 *   ainda se aplica as fotos seguintes do mesmo operador.
 */
function contextoPara(db, cad, { grupoId, remetenteId, momento }, { horasLote = 36 } = {}) {
    const ate = new Date(momento || Date.now()).toISOString();
    const desde = new Date(new Date(ate).getTime() - horasLote * 3600 * 1000).toISOString();

    const loteLinha = db.prepare(`
        SELECT * FROM lotes WHERE grupo_id = ? AND remetente_id = ? AND criado_em <= ? AND criado_em >= ?
        ORDER BY criado_em DESC, id DESC LIMIT 1`).get(String(grupoId), String(remetenteId), ate, desde);
    const lote = loteLinha ? {
        id: loteLinha.id,
        data_declarada: loteLinha.data_declarada,
        projeto_texto: loteLinha.projeto_texto,
        pagamento: lerJson(loteLinha.cartao, null),
        quantidades: lerJson(loteLinha.quantidades, {}),
        observacoes: lerJson(loteLinha.observacoes, []),
        criado_em: loteLinha.criado_em,
    } : null;

    // Projeto: ultimo definido pelo operador neste grupo, sem limite de dias.
    const projetoEvento = db.prepare(`
        SELECT * FROM eventos_contexto WHERE tipo = 'DEFINICAO_PROJETO' AND status = 'VALIDO'
          AND grupo_id = ? AND remetente_id = ? AND valido_desde <= ?
        ORDER BY valido_desde DESC, id DESC LIMIT 1`).get(String(grupoId), String(remetenteId), ate);
    const projeto = projetoEvento ? {
        texto: projetoEvento.projeto_texto,
        chave: projetoEvento.projeto_chave,
        desde: projetoEvento.valido_desde,
        resolucao: cadastros.resolverProjeto(cad, projetoEvento.projeto_texto, identificar(db, cad, remetenteId).pessoa),
        origem: lote && lote.projeto_texto === projetoEvento.projeto_texto ? "cabecalho_do_lote" : "mensagem_anterior_do_operador",
    } : null;

    // Orientacoes da gerencia para este grupo (a mais recente primeiro). Quem
    // escolhe qual vale e a regra, pela data da nota (ver orientacaoVigente).
    const orientacoes = db.prepare(`
        SELECT * FROM eventos_contexto WHERE tipo = 'ORIENTACAO_GERENCIA' AND status = 'VALIDO' AND grupo_id = ?
        ORDER BY valido_desde DESC, id DESC`).all(String(grupoId)).map((linha) => ({
        projeto_texto: linha.projeto_texto, cartao: linha.cartao, desde: linha.valido_desde,
        periodo: lerJson(linha.dados, {})?.periodo || null, autor: linha.autor_pessoa_id, evento_id: linha.id,
    }));

    return { lote, projeto, orientacoes, momento: ate };
}

/** Politica de cartao da gerencia valida para o projeto naquele momento (ultima instrucao vence). */
function politicaCartao(db, projetoChave, momento) {
    if (!projetoChave) return null;
    const linha = db.prepare(`
        SELECT * FROM eventos_contexto WHERE tipo = 'DEFINICAO_CARTAO_POR_PROJETO' AND status = 'VALIDO'
          AND projeto_chave = ? AND valido_desde <= ?
        ORDER BY valido_desde DESC, id DESC LIMIT 1`).get(projetoChave, new Date(momento || Date.now()).toISOString());
    return linha ? { cartao: linha.cartao, autor: linha.autor_pessoa_id, desde: linha.valido_desde, evento_id: linha.id } : null;
}

/** Confirma (pela Central) que um id do WhatsApp pertence a uma pessoa do cadastro. */
function vincularRemetente(db, whatsappId, pessoaId, origem = "confirmacao_humana") {
    db.prepare(`INSERT INTO remetentes_vinculados (whatsapp_id, pessoa_id, origem, vinculado_em) VALUES (?, ?, ?, ?)
        ON CONFLICT(whatsapp_id) DO UPDATE SET pessoa_id = excluded.pessoa_id, origem = excluded.origem, vinculado_em = excluded.vinculado_em`)
        .run(String(whatsappId), String(pessoaId), origem, agora());
    // Notas atribuidas a outra pessoa ("notas a seguir sao do Everson") continuam dela.
    db.prepare(`UPDATE mensagens SET pessoa_id = ? WHERE remetente_id = ?
        AND json_extract(COALESCE(interpretacao, '{}'), '$.atribuicao.pessoa_id') IS NULL`).run(String(pessoaId), String(whatsappId));
}

module.exports = { registrarMensagem, registrarContexto, contextoPara, politicaCartao, vincularRemetente, chaveProjeto, identificar, identificacaoDaMensagem, atribuicaoVigente, contextoDaPessoa, HORAS_ATRIBUICAO };
