"use strict";

const fs = require("fs");
const path = require("path");
const { carregarEnv } = require("./env");

const RAIZ = path.resolve(__dirname, "..");
const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const UFS = "AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO";
const INTERMEDIARIOS_PAGAMENTO = /\b(?:stone|cielo|pagbank|pagseguro|rede|getnet|sumup|safrapay|mercado\s*pago|ton|bin)\b/i;
const CODIGOS_UF_NFE = {
    11: "RO", 12: "AC", 13: "AM", 14: "RR", 15: "PA", 16: "AP", 17: "TO",
    21: "MA", 22: "PI", 23: "CE", 24: "RN", 25: "PB", 26: "PE", 27: "AL", 28: "SE", 29: "BA",
    31: "MG", 32: "ES", 33: "RJ", 35: "SP", 41: "PR", 42: "SC", 43: "RS",
    50: "MS", 51: "MT", 52: "GO", 53: "DF",
};

function configuracaoAzure() {
    const env = carregarEnv(RAIZ);
    const endpoint = String(env.AZURE_DOCUMENT_ENDPOINT || "").replace(/\/$/, "");
    const key = env.AZURE_DOCUMENT_KEY;
    const modelId = env.AZURE_DOCUMENT_MODEL_ID || "prebuilt-receipt";
    if (!endpoint || !key || endpoint.includes("seu-recurso") || key.startsWith("cole_")) throw new Error("Azure nao configurado: preencha AZURE_DOCUMENT_ENDPOINT e AZURE_DOCUMENT_KEY no .env.");
    return { endpoint, key, modelId, apiVersion: "2024-11-30" };
}

async function fetchComRetry(url, opcoes, tentativas = 5) {
    let ultimoErro;
    for (let tentativa = 1; tentativa <= tentativas; tentativa += 1) {
        try {
            // Sem limite de tempo, uma conexao pendurada travava o pipeline inteiro.
            const resposta = await fetch(url, { ...opcoes, signal: AbortSignal.timeout(90000) });
            if (resposta.status !== 429 && resposta.status < 500) return resposta;
            const retryAfter = Number(resposta.headers.get("retry-after") || tentativa * 2);
            ultimoErro = new Error(`Azure temporariamente indisponivel (${resposta.status}).`);
            await esperar(Math.min(retryAfter, 30) * 1000);
        } catch (erro) {
            ultimoErro = erro;
            if (tentativa < tentativas) await esperar(tentativa * 2000);
        }
    }
    throw ultimoErro;
}

function dataExiste(ano, mes, dia) {
    const data = new Date(Date.UTC(ano, mes - 1, dia));
    return data.getUTCFullYear() === ano && data.getUTCMonth() === mes - 1 && data.getUTCDate() === dia;
}

function normalizarData(valor) {
    const texto = String(valor || "").trim();
    let achado = texto.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (achado && dataExiste(Number(achado[1]), Number(achado[2]), Number(achado[3]))) return texto;

    achado = texto.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2}|\d{4})$/);
    if (achado) {
        const ano = achado[3].length === 2 ? 2000 + Number(achado[3]) : Number(achado[3]);
        const mes = Number(achado[2]);
        const dia = Number(achado[1]);
        if (dataExiste(ano, mes, dia)) return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
    }

    const meses = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
    achado = texto.match(/^(\d{1,2})[\/-]([A-Z]{3})[\/-](\d{2}|\d{4})$/i);
    if (achado && meses[achado[2].toLowerCase()]) {
        const ano = achado[3].length === 2 ? 2000 + Number(achado[3]) : Number(achado[3]);
        const mes = meses[achado[2].toLowerCase()];
        const dia = Number(achado[1]);
        if (dataExiste(ano, mes, dia)) return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
    }
    return null;
}

function valorCampo(campo) {
    if (!campo) return null;
    if (campo.type === "currency" || campo.valueCurrency !== undefined) {
        const valor = Number(campo.valueCurrency?.amount);
        return Number.isFinite(valor) && valor > 0 ? valor : null;
    }
    if (campo.valueNumber !== undefined) {
        const valor = Number(campo.valueNumber);
        return Number.isFinite(valor) ? valor : null;
    }
    if (campo.type === "date" || campo.valueDate !== undefined) {
        return normalizarData(campo.valueDate) || normalizarData(campo.content);
    }
    if (campo.type === "time" || campo.valueTime !== undefined) {
        const valor = String(campo.valueTime || campo.content || "").trim();
        const partes = valor.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
        if (!partes || Number(partes[1]) > 23 || Number(partes[2]) > 59 || Number(partes[3] || 0) > 59) return null;
        return `${String(partes[1]).padStart(2, "0")}:${partes[2]}:${partes[3] || "00"}`;
    }
    for (const chave of ["valueString", "content"]) {
        if (campo[chave] !== undefined && campo[chave] !== null) return campo[chave];
    }
    return null;
}

function confiancaMinima(campos) {
    const confiancas = Object.values(campos || {}).map((campo) => Number(campo?.confidence)).filter(Number.isFinite);
    return confiancas.length ? Math.min(...confiancas) : 0;
}

function normalizarBusca(valor) {
    return String(valor || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function digitoCnpj(base) {
    let peso = base.length - 7;
    let soma = 0;
    for (const digito of base) {
        soma += Number(digito) * peso;
        peso -= 1;
        if (peso < 2) peso = 9;
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
}

function cnpjValido(valor) {
    const cnpj = String(valor || "").replace(/\D/g, "");
    if (cnpj.length !== 14 || /^(\d)\1{13}$/.test(cnpj)) return false;
    return Number(cnpj[12]) === digitoCnpj(cnpj.slice(0, 12)) && Number(cnpj[13]) === digitoCnpj(cnpj.slice(0, 13));
}

function candidatosCnpj(texto) {
    const candidatos = [];
    const regex = /\b\d{2}(?:[.\t ]?\d{3}){2}[\t ]*\/?[\t ]*\d{4}[\t ]*(?:-|[\t ])?[\t ]*\d{2}\b/g;
    for (const achado of String(texto || "").matchAll(regex)) {
        const valor = achado[0].replace(/\D/g, "");
        if (valor.length === 14) candidatos.push({ valor, indice: achado.index, valido: cnpjValido(valor) });
    }
    return candidatos;
}

function cnpjDoTexto(texto, fornecedor = "") {
    // O CNPJ da propria VMac (cliente) nunca e o do fornecedor.
    const candidatos = candidatosCnpj(texto).filter((item) => !EMPRESA_PROPRIA_CNPJS.has(item.valor));
    if (!candidatos.length) return null;
    const validos = candidatos.some((item) => item.valido) ? candidatos.filter((item) => item.valido) : candidatos;
    const referencia = String(fornecedor || "").trim();
    if (!referencia) return validos[0].valor;

    const textoMinusculo = String(texto || "").toLocaleLowerCase("pt-BR");
    const referenciaMinuscula = referencia.toLocaleLowerCase("pt-BR");
    const posicoes = [];
    let inicio = 0;
    while ((inicio = textoMinusculo.indexOf(referenciaMinuscula, inicio)) !== -1) {
        posicoes.push(inicio);
        inicio += Math.max(referenciaMinuscula.length, 1);
    }
    if (!posicoes.length) return validos[0].valor;

    return validos.map((candidato) => {
        let score = candidato.valido ? 1000 : 0;
        for (const posicao of posicoes) {
            const fimFornecedor = posicao + referencia.length;
            const distancia = candidato.indice - fimFornecedor;
            if (distancia >= 0 && distancia <= 250) score = Math.max(score, 1500 - distancia);
            else if (distancia < 0 && distancia >= -150) score = Math.max(score, 1250 + distancia);
        }
        return { ...candidato, score };
    }).sort((a, b) => b.score - a.score || a.indice - b.indice)[0].valor;
}

function chaveNfeValida(chave) {
    const digitos = String(chave || "").replace(/\D/g, "");
    if (digitos.length !== 44) return false;
    let peso = 2;
    let soma = 0;
    for (let indice = 42; indice >= 0; indice -= 1) {
        soma += Number(digitos[indice]) * peso;
        peso = peso === 9 ? 2 : peso + 1;
    }
    const resto = soma % 11;
    const verificador = resto === 0 || resto === 1 ? 0 : 11 - resto;
    return Number(digitos[43]) === verificador;
}

function dadosChaveFiscalDoTexto(texto) {
    const candidatos = [];
    const regexAgrupada = /\b(?:\d{4}[\t ]*){5,11}\b/g;
    const regexContinua = /\b\d{20,44}\b/g;
    for (const regex of [regexAgrupada, regexContinua]) {
        for (const achado of String(texto || "").matchAll(regex)) {
            const digitos = achado[0].replace(/\D/g, "");
            if (digitos.length < 20 || digitos.length > 44) continue;
            const estado = CODIGOS_UF_NFE[digitos.slice(0, 2)];
            const mes = Number(digitos.slice(4, 6));
            const cnpjLido = digitos.slice(6, 20);
            const contexto = String(texto || "").slice(Math.max(0, achado.index - 180), achado.index).toLowerCase();
            const contextoFiscal = /chave\s+de\s+acesso|nf-?c?e/.test(contexto);
            if (mes < 1 || mes > 12 || (!contextoFiscal && !estado && !cnpjValido(cnpjLido))) continue;
            const score = (contextoFiscal ? 100 : 0) + digitos.length;
            candidatos.push({
                chave: chaveNfeValida(digitos) ? digitos : null,
                chave_prefixo: digitos,
                cnpj: cnpjValido(cnpjLido) ? cnpjLido : null,
                cnpj_lido: cnpjLido,
                estado: estado || null,
                ano_mes: `20${digitos.slice(2, 4)}-${digitos.slice(4, 6)}`,
                score,
            });
        }
    }
    return candidatos.sort((a, b) => b.score - a.score || b.chave_prefixo.length - a.chave_prefixo.length)[0] || null;
}

function cnpjReconciliadoComChave(texto, chaveFiscal) {
    if (chaveFiscal?.cnpj) return chaveFiscal.cnpj;
    const lido = String(chaveFiscal?.cnpj_lido || "");
    if (lido.length !== 14) return null;
    const candidatos = candidatosCnpj(texto).filter((item) => item.valido).map((item) => ({
        ...item,
        diferencas: [...item.valor].filter((digito, indice) => digito !== lido[indice]).length,
    })).sort((a, b) => a.diferencas - b.diferencas || a.indice - b.indice);
    return candidatos[0]?.diferencas <= 2 ? candidatos[0].valor : null;
}

function limparNomeEmpresa(linha) {
    return String(linha || "")
        .replace(/\s*[-–—]?\s*CNPJ\s*[:.]?.*$/i, "")
        .replace(/^[^\p{L}]*/u, "")
        .replace(/\s{2,}/g, " ")
        .trim();
}

function nomeEmpresaDoTexto(texto, cnpjReferencia = "") {
    const linhas = String(texto || "").split(/\r?\n/);
    const candidatos = [];
    let deslocamento = 0;
    for (const linha of linhas) {
        const nome = limparNomeEmpresa(linha);
        const possuiFormaSocietaria = /\b(?:LTDA|EIRELI|EPP|ME|S\/?A)\b/i.test(nome);
        const possuiRamo = /\b(?:panificadora|confeitaria|restaurante|lanchonete|hotel|pousada|drogaria|farmacia|posto)\b/i.test(nome);
        const boilerplate = /documento\s+emitido|simples\s+nacional|consumidor|nota\s+fiscal|forma\s+de\s+pagamento/i.test(nome) || ehEmpresaPropria(nome);
        if (nome.length >= 4 && nome.length <= 100 && !boilerplate && (possuiFormaSocietaria || possuiRamo)) {
            let score = (possuiFormaSocietaria ? 5 : 0) + (possuiRamo ? 3 : 0) + (/CNPJ/i.test(linha) ? 4 : 0);
            const cnpjsProximos = candidatosCnpj(String(texto || "").slice(deslocamento, deslocamento + linha.length + 180));
            if (cnpjsProximos.length) score += 2;
            if (cnpjReferencia && cnpjsProximos.some((item) => item.valor === cnpjReferencia)) score += 10;
            candidatos.push({ nome, score, indice: deslocamento });
        }
        deslocamento += linha.length + 1;
    }
    return candidatos.sort((a, b) => b.score - a.score || a.indice - b.indice)[0]?.nome || null;
}

// A propria VMac aparece nas notas como CLIENTE (tomador da NFS-e, "EMPRESA:"
// no recibo do hotel). Nunca e o fornecedor.
const EMPRESA_PROPRIA_CNPJS = new Set(["33229221000195"]);
const RE_EMPRESA_PROPRIA = /\bv\s*\.?\s*mac\b|\bvm\s+engenharia\b/i;
const ehEmpresaPropria = (nome) => RE_EMPRESA_PROPRIA.test(normalizarBusca(nome));

/** NFS-e: o fornecedor e o PRESTADOR ("Razao Social" logo depois de "PRESTADOR DE SERVICOS"). */
function prestadorNfse(texto) {
    const linhas = String(texto || "").split(/\r?\n/).map((linha) => linha.trim());
    const inicio = linhas.findIndex((linha) => /prestador\s+de\s+servi/i.test(linha));
    if (inicio < 0) return null;
    const fim = linhas.findIndex((linha, i) => i > inicio && /tomador\s+de\s+servi/i.test(linha));
    const trecho = linhas.slice(inicio + 1, fim > inicio ? fim : inicio + 15);
    const rotulo = trecho.findIndex((linha) => /^(?:nome\s*\/\s*)?raz[aã]o\s+social$/i.test(linha));
    const nome = rotulo >= 0 ? trecho[rotulo + 1] : null;
    return nome && !ehEmpresaPropria(nome) ? limparNomeEmpresa(nome) : null;
}

function fornecedorDoTexto(texto, fornecedorEstruturado = "", cnpjFiscal = "") {
    const prestador = prestadorNfse(texto);
    if (prestador) return prestador;
    const estruturado = String(fornecedorEstruturado || "").replace(/\s+/g, " ").trim();
    const estruturadoValido = estruturado && !ehEmpresaPropria(estruturado);
    if (estruturadoValido && !INTERMEDIARIOS_PAGAMENTO.test(normalizarBusca(estruturado))) return estruturado;
    return nomeEmpresaDoTexto(texto, cnpjFiscal) || (estruturadoValido ? estruturado : null);
}

function numeroMonetario(texto) {
    const limpo = String(texto).replace(/[^\d,.-]/g, "");
    const normalizado = limpo.includes(",") ? limpo.replace(/\./g, "").replace(",", ".") : limpo;
    const valor = Number(normalizado);
    return Number.isFinite(valor) && valor > 0 ? valor : null;
}

/** Quantas vezes o valor ("350.49") aparece como dinheiro no texto, fora de tributos/troco. */
function vezesNoTexto(linhas, valorFixo) {
    let vezes = 0;
    for (const linha of linhas) {
        if (/tribut|impost|troco|ibpt|desconto/i.test(linha)) continue;
        for (const achado of linha.matchAll(/\d{1,3}(?:\.\d{3})*,\d{2}(?!\d)|\d+\.\d{2}(?!\d)/g)) {
            const valor = numeroMonetario(achado[0].includes(",") ? achado[0] : achado[0].replace(".", ","));
            if (valor !== null && valor.toFixed(2) === valorFixo) vezes += 1;
        }
    }
    return vezes;
}

// Nivel do rotulo: 0 = "valor/total a pagar" (o que foi cobrado), 1 = "valor
// pago", 2 = "valor total"/"total" (pode ser o bruto, antes do desconto).
function nivelDoRotuloTotal(linha) {
    if (/a\s*pagar/i.test(linha)) return 0;
    if (/valor\s*pago/i.test(linha)) return 1;
    return 2;
}

function detalhesValorDoTexto(texto) {
    const candidatos = [];
    const linhas = String(texto || "").split(/\r?\n/);
    for (let indice = 0; indice < linhas.length; indice += 1) {
        const linha = linhas[indice];
        if (!/(valor\s*(total|a\s*pagar|pago)|\btotal\b\s*(geral|a\s*pagar)?|vlr\s*total)/i.test(linha)) continue;
        if (/tribut|impost|troco|desconto|taxa|ibpt/i.test(linha)) continue;
        const nivel = nivelDoRotuloTotal(linha);
        const valores = linha.match(/(?:R\$\s*)?\d{1,3}(?:\.\d{3})*,\d{2}|R\$\s*\d+(?:[.,]\d{2})?/gi) || [];
        for (const encontrado of valores) {
            const valor = numeroMonetario(encontrado);
            if (valor !== null) candidatos.push({ valor, nivel });
        }
        if (!valores.length && indice + 1 < linhas.length && !/tribut|impost|troco|desconto|taxa|ibpt/i.test(linhas[indice + 1])) {
            const valorSeguinte = linhas[indice + 1].match(/^(?:R\$\s*)?(\d{1,7}(?:[.,]\d{2}))\s*$/i);
            const valor = valorSeguinte ? numeroMonetario(valorSeguinte[1]) : null;
            if (valor !== null) candidatos.push({ valor, nivel });
        }
    }
    const unicos = [...new Set(candidatos.map((c) => c.valor.toFixed(2)))];
    if (unicos.length === 1) return { valor: Number(unicos[0]), confianca: 0.97, origem: "rotulo_total" };
    if (unicos.length > 1) {
        // Totais diferentes (ex.: desconto no combustivel: "Valor total 406,45"
        // e "Valor a Pagar 350,49"). Vale o que foi cobrado — "a pagar", senao
        // "valor pago" —, desde que seja um so e nao passe do total bruto (assim
        // "valor pago 100,00" com troco nunca vira a despesa).
        const totais = candidatos.filter((c) => c.nivel === 2).map((c) => c.valor);
        const tetoTotal = totais.length ? Math.min(...totais) : Infinity;
        for (const nivel of [0, 1]) {
            const doNivel = [...new Set(candidatos.filter((c) => c.nivel === nivel).map((c) => c.valor.toFixed(2)))];
            if (doNivel.length !== 1) continue;
            const valor = Number(doNivel[0]);
            if (valor > tetoTotal + 0.005) continue;
            return { valor, confianca: 0.9, origem: nivel === 0 ? "rotulo_a_pagar" : "rotulo_valor_pago" };
        }
        // Desempate: o total que mais se repete na nota (o valor cobrado aparece
        // no total, no "a pagar", no "valor pago" e na via do cartao; um total
        // mal lido ou uma linha perdida aparece uma vez so).
        const repeticoes = unicos.map((valor) => ({ valor: Number(valor), vezes: vezesNoTexto(linhas, valor) }))
            .sort((a, b) => b.vezes - a.vezes);
        if (repeticoes[0].vezes >= 2 && repeticoes[0].vezes > repeticoes[1].vezes) {
            return { valor: repeticoes[0].valor, confianca: 0.85, origem: "total_mais_repetido" };
        }
        return { valor: null, confianca: 0, origem: null };
    }

    const valoresComCifrao = [];
    for (const linha of linhas) {
        if (/tribut|impost|troco|desconto|taxa|ibpt|acrescimo|juros/i.test(linha)) continue;
        const regex = /R\$\s*(\d{1,7}(?:[.,]\d{2}))/gi;
        for (const achado of linha.matchAll(regex)) {
            const valor = numeroMonetario(achado[1]);
            if (valor !== null) valoresComCifrao.push(valor);
        }
    }
    const unicosComCifrao = [...new Set(valoresComCifrao.map((valor) => valor.toFixed(2)))];
    return unicosComCifrao.length === 1
        ? { valor: Number(unicosComCifrao[0]), confianca: 0.95, origem: "valor_com_cifrao_unico" }
        : { valor: null, confianca: 0, origem: null };
}

function valorDoTexto(texto) {
    return detalhesValorDoTexto(texto).valor;
}

function dataDoTexto(texto, { ate = null } = {}) {
    const conteudo = String(texto || "");
    const candidatos = [];
    const regex = /\b\d{1,2}[\/-](?:\d{1,2}|[A-Z]{3})[\/-](?:\d{2}|\d{4})\b/gi;
    for (const achado of conteudo.matchAll(regex)) {
        const data = normalizarData(achado[0]);
        if (!data || (ate && data > ate)) continue;
        const contexto = conteudo.slice(Math.max(0, achado.index - 60), achado.index + achado[0].length + 60);
        let score = achado[0].match(/\d{4}\b/) ? 3 : 1;
        if (/emiss[aã]o|autoriza[cç][aã]o|nf-?c?e|pedido|compra/i.test(contexto)) score += 3;
        candidatos.push({ data, score, indice: achado.index });
    }
    const agrupados = new Map();
    for (const candidato of candidatos) {
        const atual = agrupados.get(candidato.data) || { ...candidato, ocorrencias: 0, score: 0 };
        atual.ocorrencias += 1;
        atual.score += candidato.score;
        atual.indice = Math.min(atual.indice, candidato.indice);
        agrupados.set(candidato.data, atual);
    }
    return [...agrupados.values()].sort((a, b) => b.score - a.score || b.ocorrencias - a.ocorrencias || a.indice - b.indice)[0]?.data || null;
}

function ocorrenciasDataNoTexto(texto, dataReferencia) {
    let ocorrencias = 0;
    const regex = /\b\d{1,2}[\/-](?:\d{1,2}|[A-Z]{3})[\/-](?:\d{2}|\d{4})\b/gi;
    for (const achado of String(texto || "").matchAll(regex)) {
        if (normalizarData(achado[0]) === dataReferencia) ocorrencias += 1;
    }
    return ocorrencias;
}

function nomeFantasiaDoTexto(texto, fornecedor = "") {
    const linhas = String(texto || "").split(/\r?\n/).map((linha) => linha.trim()).filter(Boolean);
    const padrao = /^(?:p?osto|hotel|pousada|restaurante|churrascaria|padaria|panificadora|confeitaria|lanchonete|drogaria|farmacia)\b/i;
    let nome = linhas.map(limparNomeEmpresa).find((linha) => padrao.test(linha) && normalizarBusca(linha) !== normalizarBusca(fornecedor)) || null;
    if (/^osto\b/i.test(nome || "")) nome = `P${nome}`;
    return nome;
}

// Trocas tipicas do OCR em placa: nas posicoes que so podem ser NUMERO
// (4a, 6a e 7a) letra parecida vira digito; nas 3 primeiras, o contrario.
const LETRA_PARA_DIGITO = { O: "0", Q: "0", D: "0", I: "1", L: "1", Z: "2", S: "5", B: "8", G: "6", T: "7" };
const DIGITO_PARA_LETRA = { 0: "O", 1: "I", 2: "Z", 5: "S", 8: "B", 6: "G" };
// Rotulo "PLACA" lido torto: FLACA, PIACA, PLAGA, P1ACA...
const RE_PLACA_ROTULADA = /\b[PF][LI1|][AÁ4][CGÇ][AÁ4]\s*[:.\-]?\s*([A-Z0-9]{3})[ \t-]?([A-Z0-9]{4})(?![A-Z0-9])/gi;

/** Corrige trocas de OCR numa placa de 7 caracteres. Devolve null se nao virar placa valida. */
function corrigirPlaca(bruta) {
    const s = String(bruta || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (s.length !== 7) return null;
    const c = [...s];
    for (const i of [0, 1, 2]) c[i] = DIGITO_PARA_LETRA[c[i]] || c[i];
    for (const i of [3, 5, 6]) c[i] = LETRA_PARA_DIGITO[c[i]] || c[i];
    const placa = c.join("");
    return /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(placa) ? placa : null;
}

/**
 * Placa lida, com o texto original. `corrigida` diz se houve troca de OCR;
 * `bruta` sobra mesmo quando nao deu para corrigir (a Central compara com a frota).
 */
function placaDetalhada(texto) {
    const rotuladas = new Map();
    for (const achado of String(texto || "").matchAll(RE_PLACA_ROTULADA)) {
        const bruta = `${achado[1]}${achado[2]}`.toUpperCase();
        rotuladas.set(bruta, corrigirPlaca(bruta));
    }
    const corrigidas = new Set([...rotuladas.values()].filter(Boolean));
    if (corrigidas.size === 1) {
        const placa = [...corrigidas][0];
        const bruta = [...rotuladas.entries()].find(([, valor]) => valor === placa)[0];
        return { placa: `${placa.slice(0, 3)}-${placa.slice(3)}`, bruta, corrigida: bruta !== placa, origem: "rotulo_placa" };
    }
    if (corrigidas.size > 1) return { placa: null, bruta: null, corrigida: false, origem: "varias_placas", candidatas: [...corrigidas] };
    const semCorrecao = placaDoTextoSemRotulo(texto);
    if (semCorrecao) return { placa: semCorrecao, bruta: semCorrecao.replace("-", ""), corrigida: false, origem: "sequencia_com_cara_de_placa" };
    const ilegivel = [...rotuladas.keys()][0] || null;
    return { placa: null, bruta: ilegivel, corrigida: false, origem: ilegivel ? "rotulo_placa_ilegivel" : null };
}

function placaDoTexto(texto) {
    return placaDetalhada(texto).placa;
}

function placaDoTextoSemRotulo(texto) {
    const bruto = String(texto || "");

    // Sem o rotulo "Placa:", so aceita quando o comprovante tem exatamente uma
    // sequencia com cara de placa (antiga ABC1234 ou Mercosul ABC1D23), em
    // caixa alta como e impresso. Duas ou mais = ambiguo, nao arrisca.
    const candidatos = new Set();
    for (const achado of bruto.matchAll(/(?<![A-Z0-9])([A-Z]{3})[-\s]?([0-9][A-Z0-9][0-9]{2})(?![A-Z0-9])/g)) {
        candidatos.add(`${achado[1]}-${achado[2]}`);
    }
    return candidatos.size === 1 ? [...candidatos][0] : null;
}

/**
 * Litragem lida direto do texto, para quando o Azure nao devolve o item
 * estruturado com unidade em litros. Aceita apenas quando ha um unico
 * numero seguido de L/LT/LITROS no comprovante.
 */
function litragemDoTexto(texto) {
    const candidatos = new Set();
    for (const achado of String(texto || "").matchAll(/(\d{1,3}(?:[.,]\d{1,3})?)\s*(?:L|LT|LTS|LITROS?)\b(?![\wÀ-ÿ])/gi)) {
        const numero = Number(String(achado[1]).replace(",", "."));
        if (Number.isFinite(numero) && numero > 0 && numero <= 999) candidatos.add(numero);
    }
    return candidatos.size === 1 ? [...candidatos][0] : null;
}

/**
 * Hodometro (km do painel do veiculo) lido na nota.
 *
 * Cuidado com o endereco do posto: "ROD BR-116 KM 245" e o km da rodovia, nao
 * o hodometro. Por isso linhas de endereco sao ignoradas, valores abaixo de
 * 1.000 sao descartados e, havendo dois hodometros diferentes, nao escolhe.
 */
const RE_LINHA_ENDERECO = /\b(rod(ovia)?\.?|br\s*-?\s*\d{3}|av(enida)?\.?|rua|estrada|anel\s+vi[aá]rio|end(ere[cç]o)?)\b/i;
// "ORODOVIA MG 050 00 KM 3715" (#478: letra grudada antes de RODOVIA) e rodovia
// estadual ("MG 050", "MT 010", "SP 191"): tambem e endereco, o km e da estrada.
const RE_ENDERECO_EXTRA = /rodovia|\b(?:ac|al|ap|am|ba|ce|df|es|go|ma|mt|ms|mg|pa|pb|pr|pe|pi|rj|rn|rs|ro|rr|sc|sp|se|to)\s*-?\s*\d{3}\s+(?:\d{2}\s+)?km\b/i;
const ehLinhaDeEndereco = (linha) => RE_LINHA_ENDERECO.test(linha) || RE_ENDERECO_EXTRA.test(linha);

// Rotulo + numero. Entre o rotulo e o numero aceita espacos e pontuacao em
// sequencia ("Km .: 53832", posto Campo Limpo/MT, #502/#539 — antes so aceitava
// UM sinal e o km ficava sem ler). "KH" = KM com o M lido como H (#504).
const RE_ROTULO_ODOMETRO = /\b(?:h?od[oô]metro|odom\.?|k[mh]\s*(?:atual|veic(?:ulo)?|rodados?)?|quilometragem|od|h\.?m\.?)[\s:.\-]*(\d{1,3}(?:[.\s]\d{3})+|\d{4,7})(?:[.,]\d{1,2})?(?!\d)/gi;

/** Hodometros com rotulo numa linha (linha de endereco nao conta). */
function odometrosDaLinha(linha) {
    if (ehLinhaDeEndereco(linha)) return [];
    const achados = [];
    for (const achado of String(linha || "").matchAll(RE_ROTULO_ODOMETRO)) {
        const numero = Number(achado[1].replace(/\D/g, ""));
        if (numero >= 1000 && numero <= 9999999) achados.push(numero);
    }
    return achados;
}

/**
 * Hodometro com a origem. Rotulos aceitos: hodometro, odometro, odom, od, km,
 * km atual, quilometragem, HM. Aceita centavos impressos ("191 482,00").
 * Sem rotulo, so aceita um numero SOZINHO na linha colada a linha da placa
 * (o posto imprime "166759" e embaixo "JKM0196") — marcado para conferencia.
 */
function odometroDetalhado(texto) {
    const linhas = String(texto || "").split(/\r?\n/);
    const candidatos = new Set();
    for (const linha of linhas) for (const numero of odometrosDaLinha(linha)) candidatos.add(numero);
    if (candidatos.size === 1) return { valor: [...candidatos][0], origem: "rotulo_hodometro" };
    if (candidatos.size > 1) return { valor: null, origem: "varios_hodometros", candidatos: [...candidatos] };

    const rotuloPlaca = new RegExp(RE_PLACA_ROTULADA.source, "i"); // sem /g: nao guarda estado entre linhas
    const ehLinhaDePlaca = (linha) => rotuloPlaca.test(linha) || /^\s*[A-Z]{3}[-\s]?[0-9][A-Z0-9][0-9]{2}\s*$/.test(linha);
    const soltos = new Set();
    linhas.forEach((linha, i) => {
        if (!ehLinhaDePlaca(linha)) return;
        for (const vizinha of [linhas[i - 1], linhas[i + 1], linhas[i - 2], linhas[i + 2]]) {
            const achado = String(vizinha || "").trim().match(/^(\d{1,3}(?:\.\d{3})+|\d{4,7})$/);
            if (!achado) continue;
            const numero = Number(achado[1].replace(/\D/g, ""));
            if (numero >= 1000 && numero <= 2000000) soltos.add(numero);
        }
    });
    if (soltos.size === 1) return { valor: [...soltos][0], origem: "numero_ao_lado_da_placa" };
    return { valor: null, origem: null };
}

function odometroDoTexto(texto) {
    return odometroDetalhado(texto).valor;
}

/**
 * Litragem no formato de NFC-e de posto: "24.510 x 6,29" (QTDE x UNITARIO),
 * logo abaixo/ao lado do combustivel. So aceita um unico candidato.
 */
function litragemQtdeVezesUnitario(texto) {
    const linhas = String(texto || "").split(/\r?\n/);
    const candidatos = new Set();
    linhas.forEach((linha, indice) => {
        const achado = linha.match(/\b(\d{1,3}[.,]\d{3})\s*[xX]\s*\d{1,2}[.,:]\d{2,3}\b/);
        if (!achado) return;
        const vizinhanca = linhas.slice(Math.max(0, indice - 3), indice + 1).join(" ");
        if (!/gasolina|etanol|alcool|álcool|diesel|gnv|combust/i.test(vizinhanca)) return;
        candidatos.add(Number(achado[1].replace(",", ".")));
    });
    return candidatos.size === 1 ? [...candidatos][0] : null;
}

// ---------------------------------------------------------------------------
// Alternativas para os litros e o horario (pedido do Yan, 24/12/2026): quando a
// linha do combustivel nao foi lida (tapada pelo comprovante do cartao, amassada),
// o cupom do posto costuma trazer os litros em outros dois lugares.
// ---------------------------------------------------------------------------

/** "211.666,382" / "258771.934" / "211666,382" -> numero (ultimo separador = decimal). */
function numeroComDecimais(texto) {
    const t = String(texto || "").replace(/\s/g, "");
    const m = t.match(/^(\d[\d.,]*?)[.,](\d{1,3})$/);
    return m ? Number(`${m[1].replace(/[.,]/g, "")}.${m[2]}`) : Number(t.replace(/[.,]/g, ""));
}

/** Preco por litro plausivel (combustivel, ARLA): confirma que o numero achado e mesmo litragem. */
const precoPlausivel = (litros, valor) => !(Number(valor) > 0) || (valor / litros >= 2.5 && valor / litros <= 12);

/**
 * Encerrante da bomba: "EI:211666,382 EF:211697,540", "vEncIni: 258771.934 vEncFin: 258796.519",
 * "ENC. INICIAL ... ENC. FINAL ...". Litros = final - inicial (exato, 3 casas).
 */
function litrosDoEncerrante(texto, valor = null) {
    const t = String(texto || "");
    const NUM = String.raw`(\d{1,3}(?:[.\s]?\d{3}){0,3}[.,]\d{1,3})`;
    const ini = t.match(new RegExp(String.raw`(?:\bEI|\bvEncIni|\bENC(?:ERRANTE)?\.?\s*INI(?:CIAL)?)\s*[:=.]?\s*` + NUM, "i"));
    const fim = t.match(new RegExp(String.raw`(?:\bEF|\bvEncFin|\bENC(?:ERRANTE)?\.?\s*FIN(?:AL)?)\s*[:=.]?\s*` + NUM, "i"));
    if (!ini || !fim) return null;
    const litros = Math.round((numeroComDecimais(fim[1]) - numeroComDecimais(ini[1])) * 1000) / 1000;
    return litros >= 0.5 && litros <= 400 && precoPlausivel(litros, valor) ? litros : null;
}

/**
 * Base do ICMS monofasico (Monoret): o imposto do combustivel e cobrado por litro,
 * entao a base e a quantidade de litros, mas CORTADA em 2 casas (31,158 L sai 31,150).
 * "BASE ICMS MONORET 31,150", "Base Calculo: 32,29 (Litros)".
 */
function litrosDoMonoret(texto, valor = null) {
    const t = String(texto || "").replace(/\r?\n/g, " ");
    const achado = t.match(/BASE\s+(?:DE\s+)?(?:C[AÁ]LC(?:ULO)?\.?\s+)?(?:DO\s+)?ICMS\s+MONO\s*-?\s*RET\.?\s*:?\s*(\d{1,3}[.,]\d{1,3})/i)
        || t.match(/BASE\s+(?:DE\s+)?C[AÁ]LCULO\s*:?\s*(\d{1,3}[.,]\d{1,3})\s*\(?\s*LITROS?/i)
        || t.match(/qBCMonoRet\s*[:=]?\s*(\d{1,3}[.,]\d{1,4})/i);
    if (!achado) return null;
    const litros = Number(achado[1].replace(",", "."));
    return litros >= 0.5 && litros <= 400 && precoPlausivel(litros, valor) ? litros : null;
}

/** Horario da emissao no texto ("Emissão: 08/12/2026 12:30", "09/12/26 • 17:44", "19h49"), para quando o Azure nao devolve. */
function horaDoTexto(texto) {
    const t = String(texto || "");
    const DATA = String.raw`\d{1,2}[\/.-](?:\d{1,2}|[A-Z]{3})[\/.-]\d{2,4}`;
    const HORA = String.raw`([01]?\d|2[0-3])\s*[:hH]\s*([0-5]\d)(?::([0-5]\d))?`;
    const formatar = (m) => `${m[1].padStart(2, "0")}:${m[2]}:${m[3] || "00"}`;
    const emissao = t.match(new RegExp(String.raw`emiss[aã]o[^\n]{0,25}?${DATA}\s*[-•·,]?\s*` + HORA, "i"));
    if (emissao) return formatar(emissao);
    const colada = t.match(new RegExp(DATA + String.raw`\s*[-•·,]?\s*` + HORA + String.raw`(?!\d)`, "i"));
    return colada ? formatar(colada) : null;
}

function kmDoTexto(texto) {
    return odometroDoTexto(texto);
}

// ---------------------------------------------------------------------------
// Forma de pagamento
// ---------------------------------------------------------------------------
// Os codigos sao exatamente os aceitos pela API do Conta Azul.
const METODOS_PAGAMENTO = [
    { codigo: "PIX", padrao: /\bpix\b/i },
    { codigo: "CARTAO_DEBITO", padrao: /\bd[eé]bito\b|\bcart[aã]o\s*deb\b|\bdeb\.?\s*(?:a\s*)?vista\b/i },
    { codigo: "CARTAO_CREDITO", padrao: /\bcr[eé]dito\b|\bcart[aã]o\s*cred\b/i },
    { codigo: "DINHEIRO", padrao: /\bdinheiro\b|\besp[eé]cie\b/i },
    { codigo: "BOLETO", padrao: /\bboleto\b/i },
    { codigo: "TRANSFERENCIA", padrao: /\btransfer[eê]ncia\b|\bted\b|\bdoc\b/i },
];

const BANDEIRAS_CARTAO = /\b(mastercard|master|visa\s*electron|visa|elo|amex|american\s*express|hipercard|cabal|alelo|sodexo|ticket|vr)\b/i;

/**
 * Recorta a secao "FORMA DE PAGAMENTO" da NFC-e — o campo fiscal e a fonte
 * autoritativa. Fora dessa secao aparecem resumos do POS/adquirente (ex.:
 * "BK BANK CREDITO") que descrevem a liquidacao, nao como o cliente pagou.
 */
function secaoFormaPagamento(texto) {
    const linhas = String(texto || "").split(/\r?\n/);
    const inicio = linhas.findIndex((linha) => /forma\s*(?:de\s*)?paga?(?:mento|to)\b/i.test(linha));
    if (inicio < 0) return null;
    return linhas.slice(inicio, inicio + 4).join("\n");
}

function metodosNoTrecho(trecho) {
    return [...new Set(METODOS_PAGAMENTO.filter(({ padrao }) => padrao.test(trecho)).map(({ codigo }) => codigo))];
}

function linhaDoMetodo(trecho, codigo) {
    const padrao = METODOS_PAGAMENTO.find((metodo) => metodo.codigo === codigo)?.padrao;
    if (!padrao) return null;
    const linha = String(trecho || "").split(/\r?\n/).find((item) => padrao.test(item));
    return linha ? linha.replace(/\s{2,}/g, " ").trim().slice(0, 80) : null;
}

/**
 * Le a forma de pagamento do comprovante.
 *
 * Nunca "chuta" entre metodos conflitantes: quando o texto traz mais de um
 * (tipico de cupom fiscal com comprovante de cartao grampeado junto), devolve
 * `codigo: null` com `evidencia: "ambiguo"` e a lista de candidatos, para o
 * documento ir para revisao humana em vez de lancar a forma errada.
 *
 * @returns {{codigo:string|null, texto:string|null, evidencia:string|null, candidatos:string[], bandeira:string|null, adquirente:string|null}}
 */
function formaPagamentoDoTexto(texto) {
    const bruto = String(texto || "");
    const bandeira = bruto.match(BANDEIRAS_CARTAO);
    const adquirente = bruto.match(INTERMEDIARIOS_PAGAMENTO);
    const base = {
        bandeira: bandeira ? bandeira[1].toUpperCase().replace(/\s+/g, " ") : null,
        adquirente: adquirente ? adquirente[0].toUpperCase() : null,
    };

    const secao = secaoFormaPagamento(bruto);
    if (secao) {
        const achados = metodosNoTrecho(secao);
        if (achados.length === 1) {
            const noFiscal = achados[0];
            // Cupom dizendo um metodo com comprovante de cartao grampeado dizendo
            // outro: acontece quando o caixa registra "dinheiro" e o cliente paga
            // no cartao. Marca a divergencia em vez de escolher sozinho.
            const noCartao = metodosNoTrecho(bruto).filter((codigo) => codigo !== noFiscal
                && ["CARTAO_DEBITO", "CARTAO_CREDITO"].includes(codigo));
            const temComprovanteCartao = Boolean(base.bandeira || base.adquirente);
            if (noCartao.length === 1 && temComprovanteCartao) {
                return {
                    ...base,
                    codigo: null,
                    texto: linhaDoMetodo(secao, noFiscal),
                    evidencia: "divergente",
                    candidatos: [noFiscal, noCartao[0]],
                };
            }
            return { ...base, codigo: noFiscal, texto: linhaDoMetodo(secao, noFiscal), evidencia: "campo_fiscal", candidatos: achados };
        }
        if (achados.length > 1) {
            return { ...base, codigo: null, texto: null, evidencia: "ambiguo", candidatos: achados };
        }
    }

    const achadosGerais = metodosNoTrecho(bruto);
    if (achadosGerais.length === 1) {
        return { ...base, codigo: achadosGerais[0], texto: linhaDoMetodo(bruto, achadosGerais[0]), evidencia: "texto_geral", candidatos: achadosGerais };
    }
    if (achadosGerais.length > 1) {
        return { ...base, codigo: null, texto: null, evidencia: "ambiguo", candidatos: achadosGerais };
    }
    return { ...base, codigo: null, texto: null, evidencia: null, candidatos: [] };
}

function candidatosCidadeEstado(texto) {
    const candidatos = [];
    const regexUf = new RegExp(`(.+?)[,/\\-]\\s*(${UFS})\\b`, "i");
    for (const linhaOriginal of String(texto || "").split(/\r?\n/)) {
        const achado = linhaOriginal.match(regexUf);
        if (!achado) continue;
        const partes = achado[1].split(/[,/-]/).map((parte) => parte.trim()).filter(Boolean);
        const cidade = partes.at(-1)?.replace(/^(?:cidade|munic[ií]pio)\s*:?\s*/i, "").trim();
        if (cidade && /\p{L}/u.test(cidade)) candidatos.push({ cidade, estado: achado[2].toUpperCase() });
    }
    return candidatos;
}

function limparRua(valor) {
    const linhas = String(valor || "").split(/\r?\n/).map((linha) => linha.trim()).filter(Boolean);
    return linhas.find((linha) => /^(?:RUA|R\.|AV\.?|AVENIDA|ROD\.?|RODOVIA|ALAMEDA|TRAVESSA|ESTRADA|PRA[CÇ]A)\b/i.test(linha)) || linhas.at(-1) || null;
}

function enderecoDoCampo(campo, texto, estadoFiscal = "") {
    const valor = campo?.valueAddress || {};
    const candidatos = candidatosCidadeEstado(texto);
    const cidadeEstruturada = String(valor.city || "").trim();
    const palavrasCidade = new Set(normalizarBusca(cidadeEstruturada).split(" ").filter((item) => item.length > 2));
    const cidadeUf = candidatos.map((item) => {
        const palavras = normalizarBusca(item.cidade).split(" ").filter((palavra) => palavra.length > 2);
        const coincidencias = palavras.filter((palavra) => palavrasCidade.has(palavra)).length;
        return { ...item, score: cidadeEstruturada ? coincidencias / Math.max(palavras.length, palavrasCidade.size, 1) : 0 };
    }).sort((a, b) => b.score - a.score)[0];
    return {
        rua: limparRua(valor.road || valor.addressLine),
        cidade: cidadeEstruturada || cidadeUf?.cidade || null,
        estado: String(estadoFiscal || valor.state || cidadeUf?.estado || "").toUpperCase() || null,
        cep: valor.postalCode || null,
    };
}

function itensDosCampos(campos) {
    return (campos.Items?.valueArray || []).map((item) => {
        const objeto = item?.valueObject || {};
        const conteudo = String(item?.content || "");
        const unidadeTexto = conteudo.match(/\b(UN|UND|UNID|KG|G|L|LT|LITRO|LITROS)\b/i)?.[1] || null;
        return {
            descricao: String(valorCampo(objeto.Description) || "").replace(/\s+/g, " ").trim() || null,
            codigo: valorCampo(objeto.ProductCode),
            quantidade: valorCampo(objeto.Quantity),
            unidade: valorCampo(objeto.QuantityUnit) || unidadeTexto,
            valor_unitario: valorCampo(objeto.Price),
            valor_total: valorCampo(objeto.TotalPrice),
            confianca: Number(item?.confidence || objeto.Description?.confidence || 0),
        };
    }).filter((item) => item.descricao || item.codigo);
}

function tipoSugeridoAzure(documento, campos) {
    // O docType "receipt.retailMeal" e o tipo PADRAO de qualquer nota de varejo
    // (ate de loja de ferragens): nao diz que e refeicao. So o ReceiptType diz.
    const tipoRecibo = String(valorCampo(campos?.ReceiptType) || "").toLowerCase();
    if (/meal|restaurant|food/.test(tipoRecibo)) return "alimentacao";
    if (/gas|fuel/.test(tipoRecibo)) return "combustivel";
    return null;
}

function confiancaLeitura(documento, campos, valorEstruturado, valorFinal, opcoes = {}) {
    const confiancas = [Number(documento?.confidence)];
    const campoFornecedor = campos.MerchantName || campos.VendorName;
    const campoData = campos.TransactionDate || campos.InvoiceDate;
    if (Number.isFinite(Number(opcoes.confiancaFornecedor))) confiancas.push(Number(opcoes.confiancaFornecedor));
    else if (opcoes.fornecedorHeuristico) confiancas.push(0.88);
    else if (Number.isFinite(Number(campoFornecedor?.confidence))) confiancas.push(Number(campoFornecedor.confidence));
    if (Number.isFinite(Number(opcoes.confiancaData))) confiancas.push(Number(opcoes.confiancaData));
    else if (opcoes.dataHeuristica) confiancas.push(0.92);
    else if (Number.isFinite(Number(campoData?.confidence))) confiancas.push(Number(campoData.confidence));
    if (Number.isFinite(Number(valorEstruturado)) && Number(valorEstruturado) > 0 && Number.isFinite(Number((campos.Total || campos.InvoiceTotal)?.confidence))) {
        confiancas.push(Number(opcoes.confiancaValorEstruturado || (campos.Total || campos.InvoiceTotal).confidence));
    } else if (Number.isFinite(Number(valorFinal)) && Number(valorFinal) > 0) {
        confiancas.push(Number(opcoes.confiancaValorTexto || 0.85));
    } else {
        confiancas.push(0);
    }
    return Math.min(...confiancas.filter(Number.isFinite));
}

function normalizarResultadoAzure(bruto, modelId = "prebuilt-receipt") {
    const documento = bruto?.analyzeResult?.documents?.[0] || {};
    const campos = documento.fields || {};
    const texto = bruto?.analyzeResult?.content || "";
    const valorEstruturado = valorCampo(campos.Total) ?? valorCampo(campos.InvoiceTotal);
    const detalhesValor = detalhesValorDoTexto(texto);
    const valorFinal = valorEstruturado ?? detalhesValor.valor;
    const dataEstruturada = valorCampo(campos.TransactionDate) || valorCampo(campos.InvoiceDate);
    const dataTexto = dataDoTexto(texto);
    // Data no futuro e erro de leitura ("15/09/2035" com "15/09/25" duas linhas
    // acima). Se a nota tiver outra data possivel, fica com a melhor delas.
    const limiteFuturo = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const dataBruta = dataEstruturada || dataTexto;
    const dataPlausivel = dataBruta && dataBruta > limiteFuturo ? dataDoTexto(texto, { ate: limiteFuturo }) : null;
    const dataFinal = dataPlausivel || dataBruta;
    const chaveFiscal = dadosChaveFiscalDoTexto(texto);
    const cnpjChave = cnpjReconciliadoComChave(texto, chaveFiscal);
    const fornecedorEstruturado = valorCampo(campos.MerchantName) || valorCampo(campos.VendorName);
    const fornecedor = fornecedorDoTexto(texto, fornecedorEstruturado, cnpjChave);
    const fornecedorHeuristico = Boolean(fornecedor && normalizarBusca(fornecedor) !== normalizarBusca(fornecedorEstruturado));
    const cnpjEstruturado = String(valorCampo(campos.MerchantTaxId) || "").replace(/\D/g, "");
    const estruturadoUtil = cnpjValido(cnpjEstruturado) && !EMPRESA_PROPRIA_CNPJS.has(cnpjEstruturado);
    const cnpj = cnpjChave || (estruturadoUtil ? cnpjEstruturado : cnpjDoTexto(texto, fornecedor));
    const fornecedorAssociadoAoCnpj = Boolean(
        fornecedor && cnpj && String(texto).toLocaleLowerCase("pt-BR").includes(String(fornecedor).toLocaleLowerCase("pt-BR"))
        && cnpjDoTexto(texto, fornecedor) === cnpj
    );
    const dataRepetidaCoerente = Boolean(
        dataFinal && chaveFiscal?.ano_mes && dataFinal.startsWith(chaveFiscal.ano_mes)
        && ocorrenciasDataNoTexto(texto, dataFinal) >= 2
    );
    const valorEstruturadoConfirmado = Boolean(
        Number.isFinite(Number(valorEstruturado)) && detalhesValor.valor !== null
        && Number(valorEstruturado).toFixed(2) === Number(detalhesValor.valor).toFixed(2)
    );
    const itens = itensDosCampos(campos);
    // Item de combustivel: a unidade as vezes vem mal lida (".4" no lugar de
    // "L"); a quantidade fracionada no item do combustivel e a litragem.
    const ehCombustivel = (texto) => /gasolina|diesel|etanol|alcool|álcool|gnv|arla/i.test(String(texto || ""));
    const itemLitros = itens.find((item) => /^(l|lt|litro|litros)$/i.test(String(item.unidade || "").trim()) && Number(item.quantidade) > 0)
        || itens.find((item) => ehCombustivel(item.descricao) && Number(item.quantidade) > 0 && Number(item.quantidade) <= 300
            && !Number.isInteger(Number(item.quantidade)));
    const endereco = enderecoDoCampo(campos.MerchantAddress, texto, chaveFiscal?.estado);
    const formaPagamento = formaPagamentoDoTexto(texto);
    const placaInfo = placaDetalhada(texto);
    const odometroInfo = odometroDetalhado(texto);
    return {
        fornecedor,
        fornecedor_origem: fornecedorHeuristico ? "heuristica_texto_azure" : fornecedor ? "campo_estruturado_azure" : null,
        nome_fantasia: nomeFantasiaDoTexto(texto, fornecedor),
        cnpj,
        cnpj_origem: chaveFiscal?.cnpj ? "chave_fiscal_nfce" : cnpjChave ? "chave_fiscal_nfce_reconciliada" : estruturadoUtil ? "campo_estruturado_azure" : cnpj ? "heuristica_texto_azure" : null,
        chave_fiscal: chaveFiscal?.chave,
        chave_fiscal_prefixo: chaveFiscal?.chave_prefixo || null,
        endereco,
        data: dataFinal,
        hora: valorCampo(campos.TransactionTime) || horaDoTexto(texto),
        hora_origem: valorCampo(campos.TransactionTime) ? "campo_estruturado_azure" : horaDoTexto(texto) ? "texto_emissao" : null,
        valor: valorFinal,
        itens,
        litragem: itemLitros ? Number(itemLitros.quantidade)
            : (litragemDoTexto(texto) ?? litragemQtdeVezesUnitario(texto) ?? litrosDoEncerrante(texto, valorFinal) ?? litrosDoMonoret(texto, valorFinal)),
        litragem_origem: itemLitros ? "campo_estruturado_azure"
            : litragemDoTexto(texto) ? "heuristica_texto_azure"
                : litragemQtdeVezesUnitario(texto) ? "heuristica_qtde_x_unitario"
                    : litrosDoEncerrante(texto, valorFinal) ? "encerrante_da_bomba"
                        : litrosDoMonoret(texto, valorFinal) ? "base_icms_monoret" : null,
        // Conferencia: litros da linha do produto x encerrante da bomba (deveriam ser iguais).
        litragem_encerrante: litrosDoEncerrante(texto, valorFinal),
        produto_principal: itens[0]?.descricao || null,
        placa: placaInfo.placa,
        placa_bruta: placaInfo.bruta,
        placa_corrigida: placaInfo.corrigida,
        placa_origem: placaInfo.origem,
        placa_candidatas: placaInfo.candidatas || null,
        quilometragem: odometroInfo.valor,
        odometro: odometroInfo.valor,
        odometro_origem: odometroInfo.origem,
        forma_pagamento: formaPagamento.codigo,
        forma_pagamento_texto: formaPagamento.texto,
        forma_pagamento_origem: formaPagamento.evidencia,
        forma_pagamento_candidatos: formaPagamento.candidatos,
        cartao_bandeira: formaPagamento.bandeira,
        cartao_adquirente: formaPagamento.adquirente,
        tipo_recibo_azure: valorCampo(campos.ReceiptType),
        tipo_despesa_sugerido: tipoSugeridoAzure(documento, campos),
        valor_origem: valorEstruturado !== null && valorEstruturado !== undefined ? "campo_estruturado_azure" : detalhesValor.valor !== null ? "heuristica_texto_azure" : null,
        valor_evidencia: valorEstruturado !== null && valorEstruturado !== undefined ? "campo_estruturado" : detalhesValor.origem,
        data_origem: dataPlausivel ? "texto_corrigida_data_futura" : dataEstruturada ? "campo_estruturado_azure" : dataTexto ? "heuristica_texto_azure" : null,
        data_lida_descartada: dataPlausivel ? dataBruta : null,
        confianca_documento: Number(documento.confidence ?? confiancaMinima(campos)),
        confianca: confiancaLeitura(documento, campos, valorEstruturado, valorFinal, {
            fornecedorHeuristico,
            confiancaFornecedor: fornecedorAssociadoAoCnpj ? (cnpjChave === cnpj ? 0.96 : 0.95) : undefined,
            dataHeuristica: Boolean(!dataEstruturada && dataTexto),
            confiancaData: dataRepetidaCoerente ? 0.97 : undefined,
            confiancaValorTexto: detalhesValor.confianca,
            confiancaValorEstruturado: valorEstruturadoConfirmado ? 0.97 : undefined,
        }),
        texto_bruto: texto,
        modelo: modelId,
        resposta_bruta: bruto,
    };
}

async function analisarDocumento(arquivo, timeoutSegundos = 180) {
    const { endpoint, key, modelId, apiVersion } = configuracaoAzure();
    const url = `${endpoint}/documentintelligence/documentModels/${encodeURIComponent(modelId)}:analyze?api-version=${apiVersion}`;
    const resposta = await fetchComRetry(url, {
        method: "POST",
        headers: { "Ocp-Apim-Subscription-Key": key, "Content-Type": "application/octet-stream" },
        body: fs.readFileSync(arquivo),
    });
    if (!resposta.ok) throw new Error(`Azure ${resposta.status}: ${await resposta.text()}`);
    const operacao = resposta.headers.get("operation-location");
    if (!operacao) throw new Error("Azure nao retornou operation-location.");

    const inicio = Date.now();
    let bruto;
    while ((Date.now() - inicio) / 1000 < timeoutSegundos) {
        await esperar(2000);
        const consulta = await fetchComRetry(operacao, { headers: { "Ocp-Apim-Subscription-Key": key } });
        bruto = await consulta.json().catch(() => ({}));
        if (!consulta.ok) throw new Error(`Azure ${consulta.status}: ${JSON.stringify(bruto)}`);
        if (bruto.status === "succeeded") break;
        if (bruto.status === "failed") throw new Error(`Azure falhou: ${JSON.stringify(bruto.error || bruto)}`);
    }
    if (bruto?.status !== "succeeded") throw new Error("Tempo limite do OCR Azure excedido.");
    return normalizarResultadoAzure(bruto, modelId);
}

module.exports = {
    analisarDocumento, configuracaoAzure, valorCampo, cnpjDoTexto, cnpjValido, chaveNfeValida, dadosChaveFiscalDoTexto, fornecedorDoTexto,
    valorDoTexto, detalhesValorDoTexto, normalizarData, dataDoTexto, nomeFantasiaDoTexto,
    placaDoTexto, placaDetalhada, corrigirPlaca, litragemDoTexto, litragemQtdeVezesUnitario, litrosDoEncerrante, litrosDoMonoret, horaDoTexto, kmDoTexto, odometroDoTexto, odometroDetalhado, odometrosDaLinha,prestadorNfse, formaPagamentoDoTexto, enderecoDoCampo, itensDosCampos, tipoSugeridoAzure,
    confiancaLeitura, normalizarResultadoAzure,
};
