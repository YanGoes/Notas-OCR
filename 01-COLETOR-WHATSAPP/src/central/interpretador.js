"use strict";

// =============================================================================
// INTERPRETADOR DE MENSAGENS DO WHATSAPP
// =============================================================================
//
// Le texto livre como os operadores realmente escrevem — sem exigir rotulos.
// Exemplos reais que precisam funcionar:
//
//   Despesas 30/09/2026        Data 01/10/2026          (Vanessa)
//   Centro de custo            Janta                    Para o projeto X a partir
//   Goinfra G.O                Lorran                   de agora utilizar C6.
//   Qtd 3 almoço               Valor R$ 37
//   Qtd 3 janta                Observações: perdi a
//   2 café                     notinha
//
// O resultado e uma INTENCAO + os dados extraidos de cada linha. Nada aqui
// decide lancamento: so organiza o que foi dito, com a origem de cada pedaco.
// =============================================================================

const { normalizar, contemTermo, dataIso, numeroMonetario } = require("./texto");
const cadastros = require("./cadastros");
const { placaDaLegenda } = require("../legenda");

const INTENCOES = Object.freeze({
    INFORMACAO_DESPESA: "INFORMACAO_DESPESA",
    INICIO_LOTE_DIARIO: "INICIO_LOTE_DIARIO",
    DEFINICAO_PROJETO: "DEFINICAO_PROJETO",
    DEFINICAO_CARTAO_POR_PROJETO: "DEFINICAO_CARTAO_POR_PROJETO",
    CORRECAO_DESPESA: "CORRECAO_DESPESA",
    QUANTIDADE_REFEICOES_OU_PESSOAS: "QUANTIDADE_REFEICOES_OU_PESSOAS",
    COBRANCA_COMPROVANTE: "COBRANCA_COMPROVANTE",
    CONFIRMACAO: "CONFIRMACAO",
    CONVERSA_IRRELEVANTE: "CONVERSA_IRRELEVANTE",
    MENSAGEM_AMBIGUA: "MENSAGEM_AMBIGUA",
    // Gerencia (Vanessa) informa centro e/ou cartao do grupo, as vezes para um periodo.
    ORIENTACAO_GERENCIA: "ORIENTACAO_GERENCIA",
    // Conta de adiantamento/reembolso ("Pix Murillo... Saldo"): nao muda contexto.
    ACERTO_FINANCEIRO: "ACERTO_FINANCEIRO",
    // "Notas a seguir sao do Everson": as proximas notas de quem escreveu vao
    // para a pessoa citada (so vale de gestor/administrativo). "Fim" encerra.
    ATRIBUICAO_OPERADOR: "ATRIBUICAO_OPERADOR",
});

// --- Atribuicao de notas a outra pessoa (23/11/2026) ---------------------------
// Ex.: "Notas a seguir lançar na conta do Everson", "notas referentes ao Everson",
// "as próximas são do Almir". Encerrar: "fim", "acabou", "pronto, terminei",
// "notas a seguir são minhas".
const RE_ATRIB_ASSUNTO = /\b(notas?|notinhas?|comprovantes?|cupons?|recibos?|despesas?|fotos?|lancamentos?|proximas?|seguintes?|a seguir|abaixo|a baixo|embaixo|em baixo)\b/;
// "a baixo", "sao de Fulano", "e para o Fulano", "agora e do Fulano" (pedido do Yan, 07/12/2026).
const RE_ATRIB_LIGACAO = /\b(a baixo|embaixo|em baixo|sao de|e de|agora (sao|e) d[eoa]|(sao|e) (para|pra|pro)( [oa])?|(notas?|fotos?|comprovantes?|despesas?) (para|pra|pro)( [oa])?|seguem? (as |os )?(notas?|comprovantes?|recibos?|cupons?|despesas?) d[oa]s?|a seguir|seguintes?|proximas?|abaixo|referentes?|referencia|sao d[oa]s?|e d[oa]|conta d[oa]|nome d[oa]|lancar (n|em nome d)[oa]|lanca (n|em nome d)[oa]|lance (n|em nome d)[oa]|pertencem|vao (pr[oa]|para [oa]|n[oa])|cair (n|na aba d)[oa]|aba d[oa]|atribuir (a|ao|para)|ir(em)? (para|pr[oa]|pra)( [oa])?|vai (para|pr[oa]|pra)( [oa])?|lancad[oa]s? (n|em nome d|na conta d|na aba d)[oa]|devem ser d[oa])\b/;
const RE_ATRIB_FIM = /^(fim|acabou|acabaram|terminou|terminei|encerra|encerrar|encerrado|encerrada|pronto)( (das|dos|de|do|da) .*| terminei| acabou| e isso)?$/;
const MESES = { janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12 };

/**
 * Dias citados na mensagem de atribuicao: "de 18/11 a 22/11" -> { de, ate };
 * "dia 20/11" / "dias 18, 19 e 20 de novembro" -> { dias: [...] };
 * "20/11 em diante" / "a partir de 20/11" -> { de }. Sem data: null.
 */
function diasDaAtribuicao(texto, referencia) {
    const normal = normalizar(String(texto || "").replace(/(\d)\/(\d)/g, "$1 barra $2"));
    const ref = new Date(referencia || Date.now());
    const iso = (dia, mes, ano) => dataComAno(`${dia}/${mes}${ano ? `/${ano}` : ""}`, ref);
    const datas = [...normal.matchAll(/\b(\d{1,2}) barra (\d{1,2})(?: barra (\d{2,4}))?\b/g)]
        .map((m) => iso(m[1], m[2], m[3] && m[3].length === 2 ? `20${m[3]}` : m[3])).filter(Boolean);
    const emDiante = /\b(em diante|a partir d[oa]?|desde)\b/.test(normal);
    if (datas.length >= 2 && /\b\d{1,2} barra \d{1,2}(?: barra \d{2,4})? (a|ate|ao) (o )?(dia )?\d/.test(normal)) {
        const [de, ate] = [datas[0], datas[1]].sort();
        return { de, ate };
    }
    if (datas.length === 1 && emDiante) return { de: datas[0] };
    if (datas.length) return { dias: [...new Set(datas)].sort() };
    // "dias 18, 19 e 20 de novembro" / "dias 18, 19 e 20" (mes atual)
    const lista = normal.match(/\bdias? ((?:\d{1,2}(?: e | )?)+)(?:de (janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro))?/);
    if (lista) {
        const mes = lista[2] ? MESES[lista[2]] : ref.getMonth() + 1;
        const dias = (lista[1].match(/\d{1,2}/g) || []).map((d) => iso(d, mes)).filter(Boolean);
        if (dias.length) return emDiante && dias.length === 1 ? { de: dias[0] } : { dias: [...new Set(dias)].sort() };
    }
    return null;
}

/** A data da nota esta dentro dos dias da atribuicao? (sem dias = sempre) */
function dataNosDias(data, periodo) {
    if (!periodo || !data) return true;
    if (periodo.dias) return periodo.dias.includes(data);
    return (!periodo.de || data >= periodo.de) && (!periodo.ate || data <= periodo.ate);
}

/** "18/11 a 22/11", "20/11", "18/11, 19/11 e 20/11", "a partir de 20/11". */
function textoDosDias(periodo) {
    if (!periodo) return "";
    const br = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
    if (periodo.dias) return periodo.dias.length === 1 ? br(periodo.dias[0]) : `${periodo.dias.slice(0, -1).map(br).join(", ")} e ${br(periodo.dias.at(-1))}`;
    if (periodo.de && periodo.ate) return `${br(periodo.de)} a ${br(periodo.ate)}`;
    return periodo.de ? `a partir de ${br(periodo.de)}` : "";
}

const RE_ATRIB_MINHAS = /\b(a seguir|seguintes|proximas|abaixo|a baixo|embaixo|em baixo)\b.*\b(sao minhas|minhas|meu nome|minha conta)\b/;

/**
 * Pessoa a quem as proximas notas devem ir. { pessoa_id } | { encerrar: true } | null.
 * So texto curto (ate ~25 palavras), sem foto, com o nome de uma pessoa do cadastro.
 */
function atribuicaoNaFrase(cad, texto) {
    const normal = normalizar(texto);
    // Datas nao contam no tamanho: "notas a seguir do Everson" + 15 datas (23/11/2026) e curta.
    if (!normal || normal.split(" ").filter((palavra) => !/^\d+$/.test(palavra)).length > 25) return null;
    if (RE_ATRIB_FIM.test(normal) || RE_ATRIB_MINHAS.test(normal)) return { encerrar: true };
    // "notas do Everson" + lista de datas, texto curto: tambem e atribuicao
    // ("as notas do Everson estao erradas" nao: sem datas / texto comprido).
    const palavras = normal.split(" ").filter((palavra) => !/^\d+$/.test(palavra));
    const listaDeDatas = /\b\d{1,2} \d{1,2}\b/.test(normal) && palavras.length <= 6 && /\b(notas?|comprovantes?|despesas?) d[oa]s? /.test(normal);
    if (!RE_ATRIB_ASSUNTO.test(normal) || !(RE_ATRIB_LIGACAO.test(normal) || listaDeDatas)) return null;
    const citadas = (cad?.pessoas || []).filter((pessoa) => pessoa.papel !== "INSTITUCIONAL" && [pessoa.nome, normalizar(pessoa.nome).split(" ")[0], ...(pessoa.apelidos || [])]
        .some((nome) => nome && contemTermo(normal, nome)));
    const unicas = [...new Map(citadas.map((pessoa) => [pessoa.id, pessoa])).values()];
    return unicas.length === 1 ? { pessoa_id: unicas[0].id, nome: unicas[0].nome } : null;
}

/** Quem pode mandar as notas para outra pessoa: gestores e administrativo (Yan, Vanessa, Rodrigo...). */
function podeAtribuir(pessoa) {
    return Boolean(pessoa && (["ADMINISTRATIVO", "GESTOR"].includes(pessoa.papel) || pessoa.autoridade_financeira));
}

// Tipos de despesa reconhecidos no texto do operador (palavra inteira).
const TIPOS_TEXTO = [
    { tipo: "CAFE_DA_MANHA", termos: ["cafe da manha", "cafe", "cafes", "desjejum"] },
    { tipo: "ALMOCO", termos: ["almoco", "almocos"] },
    { tipo: "JANTAR", termos: ["jantar", "janta", "jantas", "jantares"] },
    { tipo: "LANCHE", termos: ["lanche", "lanches"] },
    { tipo: "ABASTECIMENTO", termos: ["abastecimento", "abastecimentos", "combustivel", "gasolina", "etanol", "diesel", "gerador"] },
    { tipo: "AGUA", termos: ["agua", "aguas", "agua mineral", "fardo de agua"] },
    { tipo: "HOSPEDAGEM", termos: ["hospedagem", "hospedagens", "hotel", "hoteis", "pousada", "diaria", "diarias"] },
    { tipo: "PEDAGIO", termos: ["pedagio", "pedagios"] },
    { tipo: "ESTACIONAMENTO", termos: ["estacionamento", "estacionamentos"] },
    { tipo: "MANUTENCAO", termos: ["manutencao", "manutencoes", "oficina", "mecanico", "mecanica", "borracharia", "troca de oleo", "pneu", "pneus", "freio", "freios", "autopecas", "auto pecas"] },
    { tipo: "TRANSPORTE", termos: ["uber", "taxi", "corrida de uber", "corrida"] },
    // Refeicao sem dizer qual: o tipo exato sai da nota (horario/lote).
    { tipo: "REFEICAO", termos: ["restaurante", "refeicao", "refeicoes", "alimentacao", "lanchonete", "comida", "marmita", "self service"] },
];

// Tipos em que o numero junto do tipo e a quantidade de PESSOAS ("Almoço 3",
// "Qtd 3 almoço"), como combinado com os operadores em 14/10/2026.
const TIPOS_COM_PESSOAS = new Set(["CAFE_DA_MANHA", "ALMOCO", "JANTAR", "LANCHE", "HOSPEDAGEM", "REFEICAO"]);

function tipoDoTexto(texto) {
    for (const { tipo, termos } of TIPOS_TEXTO) if (termos.some((termo) => contemTermo(texto, termo))) return tipo;
    return null;
}

const RE_MERCADO_LIVRE = /\b(?:mercado\s*livre|mercadolivre|ebazar)\b/;
const RE_MERCADO_LIVRE_G = /\b(?:mercado\s*livre|mercadolivre|ebazar)\b/gi;
const RE_PALAVRAS_DE_LIGACAO = /\b(?:compras?|pedidos?|do|da|de|no|na|em|pelo|pela|via|site|app|aplicativo)\b/g;
// Linha que so diz que a despesa e do escritorio/administrativo (texto ja normalizado, sem acento).
const RE_DESTINO_ESCRITORIO = /^(?:(?:despesas?|compras?|gastos?|notas?)\s+)?(?:(?:do|de|da|para|pro|pra|no|na)\s+)?(?:(?:o|a)\s+)?(?:escritorio|administrativ[oa]s?|administracao)$/;
const RE_DATA = /\b(\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2}))\b/;
const RE_ROTULO_CENTRO = /^\s*(?:centro\s*(?:de\s*)?custos?|projeto|obra|cc)\b\s*[:\-,.]?\s*(.*)$/i;
// "Qtd 3 almoço" e tambem "Qtd 3+3 hospedagem" (soma: 2 quartos de 3 = 6 pessoas).
const RE_QUANTIDADE = /^\s*(?:qtd\.?|qtde\.?|quantidade)?\s*[:\-]?\s*(\d{1,3}(?:\s*\+\s*\d{1,3})*)\s*[x-]?\s+(.+)$/i;
/** "3" -> 3; "3+3" -> 6. */
const somaDaQuantidade = (texto) => String(texto).split("+").reduce((total, parte) => total + Number(parte.trim() || 0), 0);
const RE_QTD_SEM_NUMERO = /^\s*(?:qtd\.?|qtde\.?|quantidade)\s*[:\-]?\s*(\D.*)$/i;
const RE_PESSOAS = /(\d{1,3})\s*(?:pessoas?|pessoa|pax|funcionarios?|colaboradores?)\b/i;
// Formato com rotulo, como no padrao pedido aos operadores: "Pessoas: 4", "Qtd de pessoas: 4".
const RE_PESSOAS_ROTULO = /^\s*(?:(?:qtd\.?|qtde\.?|quantidade|n[ºo°]?)\s*(?:de\s*)?)?(?:pessoas?|pax|funcionarios?|colaboradores?)\s*[:\-=]\s*(\d{1,3})\b/i;
const RE_VALOR = /^\s*valor\s*[:\-]?\s*(?:r\$)?\s*([\d.,]+)/i;
const RE_OBS = /^\s*(?:observa[cç](?:[aã]o|[oõ]es)|obs\.?)\s*[:,\-]?\s*(.*)$/i;
const RE_PAGAMENTO = /^\s*(?:pagamento|forma\s*de\s*pagamento|conta\/?cart[aã]o|cart[aã]o(?:\s+de\s+(?:cr[eé]dito|d[eé]bito))?|conta|banco)\s*[:\-]\s*(.+)$/i;
// Legenda no padrao novo: "Almoço 3" (tipo + pessoas).
const RE_TIPO_NUMERO = /^([^\d]+?)\s*[:\-x]?\s*(\d{1,2})$/i;
const RE_DINHEIRO = /^\s*r\$\s*([\d.,]+)\s*$/i;
const RE_MATERIAL = /^\s*(?:materia(?:l|is)|ferragens?|ferramentas?)\b\s*(?:de\s+campo\b)?\s*[:\-]?\s*(.*)$/i;
const RE_PREFIXO_CORRECAO = /^\s*corre[cç][aã]o\s*[:\-]?\s*/i;
// "do dia 08/10 ao dia 15/10", "de 08/10 a 15/10", "08/10 até 15/10/2026".
const RE_PERIODO = /(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s*(?:a|ao|at[eé])\s*(?:o\s+)?(?:dia\s+)?(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)/i;
// Separador de partes na mesma linha: "Almoço 3 - Pix Murilo".
const RE_SEPARADOR = /\s+[-–—]\s+/;
const RE_SEM_COMPROVANTE = /\b(perdi|perdeu|sem)\s+(a\s+)?(nota|notinha|comprovante|cupom|recibo)\b|\bnota\s+perdida\b/i;
// Pago pelo proprio operador (vai para a observacao do lancamento, para reembolsar).
const RE_REEMBOLSO = /\b(reembols\w*|ressarc\w*|do\s+(meu\s+|proprio\s+|próprio\s+)?bolso|paguei|pago\s+por\s+mim|meu\s+cart[aã]o|cart[aã]o\s+pessoal|minha\s+conta|dinheiro\s+pr[oó]prio)\b/i;
// "Parcelado 3x", "parcelado em 3 vezes" (orientacao da Vanessa, 06/11/2026: nao
// e pra escrever o parcelamento na descricao, mas a IA ainda precisa avisar o
// revisor para lancar com o parcelamento nativo do Conta Azul).
const RE_PARCELADO = /\bparcelad\w*\b(?:\s*(?:em|de)?\s*(\d{1,2})\s*(?:x\b|vezes\b)?)?/i;

/** "08/10" sem ano: usa o ano da mensagem (ex.: nota de dezembro mandada em janeiro = ano anterior). */
function dataComAno(texto, referencia) {
    const completa = dataIso(texto);
    if (completa) return completa;
    const achado = String(texto || "").match(/^(\d{1,2})\/(\d{1,2})$/);
    if (!achado) return null;
    const ref = new Date(referencia || Date.now());
    let ano = ref.getUTCFullYear();
    if (Number(achado[2]) - (ref.getUTCMonth() + 1) > 6) ano -= 1;
    return dataIso(achado[1] + "/" + achado[2] + "/" + ano);
}

/** "Pix Murilo", "Pix (Murilo)", "Pix do Murilo" -> "Murilo". */
function pagadorDoPix(segmento) {
    const resto = String(segmento || "").replace(/\bpix\b/i, "").replace(/[()]/g, " ")
        .replace(/^\s*(?:de|do|da|via|pelo|pela)\s+/i, "").replace(/\s+/g, " ").trim();
    return resto && !/\d/.test(resto) && resto.split(" ").length <= 3 ? resto : null;
}

function metodoExcepcional(texto) {
    if (contemTermo(texto, "pix")) return "PIX";
    if (contemTermo(texto, "dinheiro") || contemTermo(texto, "especie")) return "DINHEIRO";
    if (contemTermo(texto, "debito")) return "CARTAO_DEBITO";
    // "Crédito" sem dizer o banco: cartao de credito, banco a confirmar.
    if (contemTermo(texto, "credito")) return "CARTAO_CREDITO";
    return null;
}

// "Banco e o C6 Bank", "banco: C6 Bank", "C6 Bank" sem dizer cartao/credito:
// e PIX pelo banco C6, nao o cartao de credito C6 (a regras-vmac decide entre
// a conta C6 LP ou C6 SN, conforme quem mandou — orientacao da Vanessa, 06/11/2026).
const RE_BANCO_C6 = /\bbanco\b.{0,15}\bc6\b|\bc6\s*bank\b/i;
const RE_CARTAO_OU_CREDITO = /\bcart[aã]o|cr[eé]dito|d[eé]bito\b/i;

/** Pagamento declarado em uma linha: cartao do cadastro ou metodo excepcional. */
function pagamentoDaLinha(cad, linha) {
    if (RE_BANCO_C6.test(linha) && !RE_CARTAO_OU_CREDITO.test(linha)) return { forma: "PIX", cartao: null, rotulo: "PIX" };
    const cartao = cadastros.resolverCartao(cad, linha);
    if (cartao) return { forma: cartao.forma_pagamento, cartao: cartao.codigo, rotulo: cartao.rotulo };
    const metodo = metodoExcepcional(linha);
    return metodo ? { forma: metodo, cartao: null, rotulo: metodo } : null;
}

// Cabecalho da mensagem do dia: "Despesas", "Despesa", "Despesasm" (digitado errado), "Data", "Dia".
const RE_CABECALHO_DIA = /^(despes\w*|data|dia)\b/i;

/** A linha e cartao/pagamento, data ou quantidade de um tipo — nao um nome de centro. */
function linhaDeOutroAssunto(cad, linha, normal) {
    if (RE_DATA.test(linha) || RE_PAGAMENTO.test(linha)) return true;
    const quantidade = linha.match(RE_QUANTIDADE);
    if (quantidade && tipoDoTexto(quantidade[2])) return true;
    if (cadastros.pareceProjeto(cad, linha)) return false;
    const pagamento = pagamentoDaLinha(cad, linha);
    return Boolean(pagamento && (/^(cart[aã]o|cr[eé]dito|d[eé]bito|pix|dinheiro)\b/i.test(linha) || normal.split(" ").length <= 3));
}

/**
 * Le cada linha da mensagem e extrai o que ela diz.
 * @returns {object} dados extraidos, com `linhas_nao_entendidas` para auditoria
 */
// ---------------------------------------------------------------------------
// Pessoas pelos nomes (legenda, mensagem depois da foto ou escrito na nota)
// ---------------------------------------------------------------------------
const RE_INICIO_NOMES = /^(?:ja\s+(?:ta|esta)|pessoas?|comeram|comemos|foram|eram|com|hospedes?|quem\s+comeu)\b\s*[:\-]?\s*/;
// Palavras comuns que aparecem em legenda mas nao sao nome de ninguem.
const NAO_NOMES = new Set(["nota", "notas", "despesa", "despesas", "cartao", "credito", "debito", "inter", "nubank", "pix", "obs", "total",
    "pago", "paga", "dia", "hoje", "ontem", "obrigado", "obrigada", "valeu", "ok", "sim", "nao", "rio", "dutra", "sp", "rj", "mg", "pr",
    "centro", "custo", "projeto", "escritorio", "carro", "veiculo", "posto", "loja", "lanchonete", "restaurante", "padaria", "hotel"]);
const RE_PESSOAS_CURTO = /^(\d{1,2})\s*p(?:ess)?\.?$/i;

function nomesConhecidos(cad) {
    const nomes = new Set();
    for (const p of cad?.pessoas || []) {
        for (const nome of [p.nome, ...(p.apelidos || [])].filter(Boolean)) {
            const n = normalizar(nome);
            nomes.add(n);
            nomes.add(n.split(" ")[0]);
        }
    }
    return nomes;
}

/**
 * Lista de nomes de pessoas na linha (separados por "/", virgula, "+" ou "e"), ou
 * null. Pelo menos um nome tem de ser de alguem do cadastro (ou serem 2+ nomes
 * proprios com letra maiuscula), para "SP / rio Dutra" ou "Mercado / cafe" nao
 * virarem pessoas. `aceitarUmNome`: um nome sozinho conta (escrito a mao na nota).
 */
function nomesNaLinha(cad, linha, { aceitarUmNome = false } = {}) {
    const bruta = String(linha || "").trim();
    if (!bruta || /\d/.test(bruta)) return null;
    const semInicio = bruta.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(new RegExp(RE_INICIO_NOMES.source, "i"), "");
    const partes = semInicio.split(/\s*(?:\/|,|;|\+|&|\s+e\s+)\s*/i).map((p) => p.trim()).filter(Boolean);
    if (!partes.length || partes.length > 12) return null;
    const conhecidos = nomesConhecidos(cad);
    const ehPalavraDeNome = (p) => {
        const n = normalizar(p);
        return /^[a-z]+(?: [a-z]+)?$/.test(n) && n.length >= 3 && !NAO_NOMES.has(n) && !n.split(" ").some((w) => NAO_NOMES.has(w)) && !tipoDoTexto(p);
    };
    if (!partes.every(ehPalavraDeNome)) return null;
    const conhecido = partes.some((p) => conhecidos.has(normalizar(p)) || conhecidos.has(normalizar(p).split(" ")[0]));
    const maiusculas = partes.every((p) => /^[A-ZÀ-Ý]/.test(p));
    if (partes.length === 1 && !aceitarUmNome) return null;
    // Escrito a mao: a leitura erra maiuscula/minuscula ("bito formano" = um nome, #776).
    const nomeEscritoAMao = aceitarUmNome && (maiusculas || partes.every((p) => normalizar(p).length >= 4));
    if (!conhecido && !(maiusculas && partes.length >= 2) && !nomeEscritoAMao) return null;
    return partes;
}

function extrair(cad, texto, { nomeRemetente = "", pessoa = null, referencia = null, manuscrito = false } = {}) {
    const dados = {
        data_declarada: null, projeto_texto: null, pagamento: null, valor_declarado: null,
        tipos: [], quantidades: [], pessoas: null, observacoes: [], itens_citados: [],
        sem_comprovante: false, placa: null, litros: null, odometro: null, linhas_nao_entendidas: [],
    };
    const linhas = [];
    let proximaInteira = false;
    const complementos = new Set();
    for (const bruta of String(texto || "").split(/\r?\n/)) {
        let linha = bruta.trim();
        if (RE_PREFIXO_CORRECAO.test(linha)) {
            dados.correcao = true;
            linha = linha.replace(RE_PREFIXO_CORRECAO, "").trim();
        }
        if (!linha) continue;
        const periodo = linha.match(RE_PERIODO);
        if (periodo) {
            const de = dataComAno(periodo[1], referencia);
            const ate = dataComAno(periodo[2], referencia);
            if (de && ate) {
                dados.periodo = { de, ate };
                continue;
            }
        }
        // Nome de centro tem " - " ("IMTRAFF - MT FWD"): linha rotulada, linha logo
        // depois de "Centro de custo" sozinho ou nome igual a um projeto vai inteira.
        const rotuloCentro = linha.match(RE_ROTULO_CENTRO);
        if (rotuloCentro || proximaInteira || RE_PAGAMENTO.test(linha) || RE_OBS.test(linha) || cadastros.pareceProjeto(cad, linha, pessoa)) {
            linhas.push(linha);
            proximaInteira = Boolean(rotuloCentro && !rotuloCentro[1].trim());
            continue;
        }
        // "Almoço 3 - Pix Murilo": cada parte e lida como uma linha.
        // So a PRIMEIRA parte define o tipo; as outras sao descricao ou pagamento
        // ("Manutenção - filtro de combustível" nao vira abastecimento).
        const partes = linha.split(RE_SEPARADOR).map((parte) => parte.trim()).filter(Boolean);
        partes.forEach((parte, indice) => { if (indice > 0) complementos.add(linhas.length + indice); });
        linhas.push(...partes);
    }
    let aguardandoProjeto = false;

    for (const [indiceLinha, linha] of linhas.entries()) {
        const complemento = complementos.has(indiceLinha);
        const normal = normalizar(linha);
        if (!normal) continue;

        // Nome do proprio remetente repetido na mensagem ("Lorran").
        if (nomeRemetente && normal === normalizar(nomeRemetente)) continue;

        const data = linha.match(RE_DATA);
        // "Despesas 13/11", "Despesasm 13/11/2026" (erro de digitacao), "Data", "Dia".
        if (data && RE_CABECALHO_DIA.test(normal)) {
            dados.data_declarada = dataIso(data[1]);
            continue;
        }
        if (data && normal.replace(/\d/g, "").trim() === "") {
            dados.data_declarada = dataIso(data[1]);
            continue;
        }

        const centro = linha.match(RE_ROTULO_CENTRO);
        if (centro) {
            if (centro[1].trim()) dados.projeto_texto = centro[1].trim();
            else aguardandoProjeto = true;
            continue;
        }
        // Linha depois de "Centro de custo" sozinho e o centro — a nao ser que seja
        // claramente outra coisa (cartao, data, "Qtd 3 janta"): ai ela e lida pelo
        // que e e o centro fica para a proxima linha ("Centro de custo / Cartão
        // inter credito / SP / deslocamento", Almir 13/11/2026).
        if (aguardandoProjeto && !linhaDeOutroAssunto(cad, linha, normal)) {
            dados.projeto_texto = linha;
            aguardandoProjeto = false;
            continue;
        }

        // "mercado livre" escrito pelo operador: e o FORNECEDOR (a nota do marketplace traz a
        // razao social de quem vendeu: "LTDA", "Saida"...). Sozinha, a linha nao vira descricao.
        if (RE_MERCADO_LIVRE.test(normal)) {
            dados.fornecedor_texto = "MERCADO LIVRE";
            if (!normalizar(linha.replace(RE_MERCADO_LIVRE_G, " ")).replace(RE_PALAVRAS_DE_LIGACAO, " ").trim()) continue;
        }
        // "Despesa escritório", "para o escritório", "administrativo": centro administrativo (LP).
        if (RE_DESTINO_ESCRITORIO.test(normal)) {
            dados.escritorio = true;
            if (!dados.projeto_texto) dados.projeto_texto = "Escritório";
            continue;
        }

        if (contemTermo(linha, "gerador")) dados.gerador = true;
        const parcelado = linha.match(RE_PARCELADO);
        if (parcelado) dados.parcelas = { quantidade: Number(parcelado[1]) || null, texto: linha };
        if (RE_REEMBOLSO.test(linha)) {
            dados.reembolso = true;
            dados.reembolso_texto = [dados.reembolso_texto, linha].filter(Boolean).join(" / ");
            if (/^\s*(reembols\w*|ressarc\w*)\s*[:.!-]?\s*$/i.test(linha)) continue;
        }

        if (RE_SEM_COMPROVANTE.test(linha)) {
            dados.sem_comprovante = true;
            if (!normalizar(linha.replace(RE_SEM_COMPROVANTE, ""))) continue;
        }

        const dinheiro = linha.match(RE_DINHEIRO);
        if (dinheiro) {
            dados.valor_declarado = numeroMonetario(dinheiro[1]);
            continue;
        }

        const material = linha.match(RE_MATERIAL);
        if (material) {
            dados.material = true;
            if (material[1].trim()) dados.observacoes.push(material[1].trim());
            continue;
        }

        // Dados de abastecimento digitados (opcionais): so complementam a leitura da nota.
        const placa = placaDaLegenda(linha);
        if (placa && !dados.placa) dados.placa = placa;
        const litros = linha.match(/(\d{1,3}[.,]\d{1,3})\s*(?:l|lts?|litros)\b/i);
        if (litros && !dados.litros) dados.litros = Number(litros[1].replace(",", "."));
        const odometro = linha.match(/\b(?:od|km|h?od[oô]metro)\s*:?\s*(\d{1,3}(?:\.\d{3})+|\d{4,7})\b/i);
        if (odometro && !dados.odometro) dados.odometro = Number(odometro[1].replace(/\D/g, ""));
        if ((placa || litros || odometro) && normalizar(linha).split(" ").length <= 6
            && !tipoDoTexto(linha) && !cadastros.pareceProjeto(cad, linha, pessoa)) continue;

        const obs = linha.match(RE_OBS);
        if (obs) {
            const conteudo = obs[1].trim();
            if (conteudo && !/^s\s*\/?\s*a$/i.test(conteudo)) {
                dados.observacoes.push(conteudo);
                // "Obs:" escrito pelo operador tambem vai para a observacao do lancamento.
                dados.obs_rotuladas = [...(dados.obs_rotuladas || []), conteudo];
            }
            continue;
        }

        const valor = linha.match(RE_VALOR);
        if (valor) {
            dados.valor_declarado = numeroMonetario(valor[1]);
            continue;
        }

        const pagamentoRotulado = linha.match(RE_PAGAMENTO);
        const pagamento = pagamentoDaLinha(cad, pagamentoRotulado ? pagamentoRotulado[1] : linha);
        if (pagamento && (pagamentoRotulado || /^(cr[eé]dito|pix|dinheiro|d[eé]bito)/i.test(linha) || normal.split(" ").length <= 3)) {
            dados.pagamento = pagamento;
            const pagador = pagamento.forma === "PIX" ? pagadorDoPix(pagamentoRotulado ? pagamentoRotulado[1] : linha) : null;
            if (pagador) dados.pagamento.pagador = pagador;
            continue;
        }
        // Pix no meio da frase ("foi pago no Pix que o Murilo fez"): vale o Pix
        // e a frase continua sendo lida (vira observacao).
        if (!dados.pagamento && contemTermo(linha, "pix")) dados.pagamento = { forma: "PIX", cartao: null, rotulo: "PIX" };

        const pessoas = linha.match(RE_PESSOAS) || linha.match(RE_PESSOAS_ROTULO);
        if (pessoas) {
            dados.pessoas = { quantidade: Number(pessoas[1]), tipo: tipoDoTexto(linha), semantica: "PESSOAS", origem: "texto" };
            const tipo = tipoDoTexto(linha);
            if (tipo && !dados.tipos.includes(tipo)) dados.tipos.push(tipo);
            continue;
        }

        // "3p" / "3 p" / "3 pess" sozinho na linha (comum escrito a mao na nota) = 3 pessoas.
        const pessoasCurto = linha.match(RE_PESSOAS_CURTO);
        if (pessoasCurto && !dados.pessoas) {
            dados.pessoas = { quantidade: Number(pessoasCurto[1]), tipo: null, semantica: "PESSOAS", origem: "texto" };
            continue;
        }

        const quantidade = linha.match(RE_QUANTIDADE);
        if (quantidade) {
            const tipo = tipoDoTexto(quantidade[2]);
            if (tipo) {
                // "Qtd 3 almoço" = 3 PESSOAS (definido pela VMac em 14/10/2026).
                // Em abastecimento/pedagio o numero nao diz pessoas.
                dados.quantidades.push({ tipo, quantidade: somaDaQuantidade(quantidade[1]), semantica: TIPOS_COM_PESSOAS.has(tipo) ? "PESSOAS" : "QUANTIDADE", texto: linha });
            } else {
                dados.itens_citados.push({ descricao: quantidade[2].trim(), quantidade: somaDaQuantidade(quantidade[1]), texto: linha });
            }
            continue;
        }
        const qtdSemNumero = linha.match(RE_QTD_SEM_NUMERO);
        if (qtdSemNumero) {
            dados.itens_citados.push({ descricao: qtdSemNumero[1].trim(), quantidade: null, texto: linha });
            continue;
        }

        // Veiculo citado pelo nome ("Fiat Scudo"): nunca e projeto.
        const veiculo = cadastros.resolverVeiculoPorTexto(cad, linha);
        if (veiculo.status !== "DESCONHECIDO") {
            dados.veiculo_texto = linha;
            if (veiculo.veiculo && !dados.placa) dados.placa = veiculo.veiculo.placa;
            continue;
        }

        const tipoNumero = linha.match(RE_TIPO_NUMERO);
        const tipoComNumero = !complemento && tipoNumero && normalizar(tipoNumero[1]).split(" ").length <= 4 ? tipoDoTexto(tipoNumero[1]) : null;
        if (tipoComNumero) {
            if (!dados.tipos.includes(tipoComNumero)) dados.tipos.push(tipoComNumero);
            if (tipoComNumero === "AGUA") dados.quantidade_agua = Number(tipoNumero[2]);
            if (TIPOS_COM_PESSOAS.has(tipoComNumero)) {
                dados.pessoas = { quantidade: Number(tipoNumero[2]), tipo: tipoComNumero, semantica: "PESSOAS", origem: "texto" };
            }
            continue;
        }

        const tipo = complemento ? null : tipoDoTexto(linha);
        if (tipo && normal.split(" ").length <= 4) {
            if (!dados.tipos.includes(tipo)) dados.tipos.push(tipo);
            continue;
        }

        // Quem comeu/dormiu, pelos NOMES: "Já tá Almir / barba" = 2 pessoas,
        // "Gustavo/Everson/Guilherme" = 3 (pedido do Yan, 14/12/2026). So na legenda e
        // nas mensagens: nome ESCRITO NA NOTA quase sempre e de quem atendeu (garcom,
        // caixa: "Lucio", "Flavia"), medido em 253 notas aprovadas.
        const nomes = !dados.pessoas && !manuscrito ? nomesNaLinha(cad, linha) : null;
        if (nomes) {
            dados.pessoas = { quantidade: nomes.length, tipo: null, semantica: "PESSOAS", origem: "nomes", nomes };
            continue;
        }

        // Linha solta que corresponde a um projeto do cadastro ("Goinfra G.O").
        if (!dados.projeto_texto && cadastros.pareceProjeto(cad, linha, pessoa)) {
            dados.projeto_texto = linha;
            continue;
        }

        // Assinatura: o operador escreve o proprio nome ("Lorran") na mensagem.
        const nomesDoRemetente = [pessoa?.nome, nomeRemetente, String(nomeRemetente || "").split(" ")[0]].filter(Boolean).map(normalizar);
        if (nomesDoRemetente.includes(normalizar(linha))) {
            dados.assinatura = linha;
            continue;
        }

        dados.linhas_nao_entendidas.push(linha);
    }

    // Cabecalho "Despesas 06/10/2026" seguido de uma linha solta: na pratica
    // e o projeto escrito sem rotulo ("GOINFRA FWD"). Fica como texto do
    // projeto; se nao casar com o cadastro, a despesa vai para revisao.
    const comecaComData = linhas.length && RE_CABECALHO_DIA.test(normalizar(linhas[0])) && dados.data_declarada;
    if (!dados.projeto_texto && comecaComData && dados.linhas_nao_entendidas.length) {
        const candidata = dados.linhas_nao_entendidas.find((linha) => normalizar(linha).split(" ").length <= 8);
        if (candidata) {
            dados.projeto_texto = candidata;
            dados.projeto_inferido_por_posicao = true;
            dados.linhas_nao_entendidas = dados.linhas_nao_entendidas.filter((linha) => linha !== candidata);
        }
    }
    // Escrito a mao na nota: "02 almoço", "3 janTas", "6 Refeição", "Referente à 02 refeições"
    // = pessoas da refeicao (o garcom anota quantas refeicoes serviu).
    if (manuscrito && !dados.pessoas) {
        const refeicao = (dados.quantidades || []).find((q) => TIPOS_COM_PESSOAS.has(q.tipo) || q.tipo === "REFEICAO")
            || (dados.itens_citados || []).map((i) => ({ ...i, tipo: tipoDoTexto(i.descricao) })).find((i) => i.tipo && (TIPOS_COM_PESSOAS.has(i.tipo) || i.tipo === "REFEICAO"));
        const porExtenso = String(texto || "").match(/\b(?:referente\s+a\s+)?0?(\d{1,2})\s+(?:refei[cç](?:ao|oes|ões|ão)|almo[cç]os?|jantas?|jantares|lanches?|caf[eé]s?|marmitas?)\b/i);
        const quantidade = Number(refeicao?.quantidade) || Number(porExtenso?.[1]) || null;
        if (quantidade && quantidade <= 20) {
            dados.pessoas = { quantidade, tipo: refeicao?.tipo && refeicao.tipo !== "REFEICAO" ? refeicao.tipo : null, semantica: "PESSOAS", origem: "refeicoes_escritas_na_nota" };
        }
    }
    return dados;
}

const RE_AGRADECIMENTO = /^(ok+|okay|blz|beleza|obrigad[oa]s?|obg|valeu|vlw|show|perfeito|certo|top|bom dia|boa tarde|boa noite|👍|🙏|✅)\b/i;
const RE_COBRANCA = /\b(falta(m|ram)?|cad[eê]|mand(a|em|ar)|envi(a|em|ar)|aguardando)\b.*\b(nota|notas|notinha|comprovante|comprovantes|cupom|cupons|recibo)/i;
const RE_VIGENCIA = /\b(a\s+partir\s+de|daqui\s+(pra|para)\s+frente|agora|sempre|utiliz(ar|em)|us(ar|em)|passa(r|m)?\s+a)\b/i;
const RE_ACERTO = /\b(saldo|reembolso|adiantamento|total\s+das\s+despesas|acerto\s+de\s+contas)\b/i;
const RE_CORRECAO = /\b(era|e)\s+(.+?)\s+e\s+n[aã]o\s+(.+)|\bn[aã]o\s+(era|e)\s+(.+?),?\s+(era|e|mas)\s+(.+)|\bcorrig|\berrad[oa]\b/i;

/**
 * Classifica a mensagem e extrai os dados.
 *
 * @param {object} cad — cadastros carregados
 * @param {object} mensagem
 * @param {string} mensagem.texto
 * @param {boolean} [mensagem.temMidia] — mensagem e legenda de uma foto
 * @param {object} [mensagem.pessoa] — pessoa identificada (pode ser null)
 * @param {string} [mensagem.nomeRemetente]
 */
function interpretar(cad, { texto = "", temMidia = false, pessoa = null, nomeRemetente = "", referencia = null } = {}) {
    const bruto = String(texto || "").trim();
    const dados = extrair(cad, bruto, { nomeRemetente: pessoa?.nome || nomeRemetente, pessoa, referencia });
    // Na legenda da foto (ou numa despesa sem nota / correcao) o texto livre e a
    // descricao do que foi comprado: "Água e gelo para o trecho".
    if ((temMidia || dados.sem_comprovante || dados.correcao) && dados.linhas_nao_entendidas.length) {
        dados.observacoes.push(...dados.linhas_nao_entendidas);
        dados.linhas_nao_entendidas = [];
    }
    const normal = normalizar(bruto);
    const autoridade = Boolean(pessoa?.autoridade_financeira);
    const resultado = (intencao, extra = {}) => ({ intencao, dados, autoridade_financeira: autoridade, ...extra });

    if (!bruto) return resultado(temMidia ? INTENCOES.INFORMACAO_DESPESA : INTENCOES.CONVERSA_IRRELEVANTE);

    // "Notas a seguir são do Everson" (antes de tudo: cita nome e pode citar projeto).
    if (!temMidia) {
        const atribuicao = atribuicaoNaFrase(cad, bruto);
        // "Fim"/"pronto" so encerra para quem pode atribuir (operador diz "pronto" toda hora).
        if (atribuicao && !(atribuicao.encerrar && !podeAtribuir(pessoa))) {
            if (!atribuicao.encerrar) {
                const dias = diasDaAtribuicao(bruto, referencia);
                if (dias) atribuicao.dias = dias;
            }
            dados.atribuicao = atribuicao;
            return resultado(INTENCOES.ATRIBUICAO_OPERADOR, { exige_autoridade: true, autorizada: podeAtribuir(pessoa) });
        }
    }

    // Instrucao de cartao por projeto: so vale de quem tem autoridade financeira.
    const cartaoNaFrase = dados.pagamento?.cartao ? dados.pagamento : pagamentoDaLinha(cad, bruto);
    if (!temMidia && cartaoNaFrase?.cartao && RE_VIGENCIA.test(bruto)) {
        dados.pagamento = cartaoNaFrase;
        const projetoTexto = limparProjetoDaFrase(dados.projeto_texto) || projetoNaFrase(cad, bruto);
        if (projetoTexto) {
            dados.projeto_texto = projetoTexto;
            return resultado(INTENCOES.DEFINICAO_CARTAO_POR_PROJETO, { exige_autoridade: true, autorizada: autoridade });
        }
    }

    if (!temMidia && !dados.sem_comprovante && RE_ACERTO.test(bruto)) return resultado(INTENCOES.ACERTO_FINANCEIRO);
    if ((dados.correcao || RE_CORRECAO.test(bruto)) && !temMidia && bruto.length < 400) return resultado(INTENCOES.CORRECAO_DESPESA);

    // Gerencia informando centro e/ou cartao no grupo do operador (ex.: Vanessa:
    // "Despesas do dia 08/10 ao dia 15/10: Centro de Custo: X / Cartão: Inter").
    if (!temMidia && autoridade && (dados.projeto_texto || dados.pagamento?.cartao)
        && !dados.quantidades.length && dados.valor_declarado === null && !dados.sem_comprovante) {
        return resultado(INTENCOES.ORIENTACAO_GERENCIA);
    }
    if (!temMidia && RE_COBRANCA.test(bruto)) return resultado(INTENCOES.COBRANCA_COMPROVANTE);
    if (!temMidia && RE_AGRADECIMENTO.test(normal) && normal.split(" ").length <= 6) {
        return resultado(/^(ok|okay|blz|beleza|certo|perfeito|✅|👍)/i.test(normal) ? INTENCOES.CONFIRMACAO : INTENCOES.CONVERSA_IRRELEVANTE);
    }

    if (temMidia) return resultado(INTENCOES.INFORMACAO_DESPESA);

    const temValor = dados.valor_declarado !== null;
    const temLote = dados.quantidades.length > 0 || dados.itens_citados.length > 0
        || (dados.data_declarada && !temValor && (dados.projeto_texto || dados.pagamento || dados.tipos.length));
    if (dados.sem_comprovante || (temValor && (dados.tipos.length || dados.data_declarada))) {
        return resultado(INTENCOES.INFORMACAO_DESPESA);
    }
    if (temLote) return resultado(INTENCOES.INICIO_LOTE_DIARIO);
    if (dados.projeto_texto) return resultado(INTENCOES.DEFINICAO_PROJETO);
    if (dados.pessoas) return resultado(INTENCOES.QUANTIDADE_REFEICOES_OU_PESSOAS);
    if (dados.pagamento || dados.data_declarada || dados.tipos.length) return resultado(INTENCOES.MENSAGEM_AMBIGUA);
    return resultado(INTENCOES.CONVERSA_IRRELEVANTE);
}

/** "Goinfra fwd agora vai no Inter" -> "Goinfra fwd". */
function limparProjetoDaFrase(texto) {
    if (!texto) return null;
    const limpo = String(texto)
        .split(/\s+(?:a\s+partir|daqui|utiliz\w*|us(?:ar|em|e)|passa\w*|agora|sempre|vai|vao|fica|deve\w*|no\s+cart|com\s+o?\s*cart|no\s+cr[eé]d)\b|[,.;]/i)[0]
        .trim();
    return limpo || null;
}

/** Procura, dentro de uma frase, o trecho que corresponde a um projeto do cadastro. */
function projetoNaFrase(cad, frase) {
    const projetos = cadastros.projetosComId(cad).filter((projeto) => projeto.ativo !== false);
    const achados = projetos.filter((projeto) => [projeto.nome_oficial, ...(projeto.apelidos || [])]
        .some((nome) => contemTermo(frase, nome)));
    if (achados.length === 1) return achados[0].nome_oficial;
    const depoisDeProjeto = String(frase).match(/\bprojeto\s+(.+?)(?:\s+(?:a\s+partir|daqui|utiliz|us(?:ar|em)|passa|agora|,|\.|$))/i);
    return depoisDeProjeto ? depoisDeProjeto[1].trim() : null;
}

module.exports = { interpretar, extrair, nomesNaLinha, tipoDoTexto, pagamentoDaLinha, atribuicaoNaFrase, podeAtribuir, diasDaAtribuicao, dataNosDias, textoDosDias, INTENCOES };
