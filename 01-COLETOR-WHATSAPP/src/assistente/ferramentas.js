"use strict";

// =============================================================================
// FERRAMENTAS DO ASSISTENTE DA CENTRAL
// =============================================================================
//
// O assistente (Claude, pela assinatura da empresa) NAO le o banco direto:
// pede dados por estas ferramentas, com regras fixas. Assim ele so ve o que a
// ferramenta devolve e nunca ve telefone.
//
// Cada ferramenta: { nome, descricao, esquema (JSON Schema), grava, executar }.
// `grava: true` = NAO executa na hora: vira proposta que so roda com o
// Confirmar de uma pessoa autorizada na tela.
// =============================================================================

const fs = require("fs");
const path = require("path");
const { lerJson, agora, json } = require("../central/banco");
const cadastros = require("../central/cadastros");
const { normalizar, contemTermo } = require("../central/texto");

const RAIZ = path.resolve(__dirname, "..", "..");
const LIMITE_LINHAS = 60;
const ESTADOS_VALIDOS = ["AGUARDANDO_REVISAO", "CLASSIFICADO", "APROVADO"];

const hojeIso = () => new Date().toISOString().slice(0, 10);
const dataBr = (iso) => (iso ? String(iso).slice(0, 10).split("-").reverse().join("/") : null);
const centavos = (valor) => Math.round(Number(valor || 0) * 100) / 100;

/** Despesas da Central em forma simples (sem telefone, sem caminho de arquivo). */
function despesasCentral(db, { incluirDescartadas = false } = {}) {
    const linhas = db.prepare(`
        SELECT d.id, d.estado, d.campos, d.pendencias, d.criado_em, m.remetente_nome, m.pessoa_id, m.grupo_id
        FROM despesas d LEFT JOIN mensagens m ON m.id = d.mensagem_ref`).all();
    return linhas.filter((linha) => incluirDescartadas || ESTADOS_VALIDOS.includes(linha.estado)).map((linha) => {
        const campos = lerJson(linha.campos, {});
        return {
            id: linha.id, estado: linha.estado,
            operador: campos.remetente?.valor || linha.remetente_nome || "Não identificado", pessoa_id: linha.pessoa_id || null,
            data: campos.data_competencia?.valor || String(linha.criado_em || "").slice(0, 10), valor: Number(campos.valor?.valor) || 0,
            tipo: campos.tipo?.valor || null, fornecedor: campos.fornecedor?.valor || null, categoria: campos.categoria?.nome || null,
            centro: campos.centro_custo?.nome || campos.centro_custo?.texto_informado || null, pagamento: campos.pagamento?.cartao || campos.pagamento?.forma || null,
            descricao: campos.descricao?.valor || null, pessoas: campos.pessoas?.valor ?? null,
            pendencias: lerJson(linha.pendencias, []).length, privado: !String(linha.grupo_id || "").endsWith("@g.us"),
        };
    });
}

function lancamentosPlanilha() {
    const dados = lerJson(fs.existsSync(arquivoLancamentos()) ? fs.readFileSync(arquivoLancamentos(), "utf8") : null, null);
    return { fonte: dados?.fonte || null, gerado_em: dados?.gerado_em || null, lancamentos: dados?.lancamentos || [] };
}
const arquivoLancamentos = () => path.join(RAIZ, "dados", "aprendizado", "lancamentos-conta-azul.json");

function filtrarPeriodo(lista, de, ate) {
    return lista.filter((item) => item.data && (!de || item.data >= de) && (!ate || item.data <= ate));
}

function agrupar(lista, chave) {
    const grupos = new Map();
    for (const item of lista) {
        const nome = (chave === "mes" ? String(item.data || "").slice(0, 7) : item[chave]) || "(não informado)";
        const atual = grupos.get(nome) || { grupo: nome, quantidade: 0, total: 0 };
        atual.quantidade += 1;
        atual.total += Math.abs(item.valor);
        grupos.set(nome, atual);
    }
    return [...grupos.values()].map((g) => ({ ...g, total: centavos(g.total), media: centavos(g.total / g.quantidade) }))
        .sort((a, b) => b.total - a.total);
}

// ---------------------------------------------------------------------------

function relatorioGastos(ctx, { de, ate, agrupar_por = "operador", fonte = "central", operador, centro, categoria } = {}) {
    const inicio = de || `${hojeIso().slice(0, 7)}-01`;
    const fim = ate || hojeIso();
    let lista;
    let origem;
    if (fonte === "planilha") {
        const planilha = lancamentosPlanilha();
        if (!planilha.lancamentos.length) throw new Error("Planilha do Conta Azul ainda não importada (atalho 14).");
        lista = planilha.lancamentos.map((item) => ({ ...item, operador: item.referencia || null }));
        origem = `planilha do Conta Azul (${planilha.fonte}, exportada em ${dataBr(planilha.gerado_em)})`;
    } else {
        lista = despesasCentral(ctx.db);
        origem = "notas da Central (coletadas do WhatsApp desde 11/10/2026; inclui as ainda em revisão)";
    }
    lista = filtrarPeriodo(lista, inicio, fim)
        .filter((item) => !operador || contemTermo(item.operador || "", operador))
        .filter((item) => !centro || contemTermo(item.centro || "", centro))
        .filter((item) => !categoria || contemTermo(item.categoria || "", categoria));
    const total = centavos(lista.reduce((soma, item) => soma + Math.abs(item.valor), 0));
    const chave = { operador: "operador", centro: "centro", categoria: "categoria", tipo: "tipo", fornecedor: "fornecedor", dia: "data", mes: "mes" }[agrupar_por] || "operador";
    return {
        fonte: origem, periodo: { de: inicio, ate: fim }, quantidade: lista.length, total,
        media_por_lancamento: lista.length ? centavos(total / lista.length) : 0,
        grupos: agrupar(lista, chave).slice(0, LIMITE_LINHAS),
        observacao: fonte === "planilha" ? "Na planilha, 'operador' é o código de referência (ex.: RESP. VITOR), nem sempre preenchido." : undefined,
    };
}

function ultimoEnvioPorOperador(ctx) {
    const nomes = new Map(ctx.cad.pessoas.map((pessoa) => [pessoa.id, pessoa.nome]));
    const linhas = ctx.db.prepare(`
        SELECT COALESCE(pessoa_id, remetente_nome, remetente_id) AS quem, pessoa_id, MAX(enviada_em) AS ultima,
            SUM(CASE WHEN tem_midia = 1 THEN 1 ELSE 0 END) AS fotos,
            SUM(CASE WHEN tem_midia = 1 AND enviada_em >= ? THEN 1 ELSE 0 END) AS fotos_7_dias
        FROM mensagens GROUP BY quem ORDER BY ultima DESC`).all(new Date(Date.now() - 7 * 86400000).toISOString());
    const hoje = Date.now();
    return linhas.filter((linha) => linha.fotos > 0).map((linha) => ({
        operador: nomes.get(linha.pessoa_id) || (String(linha.quem).includes("@") ? "Não identificado" : linha.quem),
        ultimo_envio: linha.ultima, dias_sem_enviar: Math.floor((hoje - Date.parse(linha.ultima)) / 86400000),
        fotos_total: linha.fotos, fotos_ultimos_7_dias: linha.fotos_7_dias,
    }));
}

function buscarDespesas(ctx, { operador, estado, de, ate, tipo, centro, texto, valor_min, valor_max, limite = 30 } = {}) {
    const estados = { revisar: "AGUARDANDO_REVISAO", classificadas: "CLASSIFICADO", aprovadas: "APROVADO", descartadas: "DESCARTADO" };
    const alvoEstado = estado ? (estados[String(estado).toLowerCase()] || String(estado).toUpperCase()) : null;
    const lista = despesasCentral(ctx.db, { incluirDescartadas: alvoEstado === "DESCARTADO" })
        .filter((item) => !alvoEstado || item.estado === alvoEstado)
        .filter((item) => (!de || item.data >= de) && (!ate || item.data <= ate))
        .filter((item) => !operador || contemTermo(item.operador || "", operador))
        .filter((item) => !tipo || normalizar(item.tipo || "") === normalizar(tipo))
        .filter((item) => !centro || contemTermo(item.centro || "", centro))
        .filter((item) => !texto || contemTermo([item.fornecedor, item.descricao, item.categoria, item.centro].join(" "), texto))
        .filter((item) => (valor_min == null || Math.abs(item.valor) >= valor_min) && (valor_max == null || Math.abs(item.valor) <= valor_max))
        .sort((a, b) => String(b.data).localeCompare(String(a.data)));
    return { encontradas: lista.length, despesas: lista.slice(0, Math.min(Number(limite) || 30, LIMITE_LINHAS)) };
}

function detalharDespesa(ctx, { id } = {}) {
    const linha = ctx.db.prepare("SELECT * FROM despesas WHERE id = ?").get(Number(id));
    if (!linha) throw new Error(`Despesa #${id} não existe.`);
    const campos = lerJson(linha.campos, {});
    const mensagem = linha.mensagem_ref ? ctx.db.prepare("SELECT remetente_nome, enviada_em, texto FROM mensagens WHERE id = ?").get(linha.mensagem_ref) : null;
    const correcoes = ctx.db.prepare("SELECT campo, valor_anterior, valor_novo, tipo_erro, observacao, autor, em FROM correcoes WHERE despesa_id = ? ORDER BY id").all(linha.id);
    const resumo = Object.fromEntries(Object.entries(campos).map(([chave, valor]) => [chave, valor && typeof valor === "object"
        ? Object.fromEntries(Object.entries(valor).filter(([k]) => ["valor", "nome", "origem", "cartao", "forma", "texto_informado", "status", "sugestao", "litros", "odometro", "placa"].includes(k)))
        : valor]));
    return {
        id: linha.id, estado: linha.estado, campos: resumo, pendencias: lerJson(linha.pendencias, []), avisos: lerJson(linha.avisos, []),
        comentario_para_ia: linha.comentario_ia || null,
        comentario_para_ia_anexos: lerJson(linha.comentario_ia_anexos, []).map((a) => a.nome),
        mensagem_do_operador: mensagem ? { quem: mensagem.remetente_nome, quando: mensagem.enviada_em, texto: mensagem.texto } : null,
        correcoes,
    };
}

function consultarDrive(ctx, { operador, ano, mes } = {}) {
    const config = lerJson(fs.existsSync(path.join(RAIZ, "config.json")) ? fs.readFileSync(path.join(RAIZ, "config.json"), "utf8") : null, {});
    const drive = config.arquivo_drive || {};
    if (!drive.raiz) throw new Error("Pasta do Drive não configurada (config.json, arquivo_drive.raiz).");
    const anoAlvo = String(ano || new Date().getFullYear());
    const base = path.join(drive.raiz, anoAlvo, String(drive.modelo_pasta_ano || "Despesas de Campo {ano}").replace("{ano}", anoAlvo));
    if (!fs.existsSync(base)) return { pasta: `${anoAlvo}/${path.basename(base)}`, existe: false, aviso: "Pasta não encontrada (o Google Drive está sincronizado neste PC?)." };
    const pastas = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    const arquivos = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && !/^desktop\.ini$/i.test(e.name)).length;
    const operadores = pastas(base).filter((nome) => !operador || contemTermo(nome, operador));
    const mesAlvo = mes ? `${String(mes).padStart(2, "0")}.${anoAlvo.slice(2)}` : null;
    const resultado = operadores.map((nome) => {
        const meses = pastas(path.join(base, nome)).filter((m) => !mesAlvo || m === mesAlvo).map((m) => {
            const dias = pastas(path.join(base, nome, m));
            const porDia = dias.map((d) => ({ dia: d, comprovantes: arquivos(path.join(base, nome, m, d)) }));
            return { mes: m, dias_com_comprovante: porDia.filter((d) => d.comprovantes).length, comprovantes: porDia.reduce((s, d) => s + d.comprovantes, 0),
                ultimo_dia: porDia.filter((d) => d.comprovantes).map((d) => d.dia).sort((a, b) => a.split(".").reverse().join("").localeCompare(b.split(".").reverse().join(""))).pop() || null };
        });
        return { operador: nome, meses };
    });
    return { pasta: `${anoAlvo}/${path.basename(base)}`, operadores: resultado };
}

async function situacaoDoSistema(ctx) {
    const resultado = {};
    try {
        const resposta = await fetch("http://127.0.0.1:3211/api/status", { signal: AbortSignal.timeout(4000) });
        const status = await resposta.json();
        resultado.whatsapp = { status: status.whatsapp?.status, conectado_desde: status.whatsapp?.conectado_desde,
            grupos_monitorados: status.grupos?.grupos_permitidos?.length || 0, contatos_no_privado: status.grupos?.contatos_permitidos?.length || 0 };
    } catch (_) { resultado.whatsapp = { status: "coleta fora do ar" }; }
    try { resultado.azure = JSON.parse(fs.readFileSync(path.join(RAIZ, "dados", "azure-uso.json"), "utf8")); } catch (_) { resultado.azure = null; }
    const backups = path.join(RAIZ, "dados", "backups");
    resultado.ultimo_backup = fs.existsSync(backups) ? fs.readdirSync(backups).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort().pop() || null : null;
    const contagem = ctx.db.prepare("SELECT estado, COUNT(*) AS n FROM despesas GROUP BY estado").all();
    resultado.notas = Object.fromEntries(contagem.map((linha) => [linha.estado, linha.n]));
    try {
        const log = fs.readFileSync(path.join(RAIZ, "dados", "logs", "whatsapp-conexao.log"), "utf8").trim().split(/\r?\n/).slice(-5);
        resultado.ultimos_eventos_whatsapp = log.map((linha) => linha.slice(0, 160));
    } catch (_) { /* sem log */ }
    resultado.conta_azul = "Conectado à conta de TESTE do Conta Azul. Lançamento real desligado (fase de testes).";
    return resultado;
}

function maturidadeDaIa() {
    const arquivo = path.join(RAIZ, "dados", "aprendizado", "medicao-aprovadas.json");
    if (!fs.existsSync(arquivo)) return { aviso: "Ainda não medida (atalho 14)." };
    const medicao = JSON.parse(fs.readFileSync(arquivo, "utf8"));
    return { medida_em: medicao.gerado_em, aprovadas: medicao.aprovadas, ...medicao.maturidade };
}

function consultarCadastros(ctx, { tipo = "centros", busca } = {}) {
    const filtro = (texto) => !busca || contemTermo(String(texto || ""), busca);
    const cad = ctx.cad;
    switch (tipo) {
        case "centros": return cadastros.projetosComId(cad).filter((p) => filtro([p.nome_oficial, p.centro_conta_azul, ...(p.apelidos || [])].join(" ")))
            .slice(0, LIMITE_LINHAS).map((p) => ({ projeto: p.nome_oficial, centro_conta_azul: cadastros.nomeCentro(p), ativo: p.ativo ?? null, cartao: p.cartao || null, ultimo_uso: p.ultimo_uso || null }));
        case "categorias": return cad.categorias.filter((c) => filtro([c.nome, c.nome_conta_azul].join(" "))).slice(0, LIMITE_LINHAS)
            .map((c) => ({ nome: c.nome_conta_azul || c.nome, interno: c.nome, tem_id: Boolean(c.id && !String(c.id).startsWith("PREENCHER")) }));
        case "fornecedores": return (cad.fornecedores.opcoes || []).filter(filtro).slice(0, LIMITE_LINHAS);
        case "cartoes": return cad.cartoes.map((c) => ({ codigo: c.codigo, rotulo: c.rotulo }));
        case "veiculos": return cad.veiculos.filter((v) => filtro([v.nome, v.placa].join(" "))).map((v) => ({ nome: v.nome, placa: v.placa, ativo: v.ativo ?? null }));
        case "pessoas": return cad.pessoas.filter((p) => filtro(p.nome)).map((p) => ({ nome: p.nome, papel: p.papel || null }));
        default: throw new Error("Tipo de cadastro desconhecido: use centros, categorias, fornecedores, cartoes, veiculos ou pessoas.");
    }
}

function registrarSugestao(ctx, { texto, tipo = "melhoria" } = {}) {
    const limpo = String(texto || "").trim();
    if (limpo.length < 5) throw new Error("Escreva a sugestão.");
    const { lastInsertRowid } = ctx.db.prepare("INSERT INTO assistente_sugestoes (pessoa, texto, tipo, conversa_id, em) VALUES (?, ?, ?, ?, ?)")
        .run(ctx.pessoa || "?", limpo.slice(0, 2000), String(tipo).slice(0, 30), ctx.conversaId || null, agora());
    return { registrada: true, id: Number(lastInsertRowid), mensagem: "Sugestão anotada para o Yan avaliar." };
}

/**
 * Corrige um ou mais campos de UMA nota especifica (ex.: o centro de custo que
 * o revisor disse estar errado). Igual ao botao "Salvar correcoes" da Central,
 * so que pedido pelo assistente.
 */
function corrigirDespesaConfirmado(ctx, { id, alteracoes } = {}) {
    const revisao = require("../central/revisao");
    const cadastrosMod = require("../central/cadastros");
    const lista = (Array.isArray(alteracoes) ? alteracoes : []).map((a) => ({ campo: a.campo, valor: a.valor, tipo_erro: a.tipo_erro || "CLASSIFICACAO", observacao: a.observacao }));
    if (!lista.length) throw new Error("Informe ao menos uma alteração (campo e valor).");
    const autor = ctx.pessoa || "assistente";
    const despesa = ctx.db.prepare("SELECT estado FROM despesas WHERE id = ?").get(Number(id));
    // Nota ja aprovada (pedido do Yan, 23/11/2026): corrige e continua aprovada, igual ao
    // botao "Editar" de Prontas para enviar. Ja lancada no Conta Azul oficial: nao mexe,
    // porque la nao mudaria junto.
    if (despesa?.estado === "APROVADO") {
        if (require("../central/envio-central").criarEnvioCentral().lancadaNaOficial(ctx.db, Number(id))) {
            throw new Error(`A nota #${id} já foi lançada no Conta Azul OFICIAL: corrigir aqui não muda nada lá. Corrija direto no Conta Azul.`);
        }
        revisao.corrigirAprovada(ctx.db, cadastrosMod.carregar(), Number(id), lista, autor);
        const depois = revisao.detalhar(ctx.db, Number(id));
        return { id: Number(id), estado: "APROVADO", continua_aprovada: true,
            alterado: Object.fromEntries(lista.map((a) => [a.campo, depois?.valores?.[a.campo] ?? a.valor])) };
    }
    return revisao.corrigir(ctx.db, cadastrosMod.carregar(), Number(id), lista, autor);
}

/**
 * Move notas para o Treino IA (fora da esteira e do envio, continuam servindo de
 * exemplo) ou de volta para a esteira. Igual ao botao da Central, com a mesma trava:
 * nota ja lancada no Conta Azul oficial nao vai (la ela continuaria existindo).
 */
function moverParaTreinoConfirmado(ctx, { id, ids, voltar = false } = {}) {
    const revisao = require("../central/revisao");
    const lista = [...new Set((Array.isArray(ids) && ids.length ? ids : [id]).map(Number).filter((n) => n > 0))];
    if (!lista.length) throw new Error("Informe a nota (#id).");
    const envio = require("../central/envio-central").criarEnvioCentral();
    const movidas = []; const falhas = [];
    for (const n of lista) {
        try {
            if (!voltar && envio.lancadaNaOficial(ctx.db, n)) throw new Error("já foi lançada no Conta Azul OFICIAL; mover para o Treino IA não apaga o lançamento de lá. Exclua lá primeiro, se for o caso.");
            revisao.moverParaTreino(ctx.db, n, !voltar, ctx.pessoa || "assistente");
            movidas.push(n);
        } catch (erro) { falhas.push({ id: n, erro: erro.message }); }
    }
    if (!movidas.length) throw new Error(falhas.map((f) => `#${f.id}: ${f.erro}`).join(" "));
    return { [voltar ? "voltaram_para_esteira" : "movidas_para_treino"]: movidas, falhas };
}

// ---------------------------------------------------------------------------
// Aprovar, descartar e reabrir notas pelo assistente (pedido do Yan, 08/12/2026).
// Mesmas regras dos botoes da Central; nota ja lancada no Conta Azul OFICIAL nao
// e descartada nem reaberta (la ela continuaria existindo). Para esse caso: a
// pessoa exclui o lancamento na tela do Conta Azul e o assistente usa
// liberar_lancamento_excluido, que CONFERE la que sumiu antes de soltar a nota.
// ---------------------------------------------------------------------------

const listaDeIds = ({ id, ids } = {}) => [...new Set((Array.isArray(ids) && ids.length ? ids : [id]).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
const textoIds = (p) => listaDeIds(p).map((n) => `#${n}`).join(", ");

function aprovarConfirmado(ctx, parametros = {}) {
    const lista = listaDeIds(parametros);
    if (!lista.length) throw new Error("Informe a nota (#id) ou as notas.");
    const r = require("../central/revisao").aprovarVarias(ctx.db, lista, ctx.pessoa || "assistente");
    if (!r.aprovadas.length) throw new Error(r.falhas.map((f) => `#${f.id}: ${f.erro}`).join(" "));
    return r;
}

function porNotaSemLancamentoOficial(ctx, parametros, acao, fazer) {
    const lista = listaDeIds(parametros);
    if (!lista.length) throw new Error("Informe a nota (#id) ou as notas.");
    const envio = require("../central/envio-central").criarEnvioCentral();
    const feitas = []; const falhas = [];
    for (const n of lista) {
        try {
            if (envio.lancadaNaOficial(ctx.db, n)) {
                throw new Error(`já está lançada no Conta Azul OFICIAL; ${acao} aqui não apaga o lançamento de lá. Exclua o lançamento na tela do Conta Azul e peça "liberar_lancamento_excluido" antes.`);
            }
            fazer(n);
            feitas.push(n);
        } catch (erro) { falhas.push({ id: n, erro: erro.message }); }
    }
    if (!feitas.length) throw new Error(falhas.map((f) => `#${f.id}: ${f.erro}`).join(" "));
    return { feitas, falhas };
}

function descartarConfirmado(ctx, parametros = {}) {
    const motivo = String(parametros.motivo || "").trim();
    if (!motivo) throw new Error("Informe o motivo do descarte (ex.: duplicada da #668, não é despesa).");
    const revisao = require("../central/revisao");
    const r = porNotaSemLancamentoOficial(ctx, parametros, "descartar", (n) => revisao.descartar(ctx.db, n, motivo, ctx.pessoa || "assistente"));
    return { descartadas: r.feitas, falhas: r.falhas, motivo };
}

function reabrirConfirmado(ctx, parametros = {}) {
    const motivo = String(parametros.motivo || "reaberta pelo assistente").trim();
    const revisao = require("../central/revisao");
    const r = porNotaSemLancamentoOficial(ctx, parametros, "reabrir", (n) => revisao.reabrir(ctx.db, n, motivo, ctx.pessoa || "assistente"));
    return { reabertas: r.feitas, falhas: r.falhas };
}

/**
 * A pessoa excluiu na tela do Conta Azul o lancamento OFICIAL de uma nota.
 * Confere na API que ele nao existe mais e so entao marca o envio como
 * substituido: a nota volta a poder ser descartada, reaberta ou enviada de novo.
 * Se o lancamento ainda existir la, nao mexe em nada (evita valor em dobro).
 */
async function liberarExcluidoConfirmado(ctx, { id } = {}) {
    const n = Number(id);
    const envioCentral = require("../central/envio-central").criarEnvioCentral();
    const empresa = envioCentral.empresaOficial();
    if (!empresa) throw new Error("A conta oficial não está configurada.");
    const envio = ctx.db.prepare(`SELECT id, evento_id FROM envios_conta_azul WHERE despesa_id = ? AND empresa_id = ?
        AND status IN ('ENVIADO', 'ENVIADO_INCOMPLETO', 'INCERTO', 'EM_ANDAMENTO') ORDER BY id DESC LIMIT 1`).get(n, empresa);
    if (!envio) throw new Error(`A nota #${n} não consta como lançada no Conta Azul oficial; não há nada para liberar.`);
    if (!envio.evento_id) throw new Error(`O envio da #${n} não guardou o ID do lançamento; confira e corrija pela tela da Central.`);
    const verificar = typeof ctx.parcelasDoLancamento === "function" ? ctx.parcelasDoLancamento : (evento) => {
        const contaAzul = require("../conta-azul");
        return contaAzul.comPerfil("oficial", () => contaAzul.buscarParcelasDoEvento(evento));
    };
    let parcelas;
    try { parcelas = await verificar(envio.evento_id); } catch (erro) {
        if (!/\b404\b|n[aã]o encontrad|not found/i.test(String(erro.message))) throw new Error(`Não consegui conferir no Conta Azul (${erro.message}). Nada foi mudado.`);
        parcelas = [];
    }
    const existentes = (Array.isArray(parcelas) ? parcelas : parcelas?.itens || []).filter(Boolean);
    if (existentes.length) {
        const valor = existentes[0]?.valor_composicao?.valor_bruto ?? existentes[0]?.valor ?? null;
        throw new Error(`O lançamento da #${n} AINDA EXISTE no Conta Azul oficial${valor ? ` (R$ ${valor})` : ""}. Exclua lá primeiro; nada foi mudado aqui.`);
    }
    const { registrarHistorico } = require("../central/orquestrador");
    const despesa = ctx.db.prepare("SELECT estado FROM despesas WHERE id = ?").get(n);
    require("../central/banco").transacao(ctx.db, () => {
        ctx.db.prepare("UPDATE envios_conta_azul SET status = 'SUBSTITUIDO', atualizado_em = ? WHERE id = ?").run(agora(), envio.id);
        registrarHistorico(ctx.db, n, despesa?.estado, despesa?.estado, `lançamento oficial excluído no Conta Azul (conferido); liberada por ${ctx.pessoa || "assistente"}`);
    });
    return { id: n, liberada: true, lancamento_excluido_conferido: envio.evento_id, estado: despesa?.estado };
}

function resumoTreino({ id, ids, voltar = false } = {}) {
    const lista = Array.isArray(ids) && ids.length ? ids : [id];
    return `${voltar ? "Voltar para a esteira" : "Mover para o Treino IA"}: ${lista.map((n) => `#${n}`).join(", ")}`;
}

function resumoCorrecao({ id, alteracoes = [] } = {}) {
    return `Corrigir a despesa #${id}: ${alteracoes.map((a) => `${a.campo} → ${a.valor}`).join(", ")}`;
}

/**
 * Refaz as previas de um GRUPO de notas em revisao/classificadas sem correcao
 * humana (igual ao "treinar_ia"/atalho 14, mas so do que bate no filtro), para
 * nao precisar refazer TODAS as notas de TODOS os operadores por causa de uma
 * regra que vale so para um projeto ou um operador.
 */
function reclassificarFiltrado(ctx, { operador, centro, ids } = {}) {
    if (!operador && !centro && !(Array.isArray(ids) && ids.length)) throw new Error("Informe operador, centro ou uma lista de ids para filtrar; para refazer tudo, use treinar_ia.");
    const aprender = require("../central/aprender-regras");
    const cadastrosMod = require("../central/cadastros");
    const elegiveis = despesasCentral(ctx.db).filter((d) => ["AGUARDANDO_REVISAO", "CLASSIFICADO"].includes(d.estado))
        .filter((d) => !operador || contemTermo(d.operador || "", operador))
        .filter((d) => !centro || contemTermo(d.centro || "", centro))
        .filter((d) => !(Array.isArray(ids) && ids.length) || ids.includes(d.id));
    if (!elegiveis.length) throw new Error("Nenhuma nota elegível com esse filtro (sem correção humana feita, em revisão ou classificada).");
    const resultado = aprender.reclassificar(ctx.db, cadastrosMod.carregar(), { regenerar: require("../central/orquestrador").regenerarPrevia, opcoes: {}, filtroIds: elegiveis.map((d) => d.id) });
    return { ...resultado, filtro: { operador: operador || null, centro: centro || null, ids: ids || null } };
}

/**
 * Ensina a IA a reconhecer um texto (ex.: "OAE ETEL PR" num cabecalho) como um
 * projeto/centro de custo ja cadastrado, sem precisar editar o arquivo a mao.
 */
function adicionarApelidoCentro(ctx, { projeto, apelido } = {}) {
    const projetosAdmin = require("../central/projetos-admin");
    const cadastrosMod = require("../central/cadastros");
    const cad = cadastrosMod.carregar();
    const alvo = cadastrosMod.projetosComId(cad).find((p) => normalizar(p.nome_oficial) === normalizar(projeto)) || cadastrosMod.projetosComId(cad).find((p) => contemTermo(p.nome_oficial, projeto));
    if (!alvo) throw new Error(`Projeto/centro "${projeto}" não encontrado no cadastro.`);
    const limpo = String(apelido || "").trim();
    if (!limpo) throw new Error("Informe o texto que deve ser reconhecido (ex.: como aparece no cabeçalho do operador).");
    if ((alvo.apelidos || []).some((a) => normalizar(a) === normalizar(limpo))) return { ja_existia: true, projeto: alvo.nome_oficial, apelidos: alvo.apelidos || [] };
    const atualizado = projetosAdmin.editar(ctx.db, alvo.nome_oficial, { apelidos: [...(alvo.apelidos || []), limpo] }, ctx.pessoa || "assistente");
    return { projeto: atualizado.nome_oficial, apelidos: atualizado.apelidos };
}

/**
 * Muda SO a pasta do Drive onde a foto de uma nota e arquivada (ex.: "arquiva
 * a #458 na pasta do Almir"). Nao mexe no operador/dono da despesa para o
 * resto do sistema (relatorios, Conta Azul) — e so onde a copia da foto fica.
 * operador vazio/null volta a usar o operador real da despesa.
 */
// `id` (uma nota) ou `ids` (varias de uma vez, num Confirmar so).
const idsDaPasta = ({ id, ids } = {}) => [...new Set((Array.isArray(ids) && ids.length ? ids : [id]).map(Number).filter((n) => Number.isInteger(n) && n > 0))];

function definirPastaDriveConfirmado(ctx, { id, ids, operador } = {}) {
    const lista = idsDaPasta({ id, ids });
    if (!lista.length) throw new Error("Informe a nota (id) ou as notas (ids).");
    const faltando = lista.filter((n) => !ctx.db.prepare("SELECT 1 FROM despesas WHERE id = ?").get(n));
    if (faltando.length) throw new Error(`Despesa(s) não encontrada(s): ${faltando.map((n) => `#${n}`).join(", ")}. Nada foi mudado.`);
    const limpo = String(operador || "").trim() || null;
    const mudar = ctx.db.prepare("UPDATE despesas SET pasta_drive_operador = ?, pasta_drive_definida_por = ?, pasta_drive_definida_em = ? WHERE id = ?");
    require("../central/banco").transacao(ctx.db, () => { for (const n of lista) mudar.run(limpo, ctx.pessoa || "assistente", agora(), n); });
    return lista.length === 1 && !(Array.isArray(ids) && ids.length > 1)
        ? { id: lista[0], pasta_drive_operador: limpo }
        : { ids: lista, quantidade: lista.length, pasta_drive_operador: limpo };
}

function resumoPastaDrive({ id, ids, operador }) {
    const lista = idsDaPasta({ id, ids });
    const notas = lista.length === 1 ? `da despesa #${lista[0]}` : `de ${lista.length} despesas (${lista.map((n) => `#${n}`).join(", ")})`;
    return operador ? `Arquivar a foto ${notas} na pasta do Drive de "${operador}" (não muda o operador da despesa, só onde a foto fica)` : `Voltar a foto ${notas} a arquivar na pasta do Drive do operador real`;
}

const contaDoLancamento = (conta) => (String(conta || "").toLowerCase() === "oficial" ? "oficial" : "teste");

function resumoLancamento({ ids = [], conta } = {}) {
    const onde = contaDoLancamento(conta) === "oficial" ? "na conta OFICIAL (empresa real)" : "na conta de TESTE";
    return `Lançar ${onde} do Conta Azul ${ids.length} despesa(s) aprovada(s), com a foto anexada: ${ids.map((id) => `#${id}`).join(", ")}`;
}

/**
 * Envio de verdade: API cria o lancamento e o robo de tela anexa a foto. Usa a
 * conta pedida sem trocar a conta que o resto do programa esta usando.
 */
function lancarNoContaAzul(ids, conta, ctx) {
    const contaAzul = require("../conta-azul");
    const envio = require("../central/envio");
    const contagem = { ok: 0, falhas: 0 };
    const aoAvancar = typeof ctx.progresso === "function" ? (r, feito, total) => {
        if (["ENVIADO", "ENVIADO_INCOMPLETO"].includes(r.status)) contagem.ok += 1; else contagem.falhas += 1;
        ctx.progresso({ etapa: "lancamento", feito, total, ...contagem, ultima: `#${r.despesa_id} ${ROTULO_ENVIO[r.status] || r.status}${r.erro ? `: ${String(r.erro).slice(0, 120)}` : ""}` });
    } : null;
    return contaAzul.comPerfil(conta, () => envio.enviarLote(ctx.db, ids, { api: contaAzul, config: ctx.config, conta, autor: ctx.pessoa || "assistente", aoAvancar }));
}

const ROTULO_ENVIO = { ENVIADO: "subiu", ENVIADO_INCOMPLETO: "subiu (incompleta)", INCERTO: "incerta", NAO_ENVIADO: "não subiu", FALHOU: "falhou" };

/**
 * Executa um lancamento CONFIRMADO por uma pessoa, na conta indicada ("teste"
 * ou "oficial"). Com o lancamento desligado no config, nao envia nada e diz
 * por que. As travas de empresa, de conta oficial e do robo ficam no envio.
 */
async function lancarConfirmado(ctx, { ids = [], conta } = {}) {
    const lista = [...new Set(ids.map(Number).filter(Number.isInteger))];
    if (!lista.length) throw new Error("Nenhuma despesa informada.");
    const estados = ctx.db.prepare(`SELECT id, estado FROM despesas WHERE id IN (${lista.map(() => "?").join(",")})`).all(...lista);
    const naoAprovadas = lista.filter((id) => estados.find((linha) => linha.id === id)?.estado !== "APROVADO");
    if (naoAprovadas.length) throw new Error(`Só despesas aprovadas na Central podem ser lançadas. Não aprovadas: ${naoAprovadas.map((id) => `#${id}`).join(", ")}.`);
    const config = ctx.config || lerJson(fs.readFileSync(path.join(RAIZ, "config.json"), "utf8"), {});
    if (!config.central?.lancamento_habilitado) {
        return { enviado: false, motivo: "Lançamento pelo assistente está desligado. Nada foi enviado ao Conta Azul. Para ligar: config.json → central.lancamento_habilitado." };
    }
    const destino = contaDoLancamento(conta);
    const lancar = typeof ctx.lancar === "function" ? ctx.lancar : lancarNoContaAzul;
    if (typeof ctx.progresso === "function") {
        try { ctx.progresso({ etapa: "lancamento", feito: 0, total: lista.length, ok: 0, falhas: 0, ultima: "Preparando: conferindo o robô e os cadastros do Conta Azul…" }); } catch (_) { /* so visual */ }
    }
    try {
        return await lancar(lista, destino, { ...ctx, config });
    } catch (erro) {
        // Travas (empresa errada, conta oficial nao liberada, robo sem login): nada foi enviado.
        return { enviado: false, conta: destino, motivo: erro.message };
    }
}

/** Retreino confirmado: catalogo + treino + medicao + refaz as previas em revisao (igual ao atalho 14). */
async function treinarConfirmado(ctx) {
    const { execFile } = require("child_process");
    const rodar = (args) => new Promise((resolver, rejeitar) => execFile(process.execPath, args, { cwd: RAIZ, windowsHide: true, maxBuffer: 20 * 1024 * 1024 },
        (erro, saida) => (erro ? rejeitar(new Error(String(erro.message).slice(0, 300))) : resolver(String(saida)))));
    const planilha = [path.join(RAIZ, "..", "visao_contas_a_pagar (3).xlsx"), "C:\\Users\\vmac_\\Desktop\\APRENDIZADO DE IA - DESPESAS\\visao_contas_a_pagar (1).xls"].find((p) => fs.existsSync(p));
    if (planilha) {
        await rodar([path.join("ferramentas", "importar-catalogo-conta-azul.js"), planilha]);
        await rodar([path.join("ferramentas", "treinar-central.js"), planilha]);
    }
    const arquivoMedicao = path.join(RAIZ, "dados", "aprendizado", "medicao-aprovadas.json");
    const lerMedicao = () => (fs.existsSync(arquivoMedicao) ? JSON.parse(fs.readFileSync(arquivoMedicao, "utf8")) : null);
    const antes = lerMedicao();
    await rodar([path.join("ferramentas", "medir-contra-aprovadas.js")]);
    const depois = lerMedicao();
    const regeradas = typeof ctx.regerar === "function" ? ctx.regerar() : null;
    return relatorioDoTreino(antes, depois, { treinado: Boolean(planilha), regeradas });
}

/** Antes x depois do treino, para o assistente escrever o relatorio. */
function relatorioDoTreino(antes, depois, { treinado = true, regeradas = null } = {}) {
    const pct = (v) => (v == null ? null : Math.round(v * 1000) / 10);
    const resumo = (m) => (m ? { medido_em: m.gerado_em, aprovadas: m.aprovadas, estagio: m.maturidade?.rotulo,
        notas_inteiras_certas: m.maturidade?.notas_inteiras?.certas, de: m.maturidade?.notas_inteiras?.de,
        taxa_pct: pct(m.maturidade?.notas_inteiras?.taxa), minimo_garantido_pct: pct(m.maturidade?.notas_inteiras?.minimo_garantido) } : null);
    const campos = Object.entries(depois?.por_campo || {}).map(([chave, c]) => {
        const anterior = antes?.por_campo?.[chave];
        return { campo: c.rotulo, acerto_pct: c.total ? pct(c.acertos / c.total) : null, de: c.total,
            acerto_na_medicao_anterior_pct: anterior?.total ? pct(anterior.acertos / anterior.total) : null };
    }).sort((a, b) => (a.acerto_pct ?? 100) - (b.acerto_pct ?? 100));
    return {
        treinado_com_planilha: treinado, previas_em_revisao_refeitas: regeradas,
        antes: resumo(antes), depois: resumo(depois), proximo_estagio: depois?.maturidade?.proximo || null,
        campos_do_pior_para_o_melhor: campos,
        exemplos_de_erros_que_restam: (depois?.diferencas || []).slice(0, 12),
    };
}

// ---------------------------------------------------------------------------

/** Veiculos: km rodados, litros, consumo, gasto (planilha + Central). */
function consultarVeiculos(ctx, { placa, de, ate } = {}) {
    const veiculos = require("./veiculos");
    const central = despesasCentral(ctx.db).filter((d) => d.tipo === "ABASTECIMENTO").map((d) => {
        const linha = ctx.db.prepare("SELECT campos FROM despesas WHERE id = ?").get(d.id);
        const c = lerJson(linha?.campos, {});
        return { placa: c.abastecimento?.placa?.valor, veiculo: c.categoria?.nome, data: d.data, litros: Number(c.abastecimento?.litros?.valor) || null,
            odometro: Number(c.abastecimento?.odometro?.valor) || null, valor: d.valor };
    });
    const lista = veiculos.abastecimentos({ planilha: lancamentosPlanilha().lancamentos, central });
    const resumo = veiculos.resumoPorVeiculo(lista, { placa, de, ate });
    return { periodo: { de: de || "início", ate: ate || "hoje" }, fonte: "planilha do Conta Azul + notas da Central (mesmo hodômetro conta uma vez)",
        observacao: "km rodados = último hodômetro válido − primeiro; leituras fora da sequência são descartadas. Consumo = km / litros abastecidos depois do primeiro hodômetro.",
        veiculos: resumo };
}

const DATA ={ type: "string", description: "Data AAAA-MM-DD" };
const CONTA_CA = { type: "string", enum: ["oficial", "teste"], description: "conta do Conta Azul; padrão oficial (a empresa real)" };
const viaCA = (acao) => (_ctx, p) => require("./conta-azul-busca").viaServidor(acao, p);
/** "AAAA-MM-DD" vira o horario de Brasilia (o dia inteiro conta). */
const diaBr = (d, hora) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || "")) ? `${d}T${hora}-03:00` : d);
/** Grupo/conversa do WhatsApp pelo nome (parte do nome) ou id. */
async function historicoWhatsapp(_ctx, p = {}) {
    const porta = Number(process.env.PORT || 3211);
    const grupos = require(require("path").join(__dirname, "..", "..", "config.json")).nomes_dos_grupos || {};
    const norm = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    let chat = String(p.conversa || "");
    if (!chat.includes("@")) {
        const achados = Object.entries(grupos).filter(([, nome]) => norm(nome).includes(norm(chat)));
        if (achados.length !== 1) throw new Error(achados.length ? `Mais de uma conversa com "${chat}": ${achados.map(([, n]) => n).join("; ")}` : `Nenhum grupo com "${chat}". Grupos: ${Object.values(grupos).join("; ")}`);
        chat = achados[0][0];
    }
    const r = await fetch(`http://127.0.0.1:${porta}/api/whatsapp/consultar-historico`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat, desde: diaBr(p.desde, "00:00:00"), ate: p.ate ? diaBr(p.ate, "23:59:59") : undefined, baixar_midias: p.baixar_fotos !== false }), signal: AbortSignal.timeout(9 * 60 * 1000) });
    const dados = await r.json();
    if (!r.ok) throw new Error(dados.erro || `HTTP ${r.status}`);
    dados.mensagens = (dados.mensagens || []).map((m) => ({ quando: new Date(m.quando).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }), de_mim: m.de_mim, tipo: m.tipo,
        texto: m.texto, ja_na_central: m.ja_na_central, arquivo: m.arquivo }));
    return dados;
}

const FERRAMENTAS = [
    { nome: "conta_azul_buscar", grava: false, executar: viaCA("buscar"),
        descricao: "Procura lançamentos de contas a pagar DIRETO no Conta Azul (oficial por padrão), sem precisar de planilha: período (de/ate; por competência — data da compra — ou vencimento), valor exato ou faixa, texto (descrição/fornecedor/categoria/centro), conta financeira (banco/cartão, ex.: 'Banco do Brasil', 'Nubank', 'Inter'), centro de custo e situação. Cada lançamento vem com id, valor, datas, situação, fornecedor, categoria, centro e conta financeira. Use para 'foi lançado?', 'acha o almoço de 19/11 de ~R$155', 'o que tem no BB em novembro'.",
        esquema: { type: "object", properties: { conta: CONTA_CA, de: DATA, ate: DATA, por: { type: "string", enum: ["competencia", "vencimento"], description: "padrão competencia (data da compra)" },
            valor: { type: "number" }, valor_min: { type: "number" }, valor_max: { type: "number" }, texto: { type: "string" }, conta_financeira: { type: "string" },
            centro: { type: "string" }, situacao: { type: "string", description: "ex.: atrasado, em aberto, recebido (pago)" }, limite: { type: "integer" } } } },
    { nome: "conta_azul_conciliar", grava: false, executar: viaCA("conciliar"),
        descricao: "Confere uma lista de compras (fatura de cartão, extrato — leia a planilha/PDF anexado e mande cada linha) contra os lançamentos do Conta Azul: diz quais estão lançados (com conta financeira, situação e centro) e quais NÃO foram encontrados, com lançamentos parecidos como pista. Pagamentos/créditos da fatura (valores negativos, 'PGTO') não entram. Depois, para os não encontrados, procure a nota no WhatsApp do operador com whatsapp_historico e na Central com buscar_despesas.",
        esquema: { type: "object", properties: { conta: CONTA_CA, itens: { type: "array", items: { type: "object", properties: { data: DATA, valor: { type: "number" }, descricao: { type: "string" } }, required: ["data", "valor"] } },
            tolerancia_dias: { type: "integer", description: "padrão 3" }, preferir_conta: { type: "string", description: "nome exato da conta financeira da fatura (desempate)" } }, required: ["itens"] } },
    { nome: "conta_azul_detalhar", grava: false, executar: viaCA("detalhar"),
        descricao: "Tudo de um lançamento do Conta Azul (pelo id que conta_azul_buscar devolve): rateio, categoria, centro, conta, fornecedor, observação e as outras parcelas do mesmo evento.",
        esquema: { type: "object", properties: { conta: CONTA_CA, id: { type: "string" } }, required: ["id"] } },
    { nome: "conta_azul_api", grava: false, executar: viaCA("api"),
        descricao: "GET livre na API do Conta Azul para o que as outras ferramentas não cobrem (ex.: /v1/pessoas?busca=NOME&pagina=1&tamanho_pagina=20, /v1/conta-financeira?pagina=1&tamanho_pagina=50, /v1/categorias?pagina=1&tamanho_pagina=200, /v1/centro-de-custo?pagina=1&tamanho_pagina=200, /v1/financeiro/eventos-financeiros/contas-a-pagar/buscar?...). Só leitura.",
        esquema: { type: "object", properties: { conta: CONTA_CA, caminho: { type: "string", description: "começa com /v1/" } }, required: ["caminho"] } },
    { nome: "conta_azul_alterar", grava: true, executar: (_ctx, p) => require("./conta-azul-busca").alterar(p),
        resumir: (p) => `Conta Azul ${p.conta === "teste" ? "TESTE" : "OFICIAL"}: ${String(p.metodo || "").toUpperCase()} ${p.caminho}${p.corpo !== undefined ? ` com ${JSON.stringify(p.corpo).slice(0, 300)}` : ""}`,
        descricao: "SÓ quando a pessoa pedir para mudar algo no Conta Azul que as outras ferramentas não fazem (ex.: criar fornecedor, ajustar um lançamento): POST/PATCH/PUT/DELETE direto na API. Atenção: o PATCH de parcela ignora em silêncio mudança de valor e data (isso só pela tela do Conta Azul). Para lançar notas da Central use preparar_lancamento.",
        esquema: { type: "object", properties: { conta: CONTA_CA, metodo: { type: "string", enum: ["POST", "PATCH", "PUT", "DELETE"] }, caminho: { type: "string" }, corpo: {} }, required: ["metodo", "caminho"] } },
    { nome: "whatsapp_historico", grava: false, executar: historicoWhatsapp,
        descricao: "Lê no WhatsApp (pede ao celular) o que foi mandado num grupo de despesas entre duas datas: textos, legendas, fotos e PDFs, dizendo o que já está na Central. As fotos ficam salvas em dados/consulta-historico (no modo completo dá para abrir com Read). NÃO cria notas. Use para 'o Everson mandou a nota da pousada?', 'o que o Almir mandou dia 19/11'. Pode levar alguns minutos; se o celular não responder, tente de novo.",
        esquema: { type: "object", properties: { conversa: { type: "string", description: "nome (ou parte) do grupo, ex.: 'Everson'" }, desde: DATA, ate: DATA,
            baixar_fotos: { type: "boolean", description: "padrão true" } }, required: ["conversa", "desde"] } },
    { nome: "relatorio_gastos", grava: false, executar: relatorioGastos,
        descricao: "Total, quantidade e média de gastos num período, agrupados por operador, centro, categoria, tipo, fornecedor, dia ou mês. Fonte 'central' (notas do WhatsApp desde 11/10/2026) ou 'planilha' (exportação do Conta Azul, meses anteriores).",
        esquema: { type: "object", properties: { de: DATA, ate: DATA, agrupar_por: { type: "string", enum: ["operador", "centro", "categoria", "tipo", "fornecedor", "dia", "mes"] },
            fonte: { type: "string", enum: ["central", "planilha"] }, operador: { type: "string" }, centro: { type: "string" }, categoria: { type: "string" } } } },
    { nome: "ultimo_envio_por_operador", grava: false, executar: ultimoEnvioPorOperador,
        descricao: "Último dia em que cada operador mandou nota no WhatsApp, dias sem enviar e fotos dos últimos 7 dias.", esquema: { type: "object", properties: {} } },
    { nome: "buscar_despesas", grava: false, executar: buscarDespesas,
        descricao: "Procura notas na Central por operador, estado (revisar, classificadas, aprovadas, descartadas), período, tipo, centro, texto ou faixa de valor.",
        esquema: { type: "object", properties: { operador: { type: "string" }, estado: { type: "string" }, de: DATA, ate: DATA, tipo: { type: "string" }, centro: { type: "string" },
            texto: { type: "string" }, valor_min: { type: "number" }, valor_max: { type: "number" }, limite: { type: "integer" } } } },
    { nome: "detalhar_despesa", grava: false, executar: detalharDespesa,
        descricao: "Tudo sobre uma nota (#id): campos e de onde veio cada um, pendências, avisos, mensagem do operador e correções feitas.",
        esquema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] } },
    { nome: "consultar_drive", grava: false, executar: consultarDrive,
        descricao: "Comprovantes arquivados no Google Drive por operador e mês (quantos, dias com comprovante, último dia). Só leitura.",
        esquema: { type: "object", properties: { operador: { type: "string" }, ano: { type: "integer" }, mes: { type: "integer" } } } },
    { nome: "situacao_do_sistema", grava: false, executar: situacaoDoSistema,
        descricao: "Estado do programa: WhatsApp conectado?, grupos e contatos monitorados, cota do Azure, último backup, notas por estado, últimos eventos da conexão.", esquema: { type: "object", properties: {} } },
    { nome: "definir_regra_operador", grava: true,
        executar: (ctx, p) => {
            const aprender = require("../central/aprender-regras");
            const cad = require("../central/cadastros").carregar();
            return aprender.confirmarEReclassificar(ctx.db, cad, [p], ctx.pessoa || "assistente",
                { regenerar: require("../central/orquestrador").regenerarPrevia, opcoes: {} });
        },
        resumir: (p) => `Regra de ${p.pessoa_id}: ${({ centro: "centro de custo", cartao: "cartão", categoria_material: "categoria do material" })[p.campo] || p.campo} = ${p.valor}, desde ${p.desde}${p.ate ? ` até ${p.ate}` : ""} (e refazer as notas em revisão)`,
        descricao: "Quando a pessoa disser que um operador mudou de projeto, de cartão ou para onde vai o material que ele compra (ex.: 'o Everson agora está em serviço no projeto X', 'o material do Everson vai para o depósito'), grava a regra do operador: campo 'centro' (nome do centro de custo), 'cartao' (INTER, C6, BB) ou 'categoria_material' (ex.: 'Material p/ depósito' ou 'MATERIAL DE CAMPO'), com data de início (AAAA-MM-DD). Vira um botão Confirmar; ao confirmar, as notas em revisão são refeitas.",
        esquema: { type: "object", properties: { pessoa_id: { type: "string", description: "id do operador (ex.: everson, almir)" },
            campo: { type: "string", enum: ["centro", "cartao", "categoria_material"] }, valor: { type: "string" },
            desde: { type: "string", description: "AAAA-MM-DD" }, ate: { type: "string" }, fonte: { type: "string" } }, required: ["pessoa_id", "campo", "valor", "desde"] } },
    { nome: "ler_mensagens_gerencia", grava: false,
        executar: async () => {
            const porta = Number(process.env.PORT || 3211);
            const r = await fetch(`http://127.0.0.1:${porta}/api/central/avisos-gerencia/ler-agora`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ origem: "assistente" }) });
            return r.json();
        },
        descricao: "Lê AGORA as mensagens novas da gerência (Vanessa, Murillo) nos grupos e cria avisos de mudança de projeto/cartão de operador, que aparecem no topo da Central para Confirmar/Ignorar. Normalmente roda sozinho uma vez por dia (18:30); use quando a pessoa pedir para ler antes. Não grava regra nenhuma: só cria o aviso.",
        esquema: { type: "object", properties: {} } },
    { nome: "comentarios_para_ia", grava: false, executar: (ctx, { limite } = {}) => require("../central/revisao").comentariosParaIa(ctx.db, limite || 30),
        descricao: "Comentários que o revisor escreveu nas notas para a IA aprender (casos especiais: duas notas na mesma foto, reembolso, placa difícil...).",
        esquema: { type: "object", properties: { limite: { type: "integer" } } } },
    { nome: "veiculos", grava: false, executar: consultarVeiculos,
        descricao: "Por veículo (placa): km rodados, litros, consumo médio (km/L), gasto com combustível, custo por km, hodômetro inicial/final, primeiro e último abastecimento. Filtra por placa e período.",
        esquema: { type: "object", properties: { placa: { type: "string" }, de: DATA, ate: DATA } } },
    { nome: "consulta_livre", grava: false, executar: (_ctx, p) => require("./consultas").consultar(p),
        descricao: "Para perguntas que nenhuma outra ferramenta responde: consulta SQL de LEITURA (SELECT/WITH, até 500 linhas). base 'central' = banco da Central; base 'planilha' = lançamentos do Conta Azul. Esquemas:\n" + require("./consultas").ESQUEMA.central + "\n" + require("./consultas").ESQUEMA.planilha,
        esquema: { type: "object", properties: { base: { type: "string", enum: ["central", "planilha"] }, sql: { type: "string" } }, required: ["base", "sql"] } },
    { nome: "criar_habilidade", grava: true, executar: (ctx, p) => require("./consultas").criarHabilidade(ctx, p),
        resumir: (p) => `Criar a habilidade "${p.nome}": ${p.descricao}`,
        descricao: "Quando a pessoa pedir uma capacidade nova que vai se repetir (ou pedir para 'aprender' a responder algo), salva uma consulta SQL de leitura como habilidade com nome, descrição e parâmetros (:nome no SQL). Teste antes com consulta_livre. Vira um botão Confirmar; depois aparece como ferramenta h_<nome> em todas as conversas.",
        esquema: { type: "object", properties: { nome: { type: "string", description: "minúsculas e _ (ex.: km_por_veiculo)" }, descricao: { type: "string" },
            base: { type: "string", enum: ["central", "planilha"] }, sql: { type: "string" },
            parametros: { type: "array", items: { type: "object", properties: { nome: { type: "string" }, tipo: { type: "string" }, descricao: { type: "string" }, exemplo: {} } } } },
            required: ["nome", "descricao", "base", "sql"] } },
    { nome: "maturidade_da_ia", grava: false, executar: maturidadeDaIa,
        descricao: "Última medição de acerto da IA contra as notas aprovadas (estágio, notas inteiras certas, campos que mais erram).", esquema: { type: "object", properties: {} } },
    { nome: "cadastros", grava: false, executar: consultarCadastros,
        descricao: "Consulta cadastros: centros (projetos e centros do Conta Azul, com cartão), categorias, fornecedores, cartoes, veiculos ou pessoas (sem telefone).",
        esquema: { type: "object", properties: { tipo: { type: "string", enum: ["centros", "categorias", "fornecedores", "cartoes", "veiculos", "pessoas"] }, busca: { type: "string" } }, required: ["tipo"] } },
    { nome: "registrar_sugestao", grava: false, executar: registrarSugestao,
        descricao: "Anota uma ideia de melhoria ou um problema relatado na conversa, para o Yan avaliar depois.",
        esquema: { type: "object", properties: { texto: { type: "string" }, tipo: { type: "string", enum: ["melhoria", "problema", "duvida"] } }, required: ["texto"] } },
    { nome: "preparar_lancamento", grava: true, executar: lancarConfirmado, resumir: resumoLancamento,
        descricao: "SÓ quando a pessoa pedir explicitamente para lançar: prepara o lançamento no Conta Azul das despesas APROVADAS indicadas, na conta que a pessoa disser — conta:'teste' (padrão; conta de testes) ou conta:'oficial' (a empresa real da VMac; só use se a pessoa disser 'oficial' com todas as letras; na dúvida, pergunte). Não lança: a tela mostra um botão Confirmar e só uma pessoa autorizada executa. Depois do Confirmar, o programa cria o lançamento com todas as informações e o robô de tela anexa a FOTO da nota na aba Anexo. O resultado traz, por nota: ENVIADO (completo), ENVIADO_INCOMPLETO (com o que faltou) ou NAO_ENVIADO (com o motivo, ex.: conta oficial não liberada, robô sem login, fornecedor/categoria/centro que não existem no Conta Azul).",
        esquema: { type: "object", properties: { ids: { type: "array", items: { type: "integer" } }, conta: { type: "string", enum: ["teste", "oficial"], description: "conta do Conta Azul; padrão teste" } }, required: ["ids"] } },
    { nome: "treinar_ia", grava: true, executar: treinarConfirmado, resumir: () => "Retreinar a IA (catálogo do Conta Azul, treino, medição da maturidade e atualização das notas em revisão)",
        descricao: "SÓ quando a pessoa pedir: retreina a IA com as notas aprovadas e a planilha do Conta Azul, mede a maturidade e refaz as prévias em revisão. Vira um botão Confirmar.",
        esquema: { type: "object", properties: {} } },
    { nome: "corrigir_despesa", grava: true, executar: corrigirDespesaConfirmado, resumir: resumoCorrecao,
        descricao: "Corrige um ou mais campos de UMA nota especifica (ex.: 'o centro da nota #482 é o OAE ETEL PR', 'troca o cartão da #510 para C6'). Use quando a pessoa apontar o erro de uma nota já identificada (por #id, ou ache com buscar_despesas antes). Campos editáveis: centro_custo, pagamento, categoria, tipo, fornecedor, valor, data_competencia, descricao, pessoas. tipo_erro: LEITURA (a IA leu errado da foto) ou CLASSIFICACAO (a IA interpretou errado); padrão CLASSIFICACAO. Funciona também em nota já APROVADA (ela continua aprovada), menos as já lançadas no Conta Azul oficial. Vira um botão Confirmar.",
        esquema: { type: "object", properties: { id: { type: "integer" }, alteracoes: { type: "array", items: { type: "object",
            properties: { campo: { type: "string" }, valor: {}, tipo_erro: { type: "string", enum: ["LEITURA", "CLASSIFICACAO", "NAO_INFORMADO", "OUTRO"] }, observacao: { type: "string" } },
            required: ["campo", "valor"] } } }, required: ["id", "alteracoes"] } },
    { nome: "reclassificar_filtrado", grava: true, executar: reclassificarFiltrado,
        resumir: (p) => `Refazer as prévias das notas em revisão${p.operador ? ` do operador "${p.operador}"` : ""}${p.centro ? ` do centro "${p.centro}"` : ""}${p.ids?.length ? ` (${p.ids.length} nota(s) indicada(s))` : ""}, com os cadastros/regras atuais`,
        descricao: "Refaz a prévia SÓ das notas em revisão/classificadas (sem correção humana) que baterem no filtro (operador, centro de custo atual, ou uma lista de #ids) — para não precisar refazer as de todo mundo quando o ajuste (ex.: um apelido novo de centro) só afeta um operador ou um projeto. Use depois de adicionar_apelido_centro ou de qualquer correção que deva valer para várias notas parecidas. Vira um botão Confirmar.",
        esquema: { type: "object", properties: { operador: { type: "string" }, centro: { type: "string" }, ids: { type: "array", items: { type: "integer" } } } } },
    { nome: "adicionar_apelido_centro", grava: true, executar: adicionarApelidoCentro,
        resumir: (p) => `Ensinar a IA a reconhecer "${p.apelido}" como o centro/projeto "${p.projeto}"`,
        descricao: "Quando um operador escreve o centro de custo de um jeito que a IA não reconhece (ex.: cabeçalho 'Centro de Custo: OAE ETEL PR' não bate com o nome oficial do projeto), adiciona esse texto como apelido do projeto já cadastrado, para passar a reconhecer sozinha da próxima vez. Use cadastros(tipo:'centros') antes para achar o nome oficial certo. Depois de confirmar, rode reclassificar_filtrado (por operador ou centro) para já corrigir as notas que estão em revisão. Vira um botão Confirmar.",
        esquema: { type: "object", properties: { projeto: { type: "string", description: "nome oficial do projeto/centro já cadastrado" }, apelido: { type: "string", description: "o texto exato que o operador usa" } }, required: ["projeto", "apelido"] } },
    { nome: "mover_para_treino", grava: true, executar: moverParaTreinoConfirmado, resumir: resumoTreino,
        descricao: "Faz o mesmo que o botão 'Mover para o Treino IA' da Central: tira uma ou VÁRIAS notas da esteira e do envio ao Conta Azul, e elas continuam servindo de exemplo para a IA. Com voltar=true, devolve à esteira. Várias notas: mande todas em `ids`. Não move nota já lançada no Conta Azul oficial.",
        esquema: { type: "object", properties: { id: { type: "integer" }, ids: { type: "array", items: { type: "integer" } }, voltar: { type: "boolean" } } } },
    { nome: "aprovar_despesas", grava: true, executar: aprovarConfirmado, resumir: (p) => `Aprovar: ${textoIds(p)}`,
        descricao: "SÓ quando a pessoa pedir para aprovar: aprova uma ou VÁRIAS notas em revisão, igual ao botão Aprovar da Central (mesmas conferências: nota com campo obrigatório faltando volta em `falhas` com o motivo). Aprovar NÃO lança no Conta Azul; para lançar use preparar_lancamento. Vira um botão Confirmar.",
        esquema: { type: "object", properties: { id: { type: "integer" }, ids: { type: "array", items: { type: "integer" } } } } },
    { nome: "descartar_despesas", grava: true, executar: descartarConfirmado, resumir: (p) => `Descartar ${textoIds(p)} (motivo: ${p.motivo || "?"})`,
        descricao: "SÓ quando a pessoa pedir para descartar/cancelar: descarta uma ou VÁRIAS notas (duplicada, não é despesa, foto ilegível...), igual ao botão Descartar da Central. Motivo obrigatório. Recusa nota já lançada no Conta Azul OFICIAL: nesse caso a pessoa exclui o lançamento na tela do Conta Azul e você usa liberar_lancamento_excluido antes. Vira um botão Confirmar.",
        esquema: { type: "object", properties: { id: { type: "integer" }, ids: { type: "array", items: { type: "integer" } }, motivo: { type: "string" } }, required: ["motivo"] } },
    { nome: "reabrir_despesas", grava: true, executar: reabrirConfirmado, resumir: (p) => `Reabrir (voltar para revisão): ${textoIds(p)}`,
        descricao: "SÓ quando a pessoa pedir: volta uma ou VÁRIAS notas aprovadas ou descartadas para 'Para revisar', igual ao botão Reabrir da Central. Recusa nota já lançada no Conta Azul OFICIAL (exclua lá e use liberar_lancamento_excluido antes). Vira um botão Confirmar.",
        esquema: { type: "object", properties: { id: { type: "integer" }, ids: { type: "array", items: { type: "integer" } }, motivo: { type: "string" } } } },
    { nome: "liberar_lancamento_excluido", grava: true, executar: liberarExcluidoConfirmado, resumir: (p) => `Conferir no Conta Azul oficial que o lançamento da #${p.id} foi excluído e liberar a nota aqui`,
        descricao: "Quando a pessoa disser que JÁ EXCLUIU na tela do Conta Azul o lançamento oficial de uma nota: confere na API que ele não existe mais e só então libera a nota na Central (para descartar, reabrir, corrigir ou enviar de novo sem duplicar). Se ainda existir lá, não muda nada e avisa. O assistente não exclui lançamentos no Conta Azul (a API não permite): quem exclui é a pessoa, pela tela. Vira um botão Confirmar.",
        esquema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] } },
    { nome: "definir_pasta_drive", grava: true, executar: definirPastaDriveConfirmado, resumir: resumoPastaDrive,
        descricao: "Muda SÓ a pasta do Drive onde a foto de uma ou VÁRIAS notas é arquivada (ex.: 'arquiva a foto da #458 na pasta do Almir'). Várias notas: mande TODAS em `ids` numa chamada só (um Confirmar para todas). Não muda o operador/dono da despesa para o resto do sistema (relatórios, Conta Azul) — é só o lugar onde a cópia da foto fica guardada; a data continua a da nota. operador vazio/null volta a usar o operador real da despesa. Vira um botão Confirmar.",
        esquema: { type: "object", properties: { id: { type: "integer", description: "uma nota" }, ids: { type: "array", items: { type: "integer" }, description: "várias notas de uma vez (use no lugar de id)" }, operador: { type: "string", description: "nome da pasta/pessoa no Drive; vazio para voltar ao operador real" } } } },
];

const porNome = new Map(FERRAMENTAS.map((ferramenta) => [ferramenta.nome, ferramenta]));
/** Ferramentas fixas + habilidades criadas pelo usuario (h_<nome>). */
function todas(db) {
    if (!db) return FERRAMENTAS;
    try { return [...FERRAMENTAS, ...require("./consultas").listarHabilidades(db).map(require("./consultas").ferramentaDaHabilidade)]; } catch (_) { return FERRAMENTAS; }
}
function obter(nome, db = null) {
    const ferramenta = porNome.get(nome) || (db && String(nome).startsWith("h_") ? todas(db).find((f) => f.nome === nome) : null);
    if (!ferramenta) throw new Error(`Ferramenta "${nome}" não existe.`);
    return ferramenta;
}
async function executar(nome, parametros, ctx) { return obter(nome, ctx?.db).executar(ctx, parametros || {}); }

module.exports = { FERRAMENTAS, todas, obter, executar, despesasCentral, relatorioDoTreino, json };
