"use strict";

// Rotas da Central de revisao (/api/central/...). Leem e corrigem as previas;
// so /envio/enviar lanca no Conta Azul (pessoa autorizada, conta escolhida na
// tela) e /arquivo-drive/executar copia as fotos para o Drive.

const express = require("express");
const fs = require("fs");
const path = require("path");
const { banco, lerJson } = require("./banco");
const cadastros = require("./cadastros");
const revisao = require("./revisao");
const projetosAdmin = require("./projetos-admin");

const RAIZ = path.resolve(__dirname, "..", "..");
// "importados" recebe as fotos trazidas por ferramentas/importar-para-central.js.
const PASTAS_IMAGEM = ["entrada", "simulacao", "revisao", "bloqueados", "erros", "enviados", "importados"];

function regras() {
    const arquivo = path.join(RAIZ, "configuracao", "regras.json");
    try { return fs.existsSync(arquivo) ? JSON.parse(fs.readFileSync(arquivo, "utf8")) : {}; } catch (_) { return {}; }
}

/** Resultado do ultimo treino com a planilha (ferramentas/treinar-central.js), se houver. */
function resumoPlanilha() {
    const arquivo = path.join(RAIZ, "dados", "aprendizado", "relatorio-central.json");
    try {
        if (!fs.existsSync(arquivo)) return null;
        const relatorio = JSON.parse(fs.readFileSync(arquivo, "utf8"));
        return {
            gerado_em: relatorio.gerado_em, divisao: relatorio.divisao,
            resultados: relatorio.resultados.map((r) => ({ abordagem: r.abordagem, acerto_geral: r.acerto_geral, precisao: r.precisao, cobertura: r.cobertura,
                por_tipo: r.por_tipo })),
            recomendacoes: relatorio.recomendacoes,
        };
    } catch (_) { return null; }
}

/** Uso do Azure no mes, com o limite do config (pipeline.limite_paginas_azure_mes). */
function situacaoAzure() {
    try {
        const config = JSON.parse(fs.readFileSync(path.join(RAIZ, "config.json"), "utf8"));
        return require("../cota-azure").situacao({ limite: config.pipeline?.limite_paginas_azure_mes ?? undefined });
    } catch (_) { return require("../cota-azure").situacao(); }
}

/**
 * Aviso de cota do Azure para o topo da Central: uso do mes, o que acontece com
 * as fotos (modo manual = viram nota sem leitura; esperar = ficam na fila),
 * fotos na fila e notas sem leitura ainda abertas.
 */
function avisoCotaAzure(banco) {
    let config = {};
    try { config = JSON.parse(fs.readFileSync(path.join(RAIZ, "config.json"), "utf8")); } catch (_) { /* padrao */ }
    const cota = situacaoAzure();
    const modo = String(config.pipeline?.quando_cota_azure_acabar || "manual").toLowerCase() === "esperar" ? "esperar" : "manual";
    let fila = 0;
    try { fila = fs.readdirSync(path.join(RAIZ, "dados", "entrada")).filter((n) => /\.(jpe?g|png|bmp|pdf)$/i.test(n)).length; } catch (_) { /* sem pasta */ }
    const semLeitura = banco.prepare(`SELECT COUNT(*) AS n FROM despesas d WHERE d.midia_id IS NOT NULL AND d.documento_id IS NULL
        AND d.estado IN ('AGUARDANDO_REVISAO', 'CLASSIFICADO')`).get().n;
    return { ...cota, modo, fila, sem_leitura_abertas: semLeitura };
}

/** Ultima medicao da versao atual contra as notas aprovadas (ferramentas/medir-contra-aprovadas.js). */
function resumoMaturidade() {
    const arquivo = path.join(RAIZ, "dados", "aprendizado", "medicao-aprovadas.json");
    try {
        if (!fs.existsSync(arquivo)) return null;
        const medicao = JSON.parse(fs.readFileSync(arquivo, "utf8"));
        return { gerado_em: medicao.gerado_em, aprovadas: medicao.aprovadas, ...medicao.maturidade };
    } catch (_) { return null; }
}

function localizarArquivo(nome) {
    if (!nome || path.basename(nome) !== nome) return null;
    for (const pasta of PASTAS_IMAGEM) {
        const caminho = path.join(RAIZ, "dados", pasta, nome);
        if (fs.existsSync(caminho)) return caminho;
    }
    return null;
}

const idDe = (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new Error("Identificador inválido.");
    return id;
};

/** @param {object} [opcoes] @param {() => object} [opcoes.db] — permite usar outro banco (testes) */
function criarRotas({ db = banco, cad = () => cadastros.carregar(), identificarRemetentes = null, contaConectada = () => null,
    envioCentral = require("./envio-central").criarEnvioCentral() } = {}) {
    const rotas = express.Router();
    const responder = (fn) => (req, res, next) => {
        try { res.json(fn(req)); } catch (erro) { next(erro); }
    };

    rotas.get("/opcoes", responder(() => revisao.opcoes(cad())));
    const empresaOficial = () => envioCentral.empresaOficial?.() || null;
    // Nota ja lancada na conta OFICIAL: reabrir/descartar aqui nao apaga o
    // lancamento de la, so deixaria a Central e o Conta Azul desencontrados.
    const travarSeLancada = (id, acao) => {
        if (envioCentral.lancadaNaOficial?.(db(), id)) {
            throw new Error(`A nota #${id} já foi lançada no Conta Azul OFICIAL: ${acao} aqui não muda nada lá. Corrija ou exclua o lançamento direto no Conta Azul.`);
        }
    };
    /** Etiquetas "📤 oficial / teste" de cada item (abas depois da aprovacao e busca). */
    const comEnvios = (itens) => {
        const enviadas = envioCentral.enviadasDaLista(db(), itens.map((item) => item.id));
        return itens.map((item) => ({ ...item, envios: enviadas.get(item.id) || [] }));
    };
    rotas.get("/despesas", responder((req) => {
        const aba = String(req.query.aba || "revisar");
        const resultado = revisao.listar(db(), {
            aba, operador: req.query.operador ? String(req.query.operador) : null,
            tipo: req.query.tipo ? String(req.query.tipo) : null, cad: cad(),
            de: req.query.de ? String(req.query.de) : null, ate: req.query.ate ? String(req.query.ate) : null,
            pela: req.query.pela === "recebida" ? "recebida" : "nota", empresaOficial: empresaOficial(),
        });
        // Nas etapas depois da aprovacao, cada nota diz para qual conta do Conta Azul ja foi enviada.
        if (!["aprovadas", "problema", "enviadas", "simuladas"].includes(aba)) return resultado;
        return { ...resultado, itens: comEnvios(resultado.itens) };
    }));
    // Busca rapida em todas as etapas (valor, fornecedor, operador, centro, numero da nota).
    rotas.get("/busca", responder((req) => {
        const itens = revisao.buscar(db(), String(req.query.q || ""), { empresaOficial: empresaOficial() });
        return { itens: comEnvios(itens), contagem: revisao.contarAbas(db(), empresaOficial()) };
    }));
    rotas.get("/despesas/:id", (req, res, next) => {
        try {
            const detalhe = revisao.detalhar(db(), idDe(req));
            if (!detalhe) return res.status(404).json({ erro: "Despesa não encontrada." });
            const imagem = detalhe.midia && localizarArquivo(detalhe.midia.arquivo);
            // imagem_tipo: "pdf" quando a nota veio em PDF (a tela mostra o PDF no lugar da foto).
            return res.json({ ...detalhe, imagem_url: imagem ? `/api/central/midias/${detalhe.midia.id}/imagem` : null,
                imagem_tipo: imagem && /\.pdf$/i.test(imagem) ? "pdf" : (imagem ? "imagem" : null),
                envios: envioCentral.enviosDaDespesa(db(), detalhe.id) });
        } catch (erro) { return next(erro); }
    });

    // --- Envio ao Conta Azul pelos botoes da Central (uma nota ou todas) --------
    rotas.get("/envio/situacao", responder(() => envioCentral.situacao(db())));
    rotas.get("/envio/andamento", responder(() => ({ tarefa: envioCentral.andamento() })));
    rotas.post("/envio/parar", responder(() => envioCentral.parar()));
    // `aguardar` (uma nota): so responde quando terminar. Sem ele (todas), responde na hora e a tela acompanha o andamento.
    rotas.post("/envio/enviar", async (req, res, next) => {
        try {
            const { tarefa, fim } = envioCentral.iniciar(db(), {
                conta: String(req.body?.conta || "teste"), ids: req.body?.ids, todas: req.body?.todas === true, autor: req.body?.autor,
            });
            res.json({ tarefa: req.body?.aguardar === true ? await fim : tarefa });
        } catch (erro) { next(erro); }
    });
    rotas.post("/despesas/:id/corrigir", responder((req) => revisao.corrigir(db(), cad(), idDe(req), req.body?.alteracoes, req.body?.autor)));
    // Aprovar todas desta lista (ex.: um dia inteiro ja conferido): as que faltam campo voltam em `falhas`.
    rotas.post("/despesas/aprovar-varias", responder((req) => revisao.aprovarVarias(db(), req.body?.ids, req.body?.autor)));
    rotas.post("/despesas/:id/aprovar",responder((req) => revisao.aprovar(db(), idDe(req), req.body?.autor,
        { naoUsarNoTreino: Array.isArray(req.body?.nao_usar_no_treino) ? req.body.nao_usar_no_treino.map(String) : [] })));
    // Duplicar (ex.: 2 pedagios iguais no mesmo comprovante): a copia vai para "Para revisar".
    // Mudar de quem e a nota vale mesmo depois de lancada: so muda a aba e a pasta
    // do Drive na Central (no Conta Azul nada muda).
    rotas.post("/despesas/:id/atribuir", responder((req) => {
        return revisao.atribuirNota(db(), cad(), idDe(req), req.body?.pessoa_id, req.body?.autor, { todasDoNumero: Boolean(req.body?.todas_do_numero) });
    }));
    rotas.post("/despesas/:id/duplicar", responder((req) => revisao.duplicar(db(), idDe(req), req.body?.autor)));
    // "Editar" numa nota aprovada: corrige e continua aprovada (tudo ou nada).
    rotas.post("/despesas/:id/corrigir-aprovada", responder((req) => {
        travarSeLancada(idDe(req), "corrigir");
        return revisao.corrigirAprovada(db(), cad(), idDe(req), req.body?.alteracoes, req.body?.autor,
            { naoUsarNoTreino: Array.isArray(req.body?.nao_usar_no_treino) ? req.body.nao_usar_no_treino.map(String) : [] });
    }));
    rotas.post("/despesas/:id/descartar", responder((req) => { travarSeLancada(idDe(req), "descartar"); return revisao.descartar(db(), idDe(req), req.body?.motivo, req.body?.autor); }));
    // Prints anexados ao comentario (ex.: a conversa onde o revisor explicou algo pro operador):
    // anexos_novos chega em base64 (preparado e salvo com o mesmo modulo do assistente);
    // anexos_manter sao os nomes de arquivo dos anexos ja salvos que continuam valendo.
    rotas.post("/despesas/:id/comentario", async (req, res, next) => {
        try {
            const id = idDe(req);
            const anexosModulo = require("../assistente/anexos");
            const linha = db().prepare("SELECT comentario_ia_anexos FROM despesas WHERE id = ?").get(id);
            if (!linha) return res.status(404).json({ erro: "Despesa não encontrada." });
            const { lerJson } = require("./banco");
            const existentes = lerJson(linha.comentario_ia_anexos, []);
            const manter = Array.isArray(req.body?.anexos_manter) ? req.body.anexos_manter.map(String) : existentes.map((a) => a.arquivo);
            const mantidos = existentes.filter((a) => manter.includes(a.arquivo));
            const novosBrutos = Array.isArray(req.body?.anexos_novos) ? req.body.anexos_novos : [];
            const { resumo } = novosBrutos.length ? await anexosModulo.preparar(novosBrutos, { conversaId: `despesa-${id}` }) : { resumo: [] };
            const anexosFinal = [...mantidos, ...resumo.map((r) => ({ nome: r.nome, classe: r.classe, tamanho: r.tamanho, arquivo: r.arquivo }))];
            res.json(revisao.comentarParaIa(db(), id, req.body?.texto, req.body?.autor, anexosFinal));
        } catch (erro) { next(erro); }
    });
    rotas.get("/comentarios-ia", responder(() => revisao.comentariosParaIa(db())));
    // Nota antiga para o Treino IA (fora da esteira e do envio), ou de volta para a esteira.
    rotas.post("/despesas/:id/treino-ia", responder((req) => {
        const ativo = req.body?.ativo !== false;
        if (ativo) travarSeLancada(idDe(req), "mandar para o Treino IA");
        return revisao.moverParaTreino(db(), idDe(req), ativo, req.body?.autor);
    }));
    rotas.post("/despesas/:id/reabrir", responder((req) => { travarSeLancada(idDe(req), "reabrir"); return revisao.reabrir(db(), idDe(req), req.body?.motivo, req.body?.autor); }));
    rotas.post("/despesas/:id/regenerar", responder((req) => revisao.regenerar(db(), cad(), idDe(req), { regras: regras() })));
    rotas.get("/metricas", responder(() => ({ ...revisao.metricas(db(), { nomes: revisao.nomesDasPessoas(cad()) }), planilha: resumoPlanilha(), azure: situacaoAzure(), maturidade: resumoMaturidade() })));
    // Marca o numero conectado ao programa (quem mandou foi a propria conta).
    rotas.get("/remetentes", responder(() => {
        const conta = contaConectada() || {};
        return revisao.remetentesNaoVinculados(db()).map((item) => ({
            ...item, conta_conectada: Boolean(item.remetente_id && [conta.lid, conta.telefone].filter(Boolean).includes(String(item.remetente_id).split("@")[0].split(":")[0])),
        }));
    }));
    // Busca nos contatos do WhatsApp o telefone dos remetentes desconhecidos (precisa estar conectado).
    rotas.post("/remetentes/identificar", async (req, res, next) => {
        try {
            if (!identificarRemetentes) throw new Error("Busca de contatos indisponível: o WhatsApp não está ligado nesta janela.");
            res.json(await identificarRemetentes());
        } catch (erro) { next(erro); }
    });
    rotas.post("/remetentes", responder((req) => revisao.vincularRemetente(db(), cad(), String(req.body?.whatsapp_id || ""),
        String(req.body?.pessoa_id || ""), { regras: regras() })));
    rotas.post("/remetentes/ignorar", responder((req) => revisao.ignorarRemetente(db(), String(req.body?.whatsapp_id || ""),
        { nome: req.body?.nome || null, por: req.body?.por || null })));
    rotas.post("/regerar-pendentes", responder(() => revisao.regenerarPendentes(db(), cad(), { regras: regras() })));

    // Cadastro de projetos / centros de custo (configuracao/projetos.json)
    rotas.get("/projetos", responder(() => ({ ...projetosAdmin.listar(), historico: projetosAdmin.historico(db(), 30) })));
    // Busca agora os centros de custo novos do Conta Azul oficial (o programa tambem faz sozinho uma vez por dia).
    rotas.post("/centros/sincronizar", async (_req, res, next) => {
        try { res.json(await require("./sincronizar-centros").sincronizar({ avisar: require("../notificacoes").registrar })); } catch (erro) { next(erro); }
    });
    rotas.post("/projetos", responder((req) => projetosAdmin.criar(db(), req.body?.projeto, req.body?.autor)));
    rotas.post("/projetos/editar", responder((req) => projetosAdmin.editar(db(), String(req.body?.nome_atual || ""), req.body?.alteracoes, req.body?.autor)));

    rotas.get("/midias/:id/imagem", (req, res, next) => {
        try {
            const midia = db().prepare("SELECT arquivo FROM midias WHERE id = ?").get(idDe(req));
            const caminho = midia && localizarArquivo(midia.arquivo);
            if (!caminho) return res.status(404).json({ erro: "Imagem não encontrada." });
            res.setHeader("Cache-Control", "no-store");
            return res.sendFile(caminho);
        } catch (erro) { return next(erro); }
    });
    // --- Assistente (chat pela assinatura Claude da empresa) -------------------
    const assistente = require("../assistente/servico");
    // Regras do operador aprendidas das observacoes (botao "Reclassificar com minhas observações").
    const aprender = require("./aprender-regras");
    const regrasOp = require("./regras-operador");
    const regerarUma = require("./orquestrador").regenerarPrevia;
    rotas.get("/regras-operador", responder(() => regrasOp.listar(db(), { todas: true })));
    rotas.post("/regras-operador/propor", async (req, res, next) => {
        try {
            res.json(await aprender.propor(db(), cad(), { perguntar: require("../assistente/assinatura").perguntar, modelo: String(req.body?.modelo || "") }));
        } catch (erro) { next(erro); }
    });
    rotas.post("/regras-operador/confirmar", responder((req) => aprender.confirmarEReclassificar(db(), cad(),
        Array.isArray(req.body?.regras) ? req.body.regras : [], String(req.body?.autor || "?"), { regenerar: regerarUma, opcoes: { regras: regras() } })));
    rotas.post("/regras-operador/reclassificar", responder(() => aprender.reclassificar(db(), cad(), { regenerar: regerarUma, opcoes: { regras: regras() } })));
    const avisosGerencia = require("./avisos-gerencia");
    rotas.get("/cota-azure", responder(() => avisoCotaAzure(db())));
    rotas.get("/avisos-gerencia", responder(() => avisosGerencia.pendentes(db(), cad())));
    rotas.post("/avisos-gerencia/ler-agora", async (req, res, next) => {
        try { res.json(await avisosGerencia.lerAgora(db(), cad(), { perguntar: require("../assistente/assinatura").perguntar, origem: String(req.body?.origem || "botao") })); } catch (erro) { next(erro); }
    });
    rotas.get("/avisos-gerencia/ultima-leitura", responder(() => avisosGerencia.ultimaLeitura()));
    rotas.post("/avisos-gerencia/:id", responder((req) => avisosGerencia.decidir(db(), cad(), idDe(req), {
        aceito: req.body?.aceito === true, autor: String(req.body?.autor || ""), regenerar: regerarUma, opcoes: { regras: regras() } })));
    rotas.post("/regras-operador/:id/desativar", responder((req) => regrasOp.desativar(db(), idDe(req))));
    rotas.post("/arquivo-drive/executar", responder((req) => require("./arquivo-drive").arquivarPendentes(db(), cad(), { simular: req.body?.simular === true })));
    rotas.get("/assistente/estado", responder(() => assistente.estado()));
    rotas.get("/assistente/conversas", responder((req) => assistente.listarConversas(db(), { pessoa: req.query.pessoa ? String(req.query.pessoa) : null })));
    rotas.get("/assistente/conversas/:id", responder((req) => assistente.lerConversa(db(), idDe(req))));
    rotas.get("/assistente/sugestoes", responder(() => assistente.sugestoes(db())));
    rotas.post("/assistente/sugestoes/:id", responder((req) => assistente.mudarSugestao(db(), idDe(req), String(req.body?.status || ""))));
    // Arquivo criado ou achado pelo assistente (modo completo): so dentro das pastas liberadas, nunca segredos.
    rotas.get("/assistente/arquivo", (req, res) => {
        const caminho = require("../assistente/assinatura").arquivoLiberado(req.query.caminho);
        if (!caminho) return res.status(404).json({ erro: "Arquivo não encontrado ou fora das pastas liberadas." });
        if (req.query.baixar === "1") return res.download(caminho);
        return res.sendFile(caminho, { dotfiles: "allow" });
    });
    rotas.get("/assistente/anexos/:conversa/:arquivo", (req, res) => {
        const caminho = require("../assistente/anexos").caminhoDoAnexo(req.params.conversa, req.params.arquivo);
        if (!caminho) return res.status(404).json({ erro: "Anexo não encontrado." });
        return res.sendFile(caminho);
    });
    rotas.post("/assistente/parar", responder(() => ({ parado: assistente.parar() })));
    // Resposta ao vivo: uma linha JSON por evento (texto chegando, ferramenta, fim).
    rotas.post("/assistente/enviar", async (req, res) => {
        res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        const escrever = (evento) => { try { res.write(`${JSON.stringify(evento)}\n`); } catch (_) { /* tela fechada */ } };
        try {
            const final = await assistente.enviar(db(), {
                pessoa: req.body?.pessoa, texto: req.body?.texto, anexos: Array.isArray(req.body?.anexos) ? req.body.anexos : [], conversaId: req.body?.conversa_id || null,
                modelo: String(req.body?.modelo || ""), esforco: String(req.body?.esforco || ""), emitir: escrever, sinal: {},
                ctx: { cad: cad(), regerar: () => revisao.regenerarPendentes(db(), cad(), { regras: regras() }).regeradas },
            });
            escrever({ ...final, resultado: final.tipo, tipo: "final" });
        } catch (erro) {
            escrever({ tipo: "falha", erro: erro.message });
        }
        res.end();
    });
    rotas.post("/assistente/propostas/:id", async (req, res, next) => {
        try {
            res.json(await assistente.decidir(db(), idDe(req), { pessoa: req.body?.pessoa, aceito: req.body?.aceito === true,
                rodar: require("../assistente/assinatura").rodarTurno,
                ctx: { cad: cad(), regerar: () => revisao.regenerarPendentes(db(), cad(), { regras: regras() }).regeradas } }));
        } catch (erro) { next(erro); }
    });

    return rotas;
}

module.exports = { criarRotas, localizarArquivo, lerJson };
