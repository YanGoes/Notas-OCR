"use strict";

// =============================================================================
// ORQUESTRADOR DA CENTRAL — da foto lida as despesas em PREVIA
// =============================================================================
//
// Foto -> (repetida?) -> 1..N comprovantes -> duplicidade por documento ->
// contexto do operador -> regras VMac -> despesa no banco.
//
// Este modulo NAO lanca nada no Conta Azul e nao copia nada para o Drive:
// produz previas para revisao na Central. A publicacao sera uma acao separada,
// com aprovacao explicita.
// =============================================================================

const { agora, json, lerJson, transacao } = require("./banco");
const contexto = require("./contexto");
const { dividirDocumentos, chaveNfce, impressaoDigital } = require("./documentos");
const { montarPrevia } = require("./regras-vmac");
const { habitosDoOperador, pessoasDeclaradasRecentes } = require("./habitos");
const regrasOperador = require("./regras-operador");
const bloco = require("./bloco");

/** Regras confirmadas e frota recente do operador, para a classificacao. */
const doOperador = (db, pessoaId, excluir = []) => ({
    regrasOperador: pessoaId ? regrasOperador.listar(db, { pessoaId }) : [],
    frotaRecente: regrasOperador.frotaRecente(db, { pessoaId, excluir }),
    fornecedorAprendido: regrasOperador.fornecedorAprendido(db, { excluir }),
});

/** Callback para a regra perguntar "quantas pessoas este operador disse recentemente?". */
const consultaPessoas = (db, { pessoaId, remetenteId, excluir = [] }) =>
    (tipo, data) => pessoasDeclaradasRecentes(db, { pessoaId, remetenteId, data, tipo, excluirDespesas: excluir });
const { INTENCOES, interpretar, dataNosDias, textoDosDias } = require("./interpretador");

function momentoDaMeta(meta = {}) {
    if (Number(meta.recebido_em_ms)) return new Date(Number(meta.recebido_em_ms)).toISOString();
    if (Number(meta.timestamp)) return new Date(Number(meta.timestamp) * 1000).toISOString();
    return new Date().toISOString();
}

function registrarHistorico(db, despesaId, de, para, motivo) {
    db.prepare("INSERT INTO historico_estados (despesa_id, de, para, motivo, em) VALUES (?, ?, ?, ?, ?)")
        .run(despesaId, de, para, motivo || null, agora());
}

function inserirDespesa(db, { documentoId = null, midiaId = null, mensagemRef = null, loteId = null, previa, duplicadaDe = null, estado = null }) {
    const estadoFinal = estado || previa.estado;
    const { lastInsertRowid } = db.prepare(`
        INSERT INTO despesas (documento_id, midia_id, mensagem_ref, lote_id, estado, campos, campos_originais, pendencias, avisos,
            duplicada_de, criado_em, atualizado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        documentoId, midiaId, mensagemRef, loteId, estadoFinal, json(previa.campos), json(previa.campos), json(previa.pendencias),
        json(previa.avisos), duplicadaDe, agora(), agora());
    const id = Number(lastInsertRowid);
    registrarHistorico(db, id, null, estadoFinal, "previa_gerada");
    return id;
}

/** Legenda da foto interpretada, com o texto bruto (usado em regras especiais). */
function legendaInterpretada(registro, textoLegenda) {
    return { ...(registro?.interpretacao?.dados || {}), texto: textoLegenda || "" };
}

// Campos que uma "Correção: ..." respondendo a foto substitui na legenda.
const CAMPOS_CORRIGIVEIS = ["tipos", "pessoas", "pagamento", "projeto_texto", "valor_declarado", "data_declarada", "material", "observacoes"];

/**
 * Aplica sobre a legenda as correcoes que o PROPRIO operador mandou
 * respondendo a foto ("Correção: Janta 2"), na ordem em que chegaram.
 */
function aplicarCorrecoes(db, cad, legenda, { grupoId, mensagemId, remetenteId, pessoa = null }) {
    if (!mensagemId) return legenda;
    const correcoes = db.prepare(`
        SELECT texto, enviada_em FROM mensagens WHERE grupo_id = ? AND citado_id = ? AND remetente_id = ? AND intencao = ?
        ORDER BY enviada_em, id`).all(String(grupoId), String(mensagemId), String(remetenteId), INTENCOES.CORRECAO_DESPESA);
    let resultado = legenda;
    for (const correcao of correcoes) {
        const dados = interpretar(cad, { texto: correcao.texto || "", temMidia: true, pessoa, referencia: correcao.enviada_em }).dados || {};
        const novo = { ...resultado };
        for (const campo of CAMPOS_CORRIGIVEIS) {
            const valor = dados[campo];
            if (valor === null || valor === undefined || valor === false || (Array.isArray(valor) && !valor.length)) continue;
            novo[campo] = valor;
        }
        // Trocou o tipo sem dizer pessoas: as pessoas antigas eram do outro tipo.
        if (dados.tipos?.length && !dados.pessoas && resultado.pessoas?.tipo && !dados.tipos.includes(resultado.pessoas.tipo)) novo.pessoas = null;
        novo.corrigida_pelo_operador = true;
        resultado = novo;
    }
    return resultado;
}

/** Refaz as previas ainda sem revisao humana (ignora as que nao podem ser refeitas). */
function regenerarVarias(db, cad, ids, opcoes) {
    const refeitas = [];
    for (const id of ids) {
        try { regenerarPrevia(db, cad, id, opcoes); refeitas.push(id); } catch (_) { /* revisada por pessoa ou fora de revisao */ }
    }
    return refeitas;
}

/**
 * Processa uma foto ja lida pelo OCR.
 *
 * @param {object} db
 * @param {object} cad
 * @param {object} entrada
 * @param {string} entrada.arquivo — nome do arquivo da foto (identidade da midia)
 * @param {string} entrada.sha256 — hash do arquivo
 * @param {object} entrada.meta — metadados gravados pelo coletor
 * @param {object|null} entrada.brutoAzure — resposta bruta do Azure (null se a leitura falhou)
 * @param {string} [entrada.erroLeitura]
 * @param {object} [entrada.regras]
 * @returns {{midiaId:number, repetida:boolean, despesas:number[]}}
 */
/**
 * Nota atribuida por mensagem ("notas a seguir sao do Everson"): o contexto e
 * o do grupo da pessoa atribuida, e a nota avisa quem atribuiu.
 */
function ajustarAtribuicao(db, cad, identificacao, ctx, momento) {
    if (identificacao?.origem !== "atribuida_por_mensagem") return ctx;
    const daPessoa = contexto.contextoDaPessoa(db, cad, identificacao.pessoa.id, momento);
    if (!daPessoa) return ctx;
    // Cabecalho ("Despesas do dia 25/10 / Cartao / Centro de custo") encaminhado
    // DEPOIS da mensagem de atribuicao e da pessoa atribuida: ele vale. O que quem
    // mandou disse antes (as coisas dele) nao vale para a pessoa.
    const desde = identificacao.atribuicao?.desde || "";
    const depois = (quando) => Boolean(quando && desde && String(quando) >= String(desde));
    return {
        ...daPessoa,
        lote: depois(ctx.lote?.criado_em) ? ctx.lote : daPessoa.lote,
        projeto: depois(ctx.projeto?.desde) ? ctx.projeto : daPessoa.projeto,
    };
}
function avisoAtribuicao(cad, identificacao) {
    if (identificacao?.origem !== "atribuida_por_mensagem") return null;
    const a = identificacao.atribuicao || {};
    const nome = (id) => (cad.pessoas || []).find((p) => p.id === id)?.nome || id || "?";
    if (a.origem === "central") return `Nota atribuída a ${identificacao.pessoa.nome} por ${a.por || "?"} na Central (chegou como "Não identificado" ou de outra pessoa).`;
    const quando = a.desde ? new Date(a.desde).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
    return `Nota do ${identificacao.pessoa.nome}: enviada por ${nome(a.enviada_por || identificacao.enviada_por || a.por)} depois da mensagem "notas a seguir" de ${nome(a.por)}${quando ? ` (${quando})` : ""}.`;
}
function comAvisoAtribuicao(previa, cad, identificacao) {
    const aviso = avisoAtribuicao(cad, identificacao);
    if (aviso) previa.avisos = [aviso, ...(previa.avisos || [])];
    // "Notas dos dias 18 a 22 sao do Everson": nota de outro dia vem para conferir.
    const dias = identificacao?.atribuicao?.dias;
    const data = previa.campos?.data_competencia?.valor;
    if (aviso && dias && data && !dataNosDias(data, dias)) {
        const anoDosDias = (dias.dias?.[0] || dias.de || dias.ate || "").slice(0, 4);
        // Ano diferente (ex.: leitura deu 2020 em vez de 2026): mostra o ano, senao fica "26/10 fora de 26/10".
        const br = `${data.slice(8, 10)}/${data.slice(5, 7)}${anoDosDias && data.slice(0, 4) !== anoDosDias ? `/${data.slice(0, 4)} (ano diferente: confira o ano)` : ""}`;
        previa.pendencias = [...(previa.pendencias || []), `Nota de ${br}, fora dos dias da mensagem que mandou as notas para ${identificacao.pessoa.nome} (${textoDosDias(dias)}). Confira se ela é mesmo de ${identificacao.pessoa.nome}.`];
        previa.estado = "AGUARDANDO_REVISAO";
    }
    return previa;
}

/** Diz de onde veio o que o bloco completou (nomes, "5 pessoas" depois da foto, escrito na nota). */
function comAvisosDoBloco(previa, legenda) {
    const avisos = legenda?.avisos_do_bloco || [];
    if (avisos.length) previa.avisos = [...(previa.avisos || []), ...avisos];
    return previa;
}

const MOTIVO_SEM_NOTA = "descartada automaticamente: a foto não é nota (sem valor, data, CNPJ, itens nem chave fiscal)";

/**
 * A leitura nao achou NADA de comprovante (nem valor, nem data, nem CNPJ, nem
 * itens, nem chave fiscal) e a legenda nao declara valor: nao e nota. So vale
 * para os operadores listados em regras.json -> descartar_fotos_sem_nota.operadores.
 */
function descartarFotoSemNota(regras, pessoaId, ocr = {}, legenda = {}) {
    const operadores = (regras?.descartar_fotos_sem_nota?.operadores || []).map((p) => String(p).toLowerCase());
    if (!pessoaId || !operadores.includes(String(pessoaId).toLowerCase())) return false;
    if (legenda?.valor_declarado) return false;
    return ocr.valor == null && !ocr.data && !ocr.cnpj && !(ocr.itens || []).length
        && !ocr.chave_fiscal && !ocr.chave_fiscal_prefixo;
}

function processarFoto(db, cad, { arquivo, sha256, meta = {}, brutoAzure = null, modelId = "prebuilt-receipt", erroLeitura = null, regras = {}, hoje = new Date(), obterHabitos = null }) {
    const existente = db.prepare("SELECT id FROM midias WHERE arquivo = ?").get(String(arquivo));
    if (existente) {
        const despesas = db.prepare("SELECT id FROM despesas WHERE midia_id = ?").all(existente.id).map((linha) => linha.id);
        return { midiaId: existente.id, repetida: false, ja_processada: true, despesas };
    }

    const grupoId = String(meta.id_grupo || "manual");
    const remetenteId = String(meta.remetente || "desconhecido");
    const momento = momentoDaMeta(meta);
    const registro = contexto.registrarMensagem(db, cad, {
        grupoId, mensagemId: String(meta.id_mensagem || `arquivo:${arquivo}`), remetenteId,
        remetenteNome: meta.remetente_nome || null, enviadaEm: momento, texto: meta.legenda || "", temMidia: true,
    });
    const ctx = ajustarAtribuicao(db, cad, registro.pessoa, contexto.contextoPara(db, cad, { grupoId, remetenteId, momento }), momento);

    return transacao(db, () => {
        // A mesma imagem (byte a byte) ja chegou antes: nenhuma despesa nova.
        const anterior = db.prepare("SELECT id FROM midias WHERE sha256 = ? ORDER BY id LIMIT 1").get(String(sha256));
        const { lastInsertRowid } = db.prepare(`
            INSERT INTO midias (sha256, arquivo, grupo_id, remetente_id, mensagem_id, recebida_em, legenda, lote_id,
                repete_midia_id, registrada_em)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            String(sha256), String(arquivo), grupoId, remetenteId, meta.id_mensagem || null, momento,
            meta.legenda || null, ctx.lote?.id || null, anterior?.id || null, agora());
        const midiaId = Number(lastInsertRowid);
        if (anterior) return { midiaId, repetida: true, repete_midia_id: anterior.id, despesas: [] };

        const legenda = aplicarCorrecoes(db, cad, legendaInterpretada(registro, meta.legenda),
            { grupoId, mensagemId: meta.id_mensagem, remetenteId, pessoa: registro.pessoa?.pessoa });
        const politica = (texto) => contexto.politicaCartao(db, texto ? contexto.chaveProjeto(cad, texto).chave : null, momento);
        const politicaVigente = politica(legenda.projeto_texto || ctx.projeto?.texto);
        // obterHabitos: a medicao passa os habitos de OUTRO banco (sem a propria nota).
        const habitos = obterHabitos ? obterHabitos(registro.pessoa?.pessoa?.id) : habitosDoOperador(db, registro.pessoa?.pessoa?.id);
        // Bloco do dia: textos mandados depois da foto ("5 pessoas", "Qtd 5 almoço" no fim do dia).
        const complementos = bloco.complementosDaFoto(db, cad, { grupoId, remetenteId, momento, pessoa: registro.pessoa?.pessoa });
        const base = { legenda, contexto: bloco.contextoComBloco(ctx, complementos), politica: politicaVigente, identificacao: registro.pessoa, cad, regras, hoje, habitos,
            pessoasRecentes: consultaPessoas(db, { pessoaId: registro.pessoa?.pessoa?.id, remetenteId }), ...doOperador(db, registro.pessoa?.pessoa?.id) };
        const legendaDaNota = (ocr) => bloco.completarLegenda(cad, legenda, { manuscrito: ocr?.texto_manuscrito || null, direto: complementos.direto, pessoa: registro.pessoa?.pessoa });

        if (!brutoAzure) {
            const legendaCompleta = legendaDaNota(null);
            const previa = comAvisoAtribuicao(comAvisosDoBloco(montarPrevia({ ...base, legenda: legendaCompleta, ocr: { erro_leitura: erroLeitura } }), legendaCompleta), cad, registro.pessoa);
            previa.pendencias.unshift(`Leitura automática falhou${erroLeitura ? `: ${erroLeitura}` : ""}. Leia a imagem manualmente.`);
            const id = inserirDespesa(db, { midiaId, mensagemRef: registro.mensagemRef, loteId: ctx.lote?.id, previa, estado: "AGUARDANDO_REVISAO" });
            return { midiaId, repetida: false, despesas: [id] };
        }

        const documentos = dividirDocumentos(brutoAzure, modelId);
        const idPorIndice = new Map();
        const despesas = [];
        // Principais primeiro, para os complementares apontarem para eles.
        for (const documento of [...documentos].sort((a, b) => (a.papel === "PRINCIPAL" ? -1 : 1) - (b.papel === "PRINCIPAL" ? -1 : 1))) {
            const chave = chaveNfce(documento.ocr);
            const digital = impressaoDigital(documento.ocr);
            const { lastInsertRowid: documentoId } = db.prepare(`
                INSERT INTO documentos (midia_id, indice, ocr, chave_nfce, impressao_digital, papel, principal_id, criado_em)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
                midiaId, documento.indice, json(documento.ocr), chave, digital, documento.papel,
                documento.principal_indice != null ? idPorIndice.get(documento.principal_indice) ?? null : null, agora());
            idPorIndice.set(documento.indice, Number(documentoId));
            if (documento.papel !== "PRINCIPAL") continue;

            const legendaCompleta = legendaDaNota(documento.ocr);
            const previa = comAvisoAtribuicao(comAvisosDoBloco(montarPrevia({ ...base, legenda: legendaCompleta, ocr: documento.ocr }), legendaCompleta), cad, registro.pessoa);

            // Mesma nota fiscal (chave NFC-e) ja registrada em outra foto: nao gera despesa nova.
            const mesmaNota = chave ? db.prepare(`
                SELECT d.id AS despesa_id FROM documentos doc JOIN despesas d ON d.documento_id = doc.id
                WHERE doc.chave_nfce = ? AND doc.midia_id <> ? AND d.estado <> 'BLOQUEADO_DUPLICADO' ORDER BY d.id LIMIT 1`).get(chave, midiaId) : null;
            if (mesmaNota) {
                previa.pendencias = [`Mesma nota fiscal (chave NFC-e) já registrada na despesa #${mesmaNota.despesa_id}.`];
                despesas.push(inserirDespesa(db, { documentoId: Number(documentoId), midiaId, mensagemRef: registro.mensagemRef,
                    loteId: ctx.lote?.id, previa, duplicadaDe: mesmaNota.despesa_id, estado: "BLOQUEADO_DUPLICADO" }));
                continue;
            }

            // Mesmo emissor, data, valor e hora em outra foto: so suspeita, vai para revisao.
            const parecida = digital ? db.prepare(`
                SELECT d.id AS despesa_id FROM documentos doc JOIN despesas d ON d.documento_id = doc.id
                WHERE doc.impressao_digital = ? AND doc.midia_id <> ? ORDER BY d.id LIMIT 1`).get(digital, midiaId) : null;
            if (parecida) {
                previa.pendencias.push(`Possível duplicidade com a despesa #${parecida.despesa_id} (mesmo emissor, data, valor e hora). Confirme se são compras diferentes.`);
                previa.estado = "AGUARDANDO_REVISAO";
            }
            // Operador marcado em regras.json (descartar_fotos_sem_nota): foto sem
            // nada de nota (print, foto de ambiente...) ja cai descartada.
            if (!parecida && descartarFotoSemNota(regras, registro.pessoa?.pessoa?.id, documento.ocr, legenda)) {
                const id = inserirDespesa(db, { documentoId: Number(documentoId), midiaId, mensagemRef: registro.mensagemRef,
                    loteId: ctx.lote?.id, previa, estado: "DESCARTADO" });
                registrarHistorico(db, id, "DESCARTADO", "DESCARTADO", MOTIVO_SEM_NOTA);
                despesas.push(id);
                continue;
            }
            despesas.push(inserirDespesa(db, { documentoId: Number(documentoId), midiaId, mensagemRef: registro.mensagemRef,
                loteId: ctx.lote?.id, previa, duplicadaDe: parecida?.despesa_id || null }));
        }
        return { midiaId, repetida: false, despesas, documentos: documentos.length };
    });
}

/**
 * Registra uma mensagem de texto do grupo. Quando ela informa uma despesa SEM
 * comprovante ("perdi a notinha"), ja cria a despesa pendente de revisao.
 */
function processarMensagemTexto(db, cad, msg, { regras = {}, hoje = new Date() } = {}) {
    const registro = contexto.registrarMensagem(db, cad, { ...msg, temMidia: false });
    const dados = registro.interpretacao?.dados || {};
    const intencao = registro.interpretacao?.intencao;
    if (registro.nova && intencao === INTENCOES.ORIENTACAO_GERENCIA) {
        // Vale tambem para as notas do periodo que ja chegaram.
        const ids = db.prepare(`
            SELECT d.id FROM despesas d JOIN mensagens m ON m.id = d.mensagem_ref
            WHERE m.grupo_id = ? AND d.estado IN ('AGUARDANDO_REVISAO', 'CLASSIFICADO')`).all(String(msg.grupoId)).map((linha) => linha.id);
        return { ...registro, despesa: null, refeitas: regenerarVarias(db, cad, ids, { regras, hoje }) };
    }
    if (registro.nova && intencao === INTENCOES.CORRECAO_DESPESA && msg.citadoId) {
        const ids = db.prepare(`
            SELECT d.id FROM despesas d JOIN midias md ON md.id = d.midia_id
            WHERE md.grupo_id = ? AND md.mensagem_id = ? AND md.remetente_id = ?`).all(String(msg.grupoId), String(msg.citadoId), String(msg.remetenteId))
            .map((linha) => linha.id);
        return { ...registro, despesa: null, refeitas: regenerarVarias(db, cad, ids, { regras, hoje }) };
    }
    // "5 pessoas", "Qtd 5 almoço", "Gustavo/Everson" mandados DEPOIS das fotos do dia:
    // refaz as notas em revisao desse bloco para elas lerem a informacao nova.
    const informaNotas = registro.nova && !dados.sem_comprovante && bloco.temAlgoUtil(dados)
        && ![INTENCOES.INICIO_LOTE_DIARIO, INTENCOES.ATRIBUICAO_OPERADOR, INTENCOES.DEFINICAO_CARTAO_POR_PROJETO].includes(intencao);
    if (informaNotas) {
        const ids = bloco.notasDoBloco(db, { grupoId: msg.grupoId, remetenteId: msg.remetenteId, momento: msg.enviadaEm || Date.now() });
        if (ids.length) return { ...registro, despesa: null, refeitas: regenerarVarias(db, cad, ids, { regras, hoje }) };
    }
    if (!registro.nova || intencao !== INTENCOES.INFORMACAO_DESPESA || !dados.sem_comprovante) {
        return { ...registro, despesa: null };
    }
    const ctx = contexto.contextoPara(db, cad, { grupoId: msg.grupoId, remetenteId: msg.remetenteId, momento: msg.enviadaEm });
    const legenda = { ...dados, texto: msg.texto || "" };
    const projetoTexto = legenda.projeto_texto || ctx.projeto?.texto;
    const politica = contexto.politicaCartao(db, projetoTexto ? contexto.chaveProjeto(cad, projetoTexto).chave : null, msg.enviadaEm);
    const previa = montarPrevia({ ocr: null, legenda, contexto: ctx, politica, identificacao: registro.pessoa, cad, regras, hoje,
        habitos: habitosDoOperador(db, registro.pessoa?.pessoa?.id), ...doOperador(db, registro.pessoa?.pessoa?.id) });
    const id = transacao(db, () => inserirDespesa(db, { mensagemRef: registro.mensagemRef, loteId: ctx.lote?.id, previa, estado: "AGUARDANDO_REVISAO" }));
    return { ...registro, despesa: id };
}

/** Despesa completa para exibir/auditar (campos ja desserializados). */
function lerDespesa(db, id) {
    const linha = db.prepare("SELECT * FROM despesas WHERE id = ?").get(id);
    if (!linha) return null;
    return {
        ...linha,
        campos: lerJson(linha.campos, {}),
        campos_originais: lerJson(linha.campos_originais, null),
        pendencias: lerJson(linha.pendencias, []),
        avisos: lerJson(linha.avisos, []),
        comentario_ia_anexos: lerJson(linha.comentario_ia_anexos, []),
    };
}

const ESTADOS_REGERAVEIS = ["AGUARDANDO_REVISAO", "CLASSIFICADO"];

/**
 * Gera de novo a previa de uma despesa com os cadastros ATUAIS (ex.: depois de
 * vincular o remetente ou confirmar um projeto). Usa a leitura ja guardada:
 * nao chama o Azure de novo. Despesa com correcao humana nao e regerada, para
 * nao apagar o trabalho de quem revisou.
 */
function regenerarPrevia(db, cad, despesaId, { regras = {}, hoje = new Date() } = {}) {
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) throw new Error(`Despesa #${despesaId} não encontrada.`);
    if (!ESTADOS_REGERAVEIS.includes(despesa.estado)) throw new Error(`Despesa #${despesaId} está ${despesa.estado}; só prévias em revisão podem ser regeradas.`);
    if (db.prepare("SELECT 1 FROM correcoes WHERE despesa_id = ? LIMIT 1").get(despesaId)) {
        throw new Error(`Despesa #${despesaId} já tem correções humanas; não será regerada.`);
    }
    if (despesa.campos?.copia_de) throw new Error(`Despesa #${despesaId} é cópia da #${despesa.campos.copia_de.valor}; não é regerada.`);
    const mensagem = despesa.mensagem_ref ? db.prepare("SELECT * FROM mensagens WHERE id = ?").get(despesa.mensagem_ref) : null;
    if (!mensagem) throw new Error(`Despesa #${despesaId} sem mensagem de origem.`);
    const midia = despesa.midia_id ? db.prepare("SELECT * FROM midias WHERE id = ?").get(despesa.midia_id) : null;
    const documento = despesa.documento_id ? db.prepare("SELECT * FROM documentos WHERE id = ?").get(despesa.documento_id) : null;
    const momento = midia?.recebida_em || mensagem.enviada_em;

    const identificacao = contexto.identificacaoDaMensagem(db, cad, mensagem);
    const quemMandou = identificacao.origem === "atribuida_por_mensagem" ? contexto.identificar(db, cad, mensagem.remetente_id, mensagem.remetente_nome) : identificacao;
    const interpretacao = interpretar(cad, { texto: mensagem.texto || "", temMidia: Boolean(midia), pessoa: quemMandou.pessoa,
        nomeRemetente: mensagem.remetente_nome, referencia: mensagem.enviada_em });
    const legenda = aplicarCorrecoes(db, cad, { ...(interpretacao.dados || {}), texto: mensagem.texto || "" },
        { grupoId: mensagem.grupo_id, mensagemId: midia?.mensagem_id, remetenteId: mensagem.remetente_id, pessoa: identificacao.pessoa });
    const ctx = ajustarAtribuicao(db, cad, identificacao, contexto.contextoPara(db, cad, { grupoId: mensagem.grupo_id, remetenteId: mensagem.remetente_id, momento }), momento);
    const projetoTexto = legenda.projeto_texto || ctx.projeto?.texto;
    const politica = contexto.politicaCartao(db, projetoTexto ? contexto.chaveProjeto(cad, projetoTexto, identificacao.pessoa).chave : null, momento);
    const leituraFalhou = Boolean(midia) && !documento;
    const ocr = documento ? lerJson(documento.ocr, {}) : leituraFalhou ? { erro_leitura: true } : null;
    // Letra de mao: notas de antes desta versao nao tinham guardado; vem da resposta bruta.
    const manuscrito = documento ? (ocr.texto_manuscrito !== undefined ? ocr.texto_manuscrito : bloco.manuscritoGuardado(midia?.arquivo, documento.indice)) : null;
    const complementos = midia ? bloco.complementosDaFoto(db, cad, { grupoId: mensagem.grupo_id, remetenteId: mensagem.remetente_id, momento, pessoa: quemMandou.pessoa })
        : { direto: [], tipados: [], geral: null };
    const legendaCompleta = bloco.completarLegenda(cad, legenda, { manuscrito, direto: complementos.direto, pessoa: quemMandou.pessoa });

    const previa = montarPrevia({ ocr, legenda: legendaCompleta, contexto: bloco.contextoComBloco(ctx, complementos), politica, identificacao, cad, regras, hoje,
        pessoasRecentes: consultaPessoas(db, { pessoaId: identificacao.pessoa?.id, remetenteId: mensagem.remetente_id, excluir: [despesaId] }),
        // A propria nota nunca entra no costume do operador (na medicao ela ja esta aprovada).
        habitos: habitosDoOperador(db, identificacao.pessoa?.id, { excluirDespesas: [despesaId] }), ...doOperador(db, identificacao.pessoa?.id, [despesaId]) });
    comAvisosDoBloco(previa, legendaCompleta);
    comAvisoAtribuicao(previa, cad, identificacao);
    if (leituraFalhou) previa.pendencias.unshift("Leitura automática falhou. Leia a imagem manualmente.");
    if (despesa.duplicada_de) previa.pendencias.push(`Possível duplicidade com a despesa #${despesa.duplicada_de} (mesmo emissor, data, valor e hora). Confirme se são compras diferentes.`);
    const estado = previa.pendencias.length ? "AGUARDANDO_REVISAO" : "CLASSIFICADO";

    transacao(db, () => {
        db.prepare(`UPDATE despesas SET campos = ?, campos_originais = ?, pendencias = ?, avisos = ?, estado = ?, atualizado_em = ?
            WHERE id = ?`).run(json(previa.campos), json(previa.campos), json(previa.pendencias), json(previa.avisos), estado, agora(), despesaId);
        registrarHistorico(db, despesaId, despesa.estado, estado, "previa_regerada_com_cadastros_atuais");
    });
    return lerDespesa(db, despesaId);
}

module.exports = { processarFoto, processarMensagemTexto, lerDespesa, regenerarPrevia, registrarHistorico, momentoDaMeta, ESTADOS_REGERAVEIS };
