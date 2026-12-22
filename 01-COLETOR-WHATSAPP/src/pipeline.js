"use strict";

const fs = require("fs");
const path = require("path");
const { analisarDocumento } = require("./azure-ocr");
const cotaAzure = require("./cota-azure");
const { interpretarLegenda, normalizar } = require("./legenda");
const { classificar } = require("./classificador");
const { hashArquivo, chaveFiscal, validar } = require("./validador");
const { sugerir } = require("./aprendizado");
const { dadosAbastecimento, descricaoContaAzul } = require("./detalhes-despesa");
const { resolverMetodoPagamento } = require("./enriquecedor-conta-azul");

const RAIZ = path.resolve(__dirname, "..");
const extensoes = new Set([".jpg", ".jpeg", ".png", ".bmp", ".pdf"]);
let executando = false;

function garantirPastas() {
    for (const nome of ["dados/entrada", "dados/simulacao", "dados/revisao", "dados/bloqueados", "dados/erros", "dados/auditoria", "dados/ocr-bruto"]) {
        fs.mkdirSync(path.join(RAIZ, nome), { recursive: true });
    }
}

function lerJson(arquivo, padrao = {}) {
    return fs.existsSync(arquivo) ? JSON.parse(fs.readFileSync(arquivo, "utf8")) : padrao;
}

function gravarAtomico(arquivo, dados) {
    fs.mkdirSync(path.dirname(arquivo), { recursive: true });
    const temporario = `${arquivo}.tmp`;
    fs.writeFileSync(temporario, JSON.stringify(dados, null, 2), "utf8");
    fs.renameSync(temporario, arquivo);
}

/**
 * Procura o nome de um centro de custo escrito livremente na legenda, sem o
 * rotulo "Centro de custo:". Cobre o operador que escreve so o nome do projeto
 * junto da foto (ex.: "almoco CONSOL MG-050").
 *
 * So aceita quando um unico centro de custo casa com o texto — havendo duvida,
 * devolve null e o documento segue para revisao em vez de ir para o projeto errado.
 */
function centroCustoDoTextoLivre(legenda, centros = []) {
    const texto = normalizar(legenda);
    if (!texto) return null;

    const encontrados = [];
    for (const centro of centros) {
        const termo = [centro.nome, ...(centro.apelidos || [])]
            .map(normalizar)
            .filter((nome) => nome.length >= 3 && texto.includes(nome))
            .sort((a, b) => b.length - a.length)[0];
        if (termo) encontrados.push({ centro, termo });
    }
    if (!encontrados.length) return null;

    // Vence o nome mais especifico: escrevendo "CONSOL MG-050", esse centro
    // ganha de um centro chamado apenas "Consol". So e ambiguidade de verdade
    // quando sobra um candidato que nao esta contido no vencedor — por exemplo,
    // a legenda citando "CONSOL MG-050" e "CONSOL MG-259" ao mesmo tempo.
    encontrados.sort((a, b) => b.termo.length - a.termo.length);
    const melhor = encontrados[0];
    const concorrentes = encontrados.filter((item) => String(item.centro.id) !== String(melhor.centro.id)
        && !melhor.termo.includes(item.termo));
    return concorrentes.length ? null : melhor.centro;
}

function aplicarCentroCustoPadrao(operador, meta = {}, centros = []) {
    const resultado = { ...operador };
    if (String(resultado.centro_custo_informado || "").trim()) {
        return { operador: resultado, origem: "legenda", centro: null };
    }

    // Antes de cair no padrao do grupo, tenta achar o projeto escrito na legenda.
    const noTextoLivre = centroCustoDoTextoLivre(meta.legenda, centros);
    if (noTextoLivre) {
        resultado.centro_custo_informado = noTextoLivre.nome;
        return {
            operador: resultado,
            origem: "legenda_texto_livre",
            centro: { id: String(noTextoLivre.id), nome: String(noTextoLivre.nome) },
        };
    }
    const salvo = meta.centro_custo_padrao;
    if (!salvo) return { operador: resultado, origem: null, centro: null };
    const idSalvo = typeof salvo === "object" ? String(salvo.id || "") : String(salvo);
    const nomeSalvo = typeof salvo === "object" ? String(salvo.nome || "") : String(salvo);
    const centro = centros.find((item) => idSalvo && String(item.id) === idSalvo)
        || centros.find((item) => nomeSalvo && normalizar(item.nome) === normalizar(nomeSalvo));
    if (!centro) return { operador: resultado, origem: null, centro: null };
    resultado.centro_custo_informado = centro.nome;
    return {
        operador: resultado,
        origem: "grupo_whatsapp",
        centro: { id: String(centro.id), nome: String(centro.nome) },
    };
}

/**
 * Decide a forma de pagamento final da despesa.
 *
 * Ordem: o que o operador escreveu na legenda sempre vence; sem isso, usa o
 * que foi lido no proprio comprovante. Quando o comprovante e ambiguo ou
 * divergente (ex.: cupom "dinheiro" com comprovante de cartao junto), nao
 * escolhe nada e marca para revisao humana.
 */
function resolverFormaPagamento(operador = {}, ocr = {}) {
    const informado = String(operador.conta_informada || "").trim();
    const daLegenda = informado ? resolverMetodoPagamento(informado) : null;
    const incerto = ["ambiguo", "divergente"].includes(ocr.forma_pagamento_origem);

    if (daLegenda) {
        return {
            codigo: daLegenda,
            origem: "legenda",
            conta_cartao: null,
            incerto: false,
            candidatos: ocr.forma_pagamento_candidatos || [],
        };
    }
    return {
        codigo: incerto ? null : (ocr.forma_pagamento || null),
        origem: ocr.forma_pagamento && !incerto ? `comprovante_${ocr.forma_pagamento_origem}` : (incerto ? ocr.forma_pagamento_origem : null),
        // "Inter", "Nubank" etc. na legenda descrevem a conta/cartao, nao o metodo
        conta_cartao: informado || ocr.cartao_bandeira || null,
        incerto,
        candidatos: ocr.forma_pagamento_candidatos || [],
    };
}

function moverConjunto(imagem, destino) {
    fs.mkdirSync(destino, { recursive: true });
    const base = imagem.replace(/\.[^.]+$/, "");
    for (const arquivo of [imagem, `${base}.txt`, `${base}.json`]) {
        if (fs.existsSync(arquivo)) fs.renameSync(arquivo, path.join(destino, path.basename(arquivo)));
    }
}

/**
 * Duplicidade:
 * - mesma mensagem do WhatsApp ou mesma imagem (hash) = duplicado certo (bloqueia);
 * - mesmo CNPJ + data + valor = apenas SUSPEITA (vai para revisao): dois
 *   colegas podem almocar no mesmo lugar pelo mesmo valor.
 * Arquivo sem id de mensagem (upload manual) nao entra no indice de mensagens.
 */
function registrarDuplicidade(indicePath, mensagemId, hash, fiscal) {
    const indice = lerJson(indicePath, { mensagens: {}, hashes: {}, fiscais: {} });
    const temMensagem = Boolean(mensagemId);
    const fiscalUtil = Boolean(fiscal) && !fiscal.endsWith("|0.00") && !fiscal.startsWith("|");
    const duplicado = Boolean((temMensagem && indice.mensagens[mensagemId]) || indice.hashes[hash]);
    const suspeito = !duplicado && fiscalUtil && Boolean(indice.fiscais[fiscal]);
    return { indice, duplicado, suspeito, confirmar() {
        if (temMensagem) indice.mensagens[mensagemId] = new Date().toISOString();
        indice.hashes[hash] = new Date().toISOString();
        if (fiscalUtil) indice.fiscais[fiscal] = new Date().toISOString();
        gravarAtomico(indicePath, indice);
    } };
}

const MOTIVO_SEM_COTA = "Limite do Azure do mês acabou: a foto não foi lida. Preencha valor, data, fornecedor e tipo olhando a imagem";

async function processar(imagem, opcoes, aoProcessar, { semAzure = false } = {}) {
    const base = imagem.replace(/\.[^.]+$/, "");
    const meta = lerJson(`${base}.json`, {});
    const operadorLegenda = interpretarLegenda(meta.legenda || "");
    const centrosCusto = lerJson(path.join(RAIZ, "configuracao", "centros_custo.json"), []);
    const centroContexto = aplicarCentroCustoPadrao(operadorLegenda, meta, Array.isArray(centrosCusto) ? centrosCusto : []);
    const operador = centroContexto.operador;
    let ocrCompleto;
    try {
        // Cota do mes esgotada (modo "manual"): a nota nasce sem leitura, com a
        // foto anexada, para ser preenchida a mao na Central e seguir o fluxo normal.
        if (semAzure) throw new Error(MOTIVO_SEM_COTA);
        ocrCompleto = await analisarDocumento(imagem, Number(opcoes.timeout_azure_segundos || 180));
        cotaAzure.registrar(ocrCompleto?.resposta_bruta?.analyzeResult?.pages?.length || 1, { limite: limiteAzure(opcoes) });
    } catch (erro) {
        if (/nao configurado|Azure 401|Azure 403|429|temporariamente|Tempo limite|timeout|aborted|fetch failed|ECONN|ENOTFOUND/i.test(erro.message)) throw erro;
        ocrCompleto = {
            fornecedor: null, cnpj: null, data: null, hora: null, valor: null,
            valor_origem: null, data_origem: null, confianca: 0, texto_bruto: "",
            modelo: "prebuilt-receipt", erro_leitura: erro.message, resposta_bruta: { erro: erro.message },
        };
    }
    const { resposta_bruta, ...ocr } = ocrCompleto;
    gravarAtomico(path.join(RAIZ, "dados", "ocr-bruto", `${path.parse(imagem).name}.json`), resposta_bruta);
    const classificacao = classificar(operador, ocr);
    if (centroContexto.centro) {
        classificacao.centro_custo_nome = centroContexto.centro.nome;
        classificacao.centro_custo_id = centroContexto.centro.id;
    }
    const contextoAprendizado = [ocr.nome_fantasia, ocr.produto_principal, ...(ocr.itens || []).map((item) => item.descricao), ocr.placa].filter(Boolean).join(" ");
    const aprendizado = sugerir({ legenda: meta.legenda, fornecedor: ocr.fornecedor, textoOcr: contextoAprendizado });
    const regras = lerJson(path.join(RAIZ, "configuracao", "regras.json"));
    const hash = hashArquivo(imagem);
    const fiscal = chaveFiscal(ocr);
    const duplicidade = registrarDuplicidade(path.join(RAIZ, "dados", "auditoria", "indice-duplicidade.json"), meta.id_mensagem ? String(meta.id_mensagem) : null, hash, fiscal);
    const pagamento = resolverFormaPagamento(operador, ocr);
    const validacoes = validar({ operador, ocr, classificacao, regras, duplicado: duplicidade.duplicado, suspeitaDuplicidade: duplicidade.suspeito, pagamento });
    const abastecimento = dadosAbastecimento(ocr, classificacao);
    const final = {
        versao: 1, processado_em: new Date().toISOString(), modo: opcoes.modo || "simulacao",
        origem: "whatsapp", mensagem_id: meta.id_mensagem || null, grupo_id: meta.id_grupo || null,
        recebido_em: meta.recebido_em_ms ? new Date(Number(meta.recebido_em_ms)).toISOString() : (meta.timestamp ? new Date(Number(meta.timestamp) * 1000).toISOString() : null),
        arquivo_imagem: path.basename(imagem), legenda_original: meta.legenda || null,
        operador: { remetente: meta.remetente || null, remetente_nome: meta.remetente_nome || null, ...operador, centro_custo_origem: centroContexto.origem }, ocr,
        classificacao: {
            tipo: classificacao.tipo_reconhecido?.nome || null, tipo_origem: classificacao.tipo_origem,
            categoria_nome: classificacao.categoria_nome, categoria_id: classificacao.categoria_id,
            centro_custo_nome: classificacao.centro_custo_nome, centro_custo_id: classificacao.centro_custo_id,
            centro_custo_origem: centroContexto.origem,
            veiculo: classificacao.veiculo?.nome || null, placa: classificacao.veiculo?.placa || ocr.placa || null,
        },
        aprendizado_historico: aprendizado,
        dados_abastecimento: abastecimento,
        forma_pagamento: pagamento,
        validacoes,
        rastreabilidade: { sha256: hash, chave_fiscal: fiscal },
        conta_azul: { status: "NAO_ENVIADO", protocolo: null, id_confirmado: null, descricao_sugerida: descricaoContaAzul({ legenda: meta.legenda, ocr, classificacao, pagamento }) },
    };
    // Central VMac: gera as previas por comprovante (contexto do lote, regras
    // VMac, duplicidade por documento). Opcional e isolado: se falhar, o fluxo
    // antigo continua igual. Nao lanca nada no Conta Azul.
    if (typeof opcoes.registrarNaCentral === "function") {
        try {
            final.central = opcoes.registrarNaCentral({
                arquivo: path.basename(imagem), sha256: hash, meta,
                brutoAzure: ocrCompleto.erro_leitura ? null : resposta_bruta,
                modelId: ocr.modelo, erroLeitura: ocrCompleto.erro_leitura || null, regras,
            });
        } catch (erroCentral) {
            final.central = { erro: erroCentral.message };
            console.error(`Central: nao consegui gerar a previa de ${path.basename(imagem)}: ${erroCentral.message}`);
        }
    }
    const auditoriaPath = path.join(RAIZ, "dados", "auditoria", `${path.parse(imagem).name}.json`);
    gravarAtomico(auditoriaPath, final);
    duplicidade.confirmar();
    const pasta = validacoes.bloqueado ? "bloqueados" : validacoes.revisao_necessaria ? "revisao" : "simulacao";
    const destinoPasta = path.join(RAIZ, "dados", pasta);
    moverConjunto(imagem, destinoPasta);
    const imagemMovida = path.join(destinoPasta, path.basename(imagem));
    console.log(`Pipeline: ${path.basename(imagem)} -> ${pasta.toUpperCase()}${validacoes.motivos.length ? ` (${validacoes.motivos.join(" ")})` : ""}`);
    // O que fazer depois de processar (encaminhar ao Conta AI, lancar direto) e
    // decidido por quem passou o callback — o pipeline so nao chama para
    // documento bloqueado. As ferramentas de teste nao passam callback, entao
    // nunca disparam acao financeira real.
    if (pasta !== "bloqueados" && typeof aoProcessar === "function") {
        try {
            await aoProcessar(imagemMovida, final);
        } catch (erroCallback) {
            console.error(`Pipeline: erro no callback pos-processamento: ${erroCallback.message || erroCallback}`);
        }
    }
    return final;
}

const limiteAzure = (opcoes) => (opcoes?.limite_paginas_azure_mes ?? cotaAzure.LIMITE_PADRAO);
let ultimoAvisoCota = null;

/** O que fazer com as fotos quando a cota do mes acaba: "manual" (padrao) ou "esperar". */
const modoSemCota = (opcoes) => (String(opcoes?.quando_cota_azure_acabar || "manual").toLowerCase() === "esperar" ? "esperar" : "manual");

function avisarCotaEsgotada(cota, naFila, modo = "esperar") {
    if (ultimoAvisoCota === cota.mes) return;
    ultimoAvisoCota = cota.mes;
    const texto = modo === "manual"
        ? `Limite do Azure deste mês atingido (${cota.paginas} de ${cota.limite} páginas). As fotos continuam virando nota na Central, mas sem leitura: preencha valor, data, fornecedor e tipo à mão em "Para revisar".`
        : `Limite do Azure deste mês atingido (${cota.paginas} de ${cota.limite} páginas). ${naFila} foto(s) ficam esperando e serão lidas quando o mês virar.`;
    console.warn(`Pipeline: ${texto}`);
    try { require("./notificacoes").registrar({ titulo: "Leitura de notas pausada (limite do Azure)", texto, nivel: "atencao" }); } catch (_) { /* painel sem avisos */ }
}

async function processarPendentes(pastaEntrada, opcoes, aoProcessar) {
    if (executando) return;
    executando = true;
    try {
        garantirPastas();
        const esperaComentarioMs = Math.max(0, Number(opcoes.aguardar_comentario_segundos || 0)) * 1000;
        const arquivos = fs.readdirSync(pastaEntrada).filter((nome) => {
            if (!extensoes.has(path.extname(nome).toLowerCase())) return false;
            const base = path.join(pastaEntrada, nome).replace(/\.[^.]+$/, "");
            const meta = lerJson(`${base}.json`, {});
            // A espera existe so para dar tempo de o operador mandar o comentario
            // depois da foto. Se a foto ja veio com legenda, nao ha o que esperar:
            // processa na hora.
            if (String(meta.legenda || "").trim()) return true;
            const recebidoEm = Number(meta.recebido_em_ms) || fs.statSync(path.join(pastaEntrada, nome)).mtimeMs;
            return Date.now() - recebidoEm >= esperaComentarioMs;
        });
        for (const nome of arquivos) {
            // Plano gratuito do Azure: perto do limite do mes, a foto espera na fila.
            const cota = cotaAzure.situacao({ limite: limiteAzure(opcoes) });
            const semAzure = !cota.disponivel;
            if (semAzure) {
                avisarCotaEsgotada(cota, arquivos.length, modoSemCota(opcoes));
                if (modoSemCota(opcoes) === "esperar") break;
            }
            const imagem = path.join(pastaEntrada, nome);
            try { await processar(imagem, opcoes, aoProcessar, { semAzure }); }
            catch (erro) {
                console.error(`Pipeline: erro em ${nome}: ${erro.message}`);
                const temporario = /429|temporariamente|Tempo limite|nao configurado|timeout|aborted|fetch failed|ECONN|ENOTFOUND/i.test(erro.message);
                if (!temporario) {
                    gravarAtomico(path.join(RAIZ, "dados", "auditoria", `${path.parse(nome).name}_erro.json`), {
                        arquivo: nome, ocorrido_em: new Date().toISOString(), erro: erro.message,
                    });
                    moverConjunto(imagem, path.join(RAIZ, "dados", "erros"));
                }
            }
        }
    } finally { executando = false; }
}

function iniciarPipeline(pastaEntrada, opcoes, aoProcessar) {
    if (!opcoes?.habilitado) return;
    garantirPastas();
    console.log(`Pipeline Azure ativo em modo ${String(opcoes.modo || "simulacao").toUpperCase()}. As despesas sao preparadas como PREVIA na Central; o lancamento real depende do config.`);
    const rodar = () => processarPendentes(pastaEntrada, opcoes, aoProcessar).catch((erro) => console.error("Pipeline:", erro.message));
    setTimeout(rodar, 1500);
    setInterval(rodar, Math.max(2, Number(opcoes.intervalo_segundos || 5)) * 1000);

    // Alem do ciclo periodico, reage assim que um arquivo novo aparece na pasta:
    // a foto entra em processamento praticamente no instante em que chega.
    try {
        let agendado = null;
        const vigia = fs.watch(pastaEntrada, (_evento, arquivo) => {
            if (!arquivo || !extensoes.has(path.extname(arquivo).toLowerCase())) return;
            // Pequeno atraso para o coletor terminar de gravar imagem + JSON.
            clearTimeout(agendado);
            agendado = setTimeout(rodar, 800);
        });
        // Alguns drives nao aceitam monitorar pasta e o erro chega depois, como evento:
        // sem este tratamento ele derrubava o programa inteiro.
        vigia.on("error", (erro) => {
            console.error(`Pipeline: monitoramento em tempo real desligado (${erro.message}); seguindo apenas com o ciclo periodico.`);
            try { vigia.close(); } catch (_) { /* ja fechado */ }
        });
    } catch (erro) {
        console.error(`Pipeline: nao consegui monitorar a pasta em tempo real (${erro.message}); seguindo apenas com o ciclo periodico.`);
    }
}

module.exports = { iniciarPipeline, processarPendentes, processar, modoSemCota, MOTIVO_SEM_COTA, aplicarCentroCustoPadrao, centroCustoDoTextoLivre, resolverFormaPagamento };
