"use strict";

// =============================================================================
// DOCUMENTOS DENTRO DE UMA FOTO
// =============================================================================
//
// Regras da VMac:
//   - uma foto com DUAS notas de compras diferentes = DUAS despesas, ambas com
//     a mesma foto anexada;
//   - cupom fiscal + via da maquininha da MESMA compra = UMA despesa (o segundo
//     papel e evidencia, nao despesa nova);
//   - a mesma nota fotografada de novo = nenhuma despesa nova.
//
// O Azure (prebuilt-receipt) devolve um item em `documents` para cada recibo
// que ele separa na imagem. Cada um e normalizado com o texto do proprio trecho.
// =============================================================================

const { normalizarResultadoAzure, chaveNfeValida } = require("../azure-ocr");
const { normalizar, centavos, somenteDigitos } = require("./texto");

/** Texto do documento a partir dos `spans` que o Azure aponta no conteudo total. */
function textoDoDocumento(conteudo, documento) {
    const spans = Array.isArray(documento?.spans) ? documento.spans : [];
    if (!spans.length) return conteudo;
    return spans.map((span) => conteudo.slice(span.offset, span.offset + span.length)).join("\n");
}

const RE_VIA_PAGAMENTO = /\bvia\s+(?:do\s+)?(?:cliente|estabelecimento|portador)\b|\bcomprovante\s+de\s+(?:pagamento|venda|transa[cç][aã]o)\b|\b(?:nsu|aut(?:orizacao|oriza[cç][aã]o)?|cv|doc)\s*[:.]\s*\d/i;

/** O papel e so o comprovante da maquininha (sem itens, sem chave fiscal)? */
function pareceViaDePagamento(ocr) {
    const semItens = !(ocr.itens || []).length;
    return Boolean(semItens && !ocr.chave_fiscal && RE_VIA_PAGAMENTO.test(String(ocr.texto_bruto || "")));
}

/** Quanto de informacao fiscal o documento tem (para escolher o principal). */
function pesoFiscal(ocr) {
    return (ocr.chave_fiscal ? 4 : 0) + (ocr.cnpj ? 2 : 0) + Math.min((ocr.itens || []).length, 3) + (ocr.fornecedor ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Duas notas LADO A LADO na mesma foto
// ---------------------------------------------------------------------------
//
// O Azure as vezes devolve um unico documento com o texto das duas notas
// intercalado (uma linha de cada coluna). Usando a POSICAO de cada linha na
// foto, separa em colunas quando:
//   - existe uma faixa vertical no meio da foto que quase nenhuma linha cruza;
//   - cada lado tem um pedaco grande do texto;
//   - o texto tem sinais de DUAS notas (dois "documento auxiliar"/DANFE/NFC-e
//     ou duas chaves de acesso diferentes).

const RE_CABECALHO_NOTA = /documento\s+aux|danfe|nfc-?e\b|cupom\s+fiscal|nota\s+fiscal/gi;

function centroELimites(poligono, girar = (x, y) => [x, y]) {
    const pontos = [0, 2, 4, 6].map((i) => girar(poligono[i], poligono[i + 1]));
    const xs = pontos.map((p) => p[0]);
    const ys = pontos.map((p) => p[1]);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y: ys.reduce((a, b) => a + b, 0) / 4 };
}

/**
 * Foto de lado (nota deitada, texto na vertical): o Azure informa o angulo do
 * texto na pagina. Gira as coordenadas para o texto ficar na horizontal antes
 * de procurar colunas; sem isso as linhas verticais pareciam "colunas" e uma
 * nota so era cortada em duas, as duas sem valor.
 * @returns {{ girar: Function, largura: number }}
 */
function referencialDoTexto(pagina) {
    const angulo = Number(pagina.angle);
    if (!Number.isFinite(angulo) || Math.abs(angulo) < 20) return { girar: (x, y) => [x, y], largura: pagina.width };
    const rad = (angulo * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    // Direcao do texto (cos, sin) vira o eixo x.
    const bruto = (x, y) => [x * cos + y * sin, -x * sin + y * cos];
    const cantos = [[0, 0], [pagina.width, 0], [0, pagina.height], [pagina.width, pagina.height]].map(([x, y]) => bruto(x, y));
    const minX = Math.min(...cantos.map((c) => c[0]));
    const maxX = Math.max(...cantos.map((c) => c[0]));
    const minY = Math.min(...cantos.map((c) => c[1]));
    return { girar: (x, y) => { const [gx, gy] = bruto(x, y); return [gx - minX, gy - minY]; }, largura: maxX - minX };
}

function quantasNotasNoTexto(texto) {
    const cabecalhos = (String(texto).match(RE_CABECALHO_NOTA) || []).length;
    const chaves = new Set();
    for (const achado of String(texto).matchAll(/\b(?:\d{4}[\t ]*){10}\d{4}\b|\b\d{44}\b/g)) {
        const digitos = somenteDigitos(achado[0]);
        if (digitos.length === 44 && chaveNfeValida(digitos)) chaves.add(digitos);
    }
    return { cabecalhos, chaves: chaves.size };
}

/**
 * Texto de cada coluna, ou null quando a foto nao tem notas lado a lado.
 * @returns {null | string[]}
 */
function colunasDaFoto(analise) {
    const pagina = analise?.pages?.[0];
    const linhas = (pagina?.lines || []).filter((linha) => Array.isArray(linha.polygon) && linha.polygon.length >= 8 && linha.content);
    if (!pagina?.width || linhas.length < 20) return null;
    const sinais = quantasNotasNoTexto(analise.content || "");
    if (sinais.chaves < 2 && sinais.cabecalhos < 2) return null;

    const { girar, largura } = referencialDoTexto(pagina);
    const caixas = linhas.map((linha) => ({ ...centroELimites(linha.polygon, girar), texto: linha.content }));
    let melhor = null;
    for (let corte = largura * 0.3; corte <= largura * 0.7; corte += largura / 100) {
        const cruzam = caixas.filter((c) => c.x0 < corte && c.x1 > corte).length;
        const esquerda = caixas.filter((c) => c.x1 <= corte).length;
        const direita = caixas.filter((c) => c.x0 >= corte).length;
        if (!melhor || cruzam < melhor.cruzam) melhor = { corte, cruzam, esquerda, direita };
    }
    const total = caixas.length;
    if (!melhor || melhor.cruzam > total * 0.06 || melhor.esquerda < total * 0.25 || melhor.direita < total * 0.25) return null;

    const lado = (filtro) => caixas.filter(filtro).sort((a, b) => a.y - b.y).map((c) => c.texto).join("\n");
    const colunas = [lado((c) => (c.x0 + c.x1) / 2 < melhor.corte), lado((c) => (c.x0 + c.x1) / 2 >= melhor.corte)];
    // Cada coluna precisa parecer uma nota sozinha.
    if (colunas.some((texto) => quantasNotasNoTexto(texto).cabecalhos < 1 && quantasNotasNoTexto(texto).chaves < 1)) return null;
    return colunas;
}

// Recibos de pedagio empilhados na mesma foto (ex.: #579, 16/11/2026: dois "Registro
// de Passagem Veicular" um embaixo do outro). O Azure devolve UM documento so, com
// dois valores, e a leitura ficava sem valor. Cada recibo vira uma nota.
const RE_CABECALHO_PEDAGIO = /registro\s+de\s+passagem|recibo\s+de\s+ped[aá]gio|comprovante\s+de\s+passagem|cupom\s+de\s+ped[aá]gio/i;

/** Textos de cada recibo de pedagio empilhado (null se nao for o caso). */
function recibosEmpilhados(conteudo) {
    const linhas = String(conteudo || "").split(/\r?\n/);
    const inicios = linhas.map((linha, i) => (RE_CABECALHO_PEDAGIO.test(linha) ? i : -1)).filter((i) => i >= 0);
    if (inicios.length < 2) return null;
    const blocos = inicios.map((inicio, k) => linhas.slice(k === 0 ? 0 : inicio, inicios[k + 1] ?? linhas.length).join("\n"));
    // So separa se cada recibo tem o seu valor em dinheiro.
    return blocos.every((bloco) => /R\$\s*\d+[.,]\d{2}/.test(bloco)) ? blocos : null;
}

/**
 * Le cada recibo empilhado pelo proprio texto (valor, hora, placa) e completa o
 * que o pedaco nao traz com a leitura da foto inteira: fornecedor, data e placa
 * sao os mesmos (mesma praca de pedagio, mesma viagem, mesmo carro).
 */
function recibosLidos(bruto, textos, docType, modelId) {
    const geral = normalizarResultadoAzure(bruto, modelId);
    return textos.map((texto, i) => {
        const ocr = normalizarResultadoAzure({ analyzeResult: { content: texto, documents: [{ docType, fields: {} }] } }, modelId);
        const data = texto.match(/\b(\d{2})[./](\d{2})[./](\d{4})\b/);
        const hora = texto.match(/\b([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/);
        return {
            ...ocr,
            fornecedor: ocr.fornecedor || geral.fornecedor || null,
            cnpj: ocr.cnpj || geral.cnpj || null,
            data: ocr.data || (data ? `${data[3]}-${data[2]}-${data[1]}` : null) || geral.data || null,
            hora: ocr.hora || (hora ? `${hora[1]}:${hora[2]}:${hora[3] || "00"}` : null),
            placa: ocr.placa || geral.placa || null,
            separada_da_foto: { metodo: "recibos_empilhados", recibo: i + 1, total: textos.length },
        };
    });
}

/**
 * Normaliza a resposta bruta do Azure em 1..N documentos.
 * @returns {Array<{indice:number, ocr:object, papel:'PRINCIPAL'|'COMPLEMENTAR', principal_indice:number|null}>}
 */
function dividirDocumentos(bruto, modelId = "prebuilt-receipt") {
    const analise = bruto?.analyzeResult || {};
    const documentos = Array.isArray(analise.documents) ? analise.documents : [];
    const conteudo = String(analise.content || "");

    const colunas = documentos.length <= 1 ? colunasDaFoto(analise) : null;
    const empilhados = !colunas && documentos.length <= 1 ? recibosEmpilhados(conteudo) : null;
    const lidos = empilhados
        ? recibosLidos(bruto, empilhados, documentos[0]?.docType, modelId)
        : colunas
        // Lado a lado: cada coluna e lida pelo texto (os campos estruturados do
        // Azure misturavam as duas notas e nao servem).
        ? colunas.map((texto, i) => ({
            ...normalizarResultadoAzure({ analyzeResult: { content: texto, documents: [{ docType: documentos[0]?.docType, fields: {} }] } }, modelId),
            separada_da_foto: { metodo: "colunas_lado_a_lado", coluna: i === 0 ? "esquerda" : "direita", total: colunas.length },
        }))
        : documentos.length <= 1
            ? [normalizarResultadoAzure(bruto, modelId)]
            : documentos.map((documento) => normalizarResultadoAzure({
                ...bruto,
                analyzeResult: { ...analise, content: textoDoDocumento(conteudo, documento), documents: [documento] },
            }, modelId));

    const resultado = lidos.map(({ resposta_bruta: _bruta, ...ocr }, indice) => ({
        indice, ocr: { ...ocr, texto_manuscrito: manuscritoDoDocumento(analise, !colunas && !empilhados && documentos.length > 1 ? documentos[indice] : null) },
        papel: "PRINCIPAL", principal_indice: null,
    }));

    // Mesma compra em dois papeis: mesmo valor e mesma data (ou data ausente em um).
    for (const atual of resultado) {
        if (atual.papel !== "PRINCIPAL") continue;
        for (const outro of resultado) {
            if (outro === atual || outro.papel !== "PRINCIPAL") continue;
            const mesmoValor = centavos(atual.ocr.valor) !== null && centavos(atual.ocr.valor) === centavos(outro.ocr.valor);
            const datasCompativeis = !atual.ocr.data || !outro.ocr.data || atual.ocr.data === outro.ocr.data;
            if (!mesmoValor || !datasCompativeis) continue;
            if (!pareceViaDePagamento(atual.ocr) && !pareceViaDePagamento(outro.ocr)) continue;
            const [principal, complementar] = pesoFiscal(atual.ocr) >= pesoFiscal(outro.ocr) ? [atual, outro] : [outro, atual];
            complementar.papel = "COMPLEMENTAR";
            complementar.principal_indice = principal.indice;
        }
    }
    // Arquivo de VARIAS paginas (PDF): cada pagina vinha como uma nota (ex.: fatura do
    // Mercado Livre + DANFE, #745/#746). Sem valores diferentes entre as paginas e a
    // MESMA compra: fica uma nota so (Yan, 09/12/2026).
    if (!empilhados && !colunas && documentos.length > 1) {
        const paginas = new Set(documentos.map(paginaDoDocumento).filter(Boolean));
        if (paginas.size > 1) juntarPaginasDaMesmaCompra(resultado);
    }
    return resultado;
}

/**
 * Texto ESCRITO A MAO na foto (o Azure marca em `styles` com isHandwritten), por
 * exemplo "Almir e Gustavo", "janta", "hilux", "3p". Com varias notas na foto, so
 * o que cai dentro do trecho da nota `documento`. null quando nao ha letra de mao.
 */
function manuscritoDoDocumento(analise, documento = null) {
    const conteudo = String(analise?.content || "");
    const estilos = (analise?.styles || []).filter((s) => s?.isHandwritten && Number(s.confidence ?? 1) >= 0.5);
    if (!conteudo || !estilos.length) return null;
    const limites = Array.isArray(documento?.spans) && documento.spans.length
        ? documento.spans.map((s) => [s.offset, s.offset + s.length]) : null;
    const dentro = (span) => !limites || limites.some(([ini, fim]) => span.offset >= ini && span.offset < fim);
    const trechos = estilos.flatMap((s) => s.spans || []).filter(dentro).sort((a, b) => a.offset - b.offset)
        .map((span) => conteudo.slice(span.offset, span.offset + span.length).trim()).filter(Boolean);
    const texto = [...new Set(trechos)].join("\n").trim();
    return texto || null;
}

/** Letra de mao da nota `indice` a partir da resposta bruta guardada (notas antigas). */
function manuscritoDaRespostaBruta(bruto, indice = 0, modelId = "prebuilt-receipt") {
    try {
        const docs = dividirDocumentos(bruto, modelId);
        return docs.find((d) => d.indice === indice)?.ocr?.texto_manuscrito ?? null;
    } catch (_) { return null; }
}

const paginaDoDocumento = (documento) => Number(documento?.boundingRegions?.[0]?.pageNumber) || null;
const CAMPOS_EMPRESTADOS = ["data", "hora", "cnpj", "chave_fiscal", "fornecedor", "placa"];

/**
 * Paginas de um PDF com UM valor so (ou sem valor): a pagina com o valor (e mais
 * informacao fiscal) e a nota; as outras viram COMPLEMENTAR e emprestam o que falta
 * (chave da NF-e, CNPJ, data...). Valores diferentes em paginas diferentes = compras
 * diferentes: continuam separadas.
 */
function juntarPaginasDaMesmaCompra(resultado) {
    const principais = resultado.filter((r) => r.papel === "PRINCIPAL");
    if (principais.length < 2) return;
    const valores = new Set(principais.map((r) => centavos(r.ocr.valor)).filter((v) => v));
    if (valores.size > 1) return;
    const [principal] = [...principais].sort((a, b) => (centavos(b.ocr.valor) ? 1 : 0) - (centavos(a.ocr.valor) ? 1 : 0) || pesoFiscal(b.ocr) - pesoFiscal(a.ocr));
    for (const outra of principais) {
        if (outra === principal) continue;
        outra.papel = "COMPLEMENTAR";
        outra.principal_indice = principal.indice;
        for (const campo of CAMPOS_EMPRESTADOS) if (!principal.ocr[campo] && outra.ocr[campo]) principal.ocr[campo] = outra.ocr[campo];
        if (!(principal.ocr.itens || []).length && (outra.ocr.itens || []).length) principal.ocr.itens = outra.ocr.itens;
    }
    principal.ocr.paginas_juntadas = principais.length;
}

/** Chave NFC-e/NF-e de 44 digitos valida (identidade forte do documento). */
function chaveNfce(ocr) {
    const chave = somenteDigitos(ocr?.chave_fiscal);
    return chave.length === 44 && chaveNfeValida(chave) ? chave : null;
}

/**
 * Impressao digital "fraca" do documento: emissor + data + valor + hora.
 * Igualdade gera POSSIVEL duplicidade (revisao), nunca bloqueio automatico:
 * dois colegas almocando no mesmo lugar podem gastar o mesmo valor.
 */
function impressaoDigital(ocr) {
    const valor = centavos(ocr?.valor);
    if (!ocr?.data || !valor) return null;
    const emissor = somenteDigitos(ocr.cnpj) || normalizar(ocr.fornecedor) || "sem-emissor";
    return [emissor, ocr.data, valor, ocr.hora || "sem-hora"].join("|");
}

module.exports = { dividirDocumentos, manuscritoDoDocumento, manuscritoDaRespostaBruta, recibosEmpilhados, colunasDaFoto, pareceViaDePagamento, chaveNfce, impressaoDigital, textoDoDocumento };
