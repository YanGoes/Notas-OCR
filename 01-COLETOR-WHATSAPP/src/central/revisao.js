"use strict";

// =============================================================================
// REVISAO NA CENTRAL — correcao humana, aprovacao e exemplos de treino
// =============================================================================
//
// Regras do dossie aplicadas aqui:
//   - so o que uma PESSOA aprovou vira exemplo de treino (nunca palpite da IA);
//   - cada correcao diz se o erro foi de LEITURA (o OCR leu errado) ou de
//     CLASSIFICACAO (leu certo, interpretou errado);
//   - aprovar NAO lanca nada no Conta Azul nem copia nada para o Drive.
// =============================================================================

const { agora, json, lerJson, transacao } = require("./banco");
const cadastros = require("./cadastros");
const contexto = require("./contexto");
const { lerDespesa, regenerarPrevia, registrarHistorico, ESTADOS_REGERAVEIS } = require("./orquestrador");
const { TIPOS, descricaoAbastecimento, descricaoRefeicao, refeicaoPeloHorario, comComplemento, marcarReembolso, litrosBr, LITROS_MAXIMO_GERADOR } = require("./regras-vmac");
const { normalizar } = require("./texto");

// Motivo de cada correcao. NAO_INFORMADO = a informacao nao existia (o
// operador nao disse o cartao, a nota nao tem a placa): nao e erro da IA, e
// sim o que falta pedir. OUTRO exige explicacao escrita.
const TIPOS_ERRO = ["LEITURA", "CLASSIFICACAO", "NAO_INFORMADO", "OUTRO"];
const ROTULOS_ERRO = {
    LEITURA: "Leitura (OCR leu errado)",
    CLASSIFICACAO: "Classificação (entendeu errado)",
    NAO_INFORMADO: "Não informado (faltou a informação)",
    OUTRO: "Outro (explique abaixo)",
};
// Campos que so o operador informa: vazio na previa = provavelmente nao informado.
const INFORMADOS_PELO_OPERADOR = new Set(["pagamento", "centro_custo", "pessoas"]);

/** Motivo sugerido para uma correcao (a pessoa pode trocar). */
function erroSugerido(chave, anterior) {
    if ((anterior === null || anterior === undefined || anterior === "") && INFORMADOS_PELO_OPERADOR.has(chave)) return "NAO_INFORMADO";
    return CAMPOS[chave]?.erro || "CLASSIFICACAO";
}
const ESTADOS = {
    AGUARDANDO_REVISAO: "AGUARDANDO_REVISAO",
    CLASSIFICADO: "CLASSIFICADO",
    APROVADO: "APROVADO",
    BLOQUEADO_DUPLICADO: "BLOQUEADO_DUPLICADO",
    DESCARTADO: "DESCARTADO",
};
const EDITAVEIS = [ESTADOS.AGUARDANDO_REVISAO, ESTADOS.CLASSIFICADO];

/**
 * Campos que a Central deixa corrigir. `caminho` aponta para o valor dentro de
 * `despesas.campos`; `erro` e o tipo de erro sugerido (a pessoa pode trocar).
 */
const CAMPOS = {
    data_competencia: { rotulo: "Data da compra", caminho: ["data_competencia", "valor"], erro: "LEITURA", tipo: "data" },
    valor: { rotulo: "Valor", caminho: ["valor", "valor"], erro: "LEITURA", tipo: "numero" },
    fornecedor: { rotulo: "Fornecedor", caminho: ["fornecedor", "valor"], erro: "LEITURA", tipo: "texto" },
    litros: { rotulo: "Litros", caminho: ["abastecimento", "litros", "valor"], erro: "LEITURA", tipo: "numero" },
    odometro: { rotulo: "Hodômetro", caminho: ["abastecimento", "odometro", "valor"], erro: "LEITURA", tipo: "inteiro" },
    placa: { rotulo: "Placa", caminho: ["abastecimento", "placa", "valor"], erro: "LEITURA", tipo: "placa" },
    tipo: { rotulo: "Tipo", caminho: ["tipo", "valor"], erro: "CLASSIFICACAO", tipo: "tipo" },
    pessoas: { rotulo: "Pessoas", caminho: ["pessoas", "valor"], erro: "CLASSIFICACAO", tipo: "inteiro" },
    descricao: { rotulo: "Descrição", caminho: ["descricao", "valor"], erro: "CLASSIFICACAO", tipo: "texto" },
    categoria: { rotulo: "Categoria", caminho: ["categoria", "nome"], erro: "CLASSIFICACAO", tipo: "categoria" },
    centro_custo: { rotulo: "Centro de custo", caminho: ["centro_custo", "nome"], erro: "CLASSIFICACAO", tipo: "centro" },
    pagamento: { rotulo: "Pagamento", caminho: ["pagamento", "cartao"], erro: "CLASSIFICACAO", tipo: "pagamento" },
    // So para pagamento PIX: de qual conta saiu (C6 SN, Banco do Brasil, Reembolso).
    // Grava o "cartao" de forma PIX do cartoes.json (opcao_pix), que da a conta
    // financeira do lancamento no Conta Azul.
    conta_pix: { rotulo: "Conta do PIX", caminho: ["pagamento", "cartao"], erro: "CLASSIFICACAO", tipo: "conta_pix" },
    // Opcional: reembolso, pagamento fora do cartao, recado do operador. Vai para a observacao no Conta Azul.
    observacao: { rotulo: "Observação (reembolso, etc.)", caminho: ["observacao", "valor"], erro: "NAO_INFORMADO", tipo: "texto" },
    // Opcional: "Descrição" do anexo no Conta Azul (ao lado da foto). Ex.: "REEMBOLSO LORRAN".
    anexo_descricao: { rotulo: "Descrição do anexo", caminho: ["anexo", "descricao"], erro: "NAO_INFORMADO", tipo: "texto" },
};
const OBRIGATORIOS_PARA_APROVAR = ["data_competencia", "valor", "tipo", "descricao", "categoria", "centro_custo"];

// ---------------------------------------------------------------------------
// Utilitarios de caminho
// ---------------------------------------------------------------------------

function ler(objeto, caminho) {
    return caminho.reduce((atual, chave) => (atual == null ? undefined : atual[chave]), objeto) ?? null;
}

function pai(objeto, caminho) {
    let atual = objeto;
    for (const chave of caminho.slice(0, -1)) {
        if (atual[chave] == null || typeof atual[chave] !== "object") atual[chave] = {};
        atual = atual[chave];
    }
    return atual;
}

const iguais = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// ---------------------------------------------------------------------------
// Opcoes para os campos de escolha
// ---------------------------------------------------------------------------

/** Categorias conhecidas: cadastro interno + categorias por veiculo da frota. */
function opcoesCategoria(cad) {
    const porNome = new Map();
    const incluir = (nome, id, grupo) => {
        if (!nome) return;
        const chave = normalizar(nome);
        const atual = porNome.get(chave);
        if (!atual || (!atual.id && id)) porNome.set(chave, { nome, id: id && !String(id).startsWith("PREENCHER_") ? id : null, grupo });
    };
    for (const categoria of cad.categorias || []) incluir(categoria.nome_conta_azul || categoria.nome, categoria.id, "Despesas");
    for (const veiculo of cad.veiculos || []) {
        if (veiculo.ativo === false) continue;
        incluir(veiculo.categoria_nome_conta_azul, veiculo.categoria_id, "Combustível por veículo");
        incluir(veiculo.manutencao_categoria_nome, veiculo.manutencao_categoria_id, "Manutenção por veículo");
    }
    for (const pessoa of cad.pessoas || []) {
        for (const regra of pessoa.regras_especiais || []) incluir(regra.categoria_nome, regra.categoria_id, "Regras especiais");
    }
    return [...porNome.values()].filter((item) => !String(item.nome).startsWith("PREENCHER_"))
        .sort((a, b) => a.grupo.localeCompare(b.grupo) || a.nome.localeCompare(b.nome));
}

/** Centros de custo: ativos primeiro; inativos aparecem, mas marcados. */
function opcoesCentro(cad) {
    return cadastros.projetosComId(cad)
        .filter((projeto) => projeto.nome_oficial !== "TESTE")
        .map((projeto) => ({
            nome: cadastros.nomeCentro(projeto), projeto: projeto.nome_oficial, id: projeto.id_conta_azul || null,
            ativo: projeto.ativo, id_sistema: projeto.id_sistema_projetos ?? null,
        }))
        .sort((a, b) => Number(b.ativo === true) - Number(a.ativo === true) || a.nome.localeCompare(b.nome));
}

function opcoes(cad) {
    return {
        campos: Object.entries(CAMPOS).map(([chave, campo]) => ({ chave, rotulo: campo.rotulo, erro_sugerido: campo.erro, tipo: campo.tipo })),
        // categoria: nome (como aparece na lista) da categoria que o tipo leva — a tela ja
        // preenche ao escolher o tipo; refeicao: a descricao ja vem "JANTAR - ".
        tipos: Object.entries(TIPOS).map(([codigo, tipo]) => ({ codigo, rotulo: tipo.rotulo, refeicao: Boolean(tipo.refeicao),
            categoria: tipo.categoria ? cadastros.categoriaPorNome(cad, tipo.categoria)?.nome || null : null })),
        categorias: opcoesCategoria(cad),
        centros: opcoesCentro(cad),
        cartoes: (cad.cartoes || []).map((cartao) => ({ codigo: cartao.codigo, rotulo: cartao.rotulo, forma: cartao.forma_pagamento,
            opcao_pix: Boolean(cartao.opcao_pix), rotulo_pix: cartao.rotulo_pix || null })),
        pessoas: (cad.pessoas || []).map((pessoa) => ({ id: pessoa.id, nome: pessoa.nome })),
        fornecedores: [...new Set([...(cad.fornecedores?.opcoes || []), ...Object.values(cad.fornecedores?.genericos_por_tipo || {}),
            ...(cad.fornecedores?.recorrentes || []).map((item) => item.nome)])],
        // Fornecedor que ja diz a categoria: a tela troca a categoria ao escolher o fornecedor.
        categoria_por_fornecedor: (cad.fornecedores?.categoria_por_fornecedor || []).map((regra) => ({ palavras: regra.palavras || [],
            categoria: cadastros.categoriaPorNome(cad, regra.categoria)?.nome || regra.categoria })),
        tipos_categoria_propria: [...require("./regras-vmac").TIPOS_CATEGORIA_PROPRIA],
        // Placa digitada na revisao -> categoria do veiculo (abastecimento) ou de manutencao dele.
        frota: (cad.veiculos || []).filter((v) => v.ativo !== false && v.placa).map((v) => ({ placa: cadastros.placaCanonica(v.placa),
            categoria: v.categoria_nome_conta_azul || null, manutencao: v.manutencao_categoria_nome || null })),
        tipos_erro: TIPOS_ERRO.map((codigo) => ({ codigo, rotulo: ROTULOS_ERRO[codigo] })),
        informados_pelo_operador: [...INFORMADOS_PELO_OPERADOR],
    };
}

// ---------------------------------------------------------------------------
// Normalizacao do valor digitado
// ---------------------------------------------------------------------------

function numeroBr(valor) {
    if (valor === null || valor === undefined || valor === "") return null;
    if (typeof valor === "number") return Number.isFinite(valor) ? valor : NaN;
    const texto = String(valor).trim().replace(/\s|R\$/gi, "");
    const normal = texto.includes(",") ? texto.replace(/\./g, "").replace(",", ".") : texto;
    return Number(normal);
}

function normalizarValor(chave, bruto) {
    const campo = CAMPOS[chave];
    if (bruto === null || bruto === undefined || String(bruto).trim() === "") return null;
    switch (campo.tipo) {
        case "data": {
            const texto = String(bruto).trim();
            const br = texto.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
            const iso = br ? `${br[3]}-${br[2]}-${br[1]}` : texto;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || Number.isNaN(Date.parse(`${iso}T12:00:00Z`))) throw new Error(`${campo.rotulo}: data inválida (${texto}).`);
            return iso;
        }
        case "numero": {
            const numero = numeroBr(bruto);
            if (!Number.isFinite(numero) || numero <= 0) throw new Error(`${campo.rotulo}: número inválido (${bruto}).`);
            return Math.round(numero * 1000) / 1000;
        }
        case "inteiro": {
            const numero = Number(String(bruto).replace(/\D/g, ""));
            if (!Number.isInteger(numero) || numero <= 0) throw new Error(`${campo.rotulo}: número inteiro inválido (${bruto}).`);
            return numero;
        }
        case "placa": {
            const placa = cadastros.placaCanonica(bruto);
            if (!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(placa)) throw new Error(`Placa inválida (${bruto}).`);
            return placa;
        }
        case "tipo": {
            const codigo = String(bruto).trim().toUpperCase();
            if (!TIPOS[codigo]) throw new Error(`Tipo desconhecido (${bruto}).`);
            return codigo;
        }
        default: {
            const texto = String(bruto).replace(/\s+/g, " ").trim();
            if (texto.length > 200) throw new Error(`${campo.rotulo}: texto longo demais.`);
            return texto;
        }
    }
}

// ---------------------------------------------------------------------------
// Aplicacao das correcoes nos campos da despesa
// ---------------------------------------------------------------------------

const MARCA = { origem: "correcao_humana" };

function aplicar(cad, campos, chave, valor) {
    const campo = CAMPOS[chave];
    if (campo.tipo === "categoria") {
        const conhecida = valor ? opcoesCategoria(cad).find((item) => normalizar(item.nome) === normalizar(valor)) : null;
        campos.categoria = { nome: conhecida?.nome || valor, id: conhecida?.id || null, ...MARCA };
        return;
    }
    if (campo.tipo === "centro") {
        let conhecido = valor ? opcoesCentro(cad).find((item) => normalizar(item.nome) === normalizar(valor) || normalizar(item.projeto) === normalizar(valor)) : null;
        // Digitado com um apelido do cadastro ("ADM", "Rota do Pequi"): resolve so se for exato e unico.
        if (valor && !conhecido) {
            const resolucao = cadastros.resolverProjeto(cad, valor);
            if (resolucao.status === "RESOLVIDO") conhecido = opcoesCentro(cad).find((item) => item.projeto === resolucao.projeto.nome_oficial) || null;
        }
        campos.centro_custo = {
            ...(campos.centro_custo || {}), nome: conhecido?.nome || valor, projeto: conhecido?.projeto || null,
            id: conhecido?.id || null, status: conhecido ? "ESCOLHIDO_NA_REVISAO" : "INFORMADO_NA_REVISAO", candidatos: [], ...MARCA,
        };
        return;
    }
    if (campo.tipo === "pagamento") {
        // "PIX" escolhido numa nota que ja tem a conta do PIX: mantem a conta.
        if (valor === "PIX" && campos.pagamento?.forma === "PIX" && campos.pagamento?.cartao) return;
        const cartao = valor ? (cad.cartoes || []).find((item) => item.codigo === valor) : null;
        campos.pagamento = cartao
            ? { forma: cartao.forma_pagamento, cartao: cartao.codigo, rotulo: cartao.rotulo, conta_id: cartao.conta_conta_azul_id || null, ...MARCA }
            : { forma: valor || null, cartao: null, rotulo: valor || null, ...MARCA };
        return;
    }
    if (campo.tipo === "conta_pix") {
        // So vale com pagamento PIX (se o pagamento mudou para cartao, a conta do PIX e ignorada).
        if (campos.pagamento?.forma !== "PIX") return false;
        const cartao = valor ? (cad.cartoes || []).find((item) => item.codigo === valor && item.forma_pagamento === "PIX") : null;
        if (valor && !cartao) throw new Error(`Conta do PIX desconhecida (${valor}).`);
        campos.pagamento = cartao
            ? { forma: "PIX", cartao: cartao.codigo, rotulo: cartao.rotulo, conta_id: cartao.conta_conta_azul_id || null, ...MARCA }
            : { forma: "PIX", cartao: null, rotulo: "PIX", ...MARCA };
        return;
    }
    const destino = pai(campos, campo.caminho);
    destino[campo.caminho.at(-1)] = valor;
    Object.assign(destino, MARCA);
    if (chave === "pessoas") destino.confirmado = true;
}

/** Valor atual de um campo, no formato que a Central compara e grava. */
function valorDe(campos, chave) {
    if (CAMPOS[chave].tipo === "pagamento") return campos?.pagamento?.cartao || campos?.pagamento?.forma || null;
    if (CAMPOS[chave].tipo === "conta_pix") return campos?.pagamento?.forma === "PIX" ? campos.pagamento.cartao || null : null;
    return ler(campos, CAMPOS[chave].caminho);
}

/**
 * Descricao de template acompanha os campos de que depende, a menos que a
 * pessoa tenha escrito a descricao a mao.
 */
/**
 * Centro de custo trocado para um ADMINISTRATIVO na revisao: a categoria
 * acompanha (refeicao e mercado -> Lanches e Refeições), salvo se a
 * pessoa ja escolheu a categoria ou se e material de campo.
 */
function ajustarCategoriaAdministrativa(cad, campos, registros) {
    const centroMudou = registros.some((item) => item.chave === "centro_custo");
    const categoriaEscolhida = registros.some((item) => item.chave === "categoria") || campos.categoria?.origem === "correcao_humana";
    if (!centroMudou || categoriaEscolhida || !/despesas\s+administrativas/i.test(String(campos.centro_custo?.nome || ""))) return;
    const tipo = campos.tipo?.valor;
    const material = /materiais de campo/i.test(String(campos.fornecedor?.valor || ""));
    if (material) return;
    const interno = TIPOS[tipo]?.refeicao || tipo === "MERCADO" ? "ALIMENTACAO EM CAMPO" : null;
    if (!interno) return;
    const categoria = cadastros.categoriaPorNome(cad, interno);
    if (categoria) campos.categoria = { nome: categoria.nome, id: categoria.id, origem: "despesa_administrativa" };
}

/** Fornecedor generico -> tipo de despesa (o revisor escolheu o fornecedor; o tipo acompanha). */
function tipoDoFornecedor(fornecedor, campos) {
    const nome = normalizar(fornecedor || "");
    const tipoAtual = campos.tipo?.valor;
    if (/^(restaurantes?|padaria|lanchonete)$/.test(nome)) {
        return TIPOS[tipoAtual]?.refeicao ? tipoAtual : refeicaoPeloHorario(campos.hora_da_nota?.valor) || "ALMOCO";
    }
    if (/^(hoteis|hotel|pousada)$/.test(nome)) return "HOSPEDAGEM";
    if (/^postos? de combustive(l|is)$/.test(nome)) return "ABASTECIMENTO";
    if (/^materiais de campo$/.test(nome)) return "OUTROS";
    if (/^manutencao veiculos$/.test(nome)) return "MANUTENCAO";
    return null;
}

/**
 * A nota acompanha a mudanca feita na revisao: fornecedor escolhido muda o tipo;
 * tipo novo traz a categoria e o fornecedor do tipo (quando a pessoa nao os
 * escolheu). O ajuste automatico do tipo fica registrado como correcao, para
 * a IA aprender que errou o tipo.
 */
function acompanharTipo(cad, campos, registros) {
    const mudou = (chave) => registros.some((item) => item.chave === chave);
    if (mudou("fornecedor") && !mudou("tipo")) {
        const novo = tipoDoFornecedor(campos.fornecedor?.valor, campos);
        const anterior = campos.tipo?.valor;
        if (novo && novo !== anterior) {
            campos.tipo = { valor: novo, origem: "correcao_humana", via: "fornecedor" };
            registros.push({ chave: "tipo", anterior, novo, tipoErro: "CLASSIFICACAO", observacao: `ajustado pelo fornecedor escolhido (${campos.fornecedor.valor})` });
        }
    }
    if (!mudou("tipo")) return;
    const tipo = campos.tipo?.valor;
    if (!mudou("categoria") && campos.categoria?.origem !== "correcao_humana" && tipo !== "ABASTECIMENTO") {
        const doTipo = TIPOS[tipo]?.categoria ? cadastros.categoriaPorNome(cad, TIPOS[tipo].categoria) : null;
        campos.categoria = doTipo ? { nome: doTipo.nome, id: doTipo.id, origem: "regra_do_tipo" } : { nome: null, id: null, origem: null };
    }
    const generico = cad.fornecedores?.genericos_por_tipo?.[tipo];
    if (!mudou("fornecedor") && campos.fornecedor?.origem !== "correcao_humana" && generico) {
        campos.fornecedor = { ...(campos.fornecedor || {}), valor: generico, origem: "fornecedor_generico_do_tipo" };
    }
    if (tipo !== "ABASTECIMENTO") delete campos.placa_veiculo;
}

function atualizarDescricao(campos) {
    if (campos.descricao?.origem === "correcao_humana") return;
    const tipo = campos.tipo?.valor;
    const complemento = campos.descricao?.complemento || null;
    if (tipo === "ABASTECIMENTO") {
        const ab = campos.abastecimento || {};
        const litros = ab.litros?.valor;
        // Gerador: sem placa nem odometro e poucos litros (mesmo criterio da
        // classificacao inicial) -- "GERADOR - 10,01L" em vez do template de posto.
        const gerador = Number(litros) > 0 && Number(litros) <= LITROS_MAXIMO_GERADOR && !ab.placa?.valor && !ab.odometro?.valor;
        campos.descricao = gerador
            ? { valor: `GERADOR - ${litrosBr(litros)}L`, origem: "template_gerador" }
            : { valor: descricaoAbastecimento({ litros, odometro: ab.odometro?.valor, placa: ab.placa?.valor }), origem: "template_abastecimento" };
    } else if (TIPOS[tipo]?.refeicao || tipo === "HOSPEDAGEM") {
        campos.descricao = { valor: descricaoRefeicao(tipo, campos.pessoas?.valor), origem: "template_refeicao", estimada: !campos.pessoas?.confirmado };
    }
    // "- REEMBOLSO ALMIR" / "- PAGO PIX MURILLO" continua no fim da descricao refeita.
    if (complemento && campos.descricao) campos.descricao = { ...campos.descricao, valor: comComplemento(campos.descricao.valor, complemento), complemento };
}

/**
 * Corrige um ou mais campos de uma despesa em revisao.
 *
 * @param {Array<{campo:string, valor:any, tipo_erro?:string, observacao?:string}>} alteracoes
 *   `observacao`: explicacao livre do erro (obrigatoria quando tipo_erro = OUTRO)
 * @param {string} autor — quem corrigiu (obrigatorio)
 */
function corrigir(db, cad, despesaId, alteracoes, autor) {
    const quem = String(autor || "").trim();
    if (!quem) throw new Error("Informe quem está revisando.");
    if (!Array.isArray(alteracoes) || !alteracoes.length) throw new Error("Nenhuma correção enviada.");
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) throw new Error(`Despesa #${despesaId} não encontrada.`);
    if (!EDITAVEIS.includes(despesa.estado)) throw new Error(`Despesa #${despesaId} está ${despesa.estado}; reabra antes de corrigir.`);

    const campos = structuredClone(despesa.campos);
    const registros = [];
    for (const alteracao of alteracoes) {
        const chave = String(alteracao?.campo || "");
        if (!CAMPOS[chave]) throw new Error(`Campo não editável: ${chave}.`);
        const novo = normalizarValor(chave, alteracao.valor);
        const anterior = valorDe(campos, chave);
        const tipoErro = alteracao.tipo_erro || erroSugerido(chave, anterior);
        if (!TIPOS_ERRO.includes(tipoErro)) throw new Error(`Tipo de erro inválido: ${tipoErro}.`);
        const observacao = String(alteracao.observacao || "").replace(/\s+/g, " ").trim();
        if (observacao.length > 300) throw new Error(`${CAMPOS[chave].rotulo}: explicação longa demais (máximo 300 caracteres).`);
        // Motivo "Outro" sem explicacao e aceito (pedido do Yan, 16/11/2026: nao quer essa barreira).
        if (iguais(anterior, novo)) continue;
        if (aplicar(cad, campos, chave, novo) === false) continue;
        registros.push({ chave, anterior, novo, tipoErro, observacao: observacao || null });
    }
    if (!registros.length) return { despesa, alteradas: 0 };
    acompanharTipo(cad, campos, registros);
    atualizarDescricao(campos);
    // Conta do PIX = Reembolso: "(REEMBOLSO)" no fim da descricao (sai se trocar a conta).
    marcarReembolso(campos);
    ajustarCategoriaAdministrativa(cad, campos, registros);

    transacao(db, () => {
        const inserir = db.prepare(`INSERT INTO correcoes (despesa_id, campo, valor_anterior, valor_novo, tipo_erro, observacao, autor, em)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const item of registros) inserir.run(despesaId, item.chave, json(item.anterior), json(item.novo), item.tipoErro, item.observacao, quem, agora());
        // Despesa antiga (antes da migracao 2) sem a previa original: guarda a de agora como base.
        db.prepare(`UPDATE despesas SET campos = ?, campos_originais = COALESCE(campos_originais, ?), revisado_por = ?, revisado_em = ?,
            atualizado_em = ? WHERE id = ?`).run(json(campos), json(despesa.campos), quem, agora(), agora(), despesaId);
    });
    return { despesa: lerDespesa(db, despesaId), alteradas: registros.length };
}

// ---------------------------------------------------------------------------
// Aprovar / descartar / reabrir
// ---------------------------------------------------------------------------

function faltandoParaAprovar(campos) {
    const faltando = OBRIGATORIOS_PARA_APROVAR.filter((chave) => {
        const valor = valorDe(campos, chave);
        return valor === null || valor === undefined || valor === "";
    });
    // PIX sem a conta de onde saiu: o lancamento nao teria conta financeira.
    if (campos?.pagamento?.forma === "PIX" && !campos.pagamento.cartao) faltando.push("conta_pix");
    return faltando;
}

/** Entrada do exemplo: so o que a IA tinha no momento (leitura + mensagem), nunca a resposta. */
function entradaDoExemplo(db, despesa) {
    const documento = despesa.documento_id ? db.prepare("SELECT ocr, papel FROM documentos WHERE id = ?").get(despesa.documento_id) : null;
    const mensagem = despesa.mensagem_ref ? db.prepare("SELECT texto, pessoa_id, grupo_id, enviada_em FROM mensagens WHERE id = ?").get(despesa.mensagem_ref) : null;
    const lote = despesa.lote_id ? db.prepare("SELECT data_declarada, projeto_texto, cartao, quantidades, observacoes FROM lotes WHERE id = ?").get(despesa.lote_id) : null;
    return {
        ocr: documento ? lerJson(documento.ocr, null) : null,
        mensagem: mensagem ? { texto: mensagem.texto, pessoa_id: mensagem.pessoa_id, enviada_em: mensagem.enviada_em } : null,
        lote: lote ? { ...lote, quantidades: lerJson(lote.quantidades, null), observacoes: lerJson(lote.observacoes, null) } : null,
        previa_da_ia: despesa.campos_originais || null,
        // O que a pessoa corrigiu, com o motivo e a explicacao: diz a IA o que
        // ela errou (e o que simplesmente nao foi informado).
        // Comentario livre do revisor: explica o caso (ex.: duas notas na mesma foto).
        comentario_da_revisao: despesa.comentario_ia || null,
        correcoes_da_revisao: db.prepare("SELECT campo, tipo_erro, observacao FROM correcoes WHERE despesa_id = ? ORDER BY id").all(despesa.id)
            .map((linha) => ({ campo: linha.campo, motivo: linha.tipo_erro, explicacao: linha.observacao || null })),
    };
}

// Campos que a pessoa pode marcar como "nao vale para treino" ao aprovar (ex.:
// nota antiga lancada sem saber o centro de custo e o cartao reais).
const CAMPOS_EXCLUIVEIS_DO_TREINO = ["centro_custo", "pagamento"];

function rotulosDoExemplo(campos, naoUsar = []) {
    const rotulos = {};
    for (const chave of Object.keys(CAMPOS)) rotulos[chave] = valorDe(campos, chave);
    rotulos.categoria_id = campos.categoria?.id || null;
    rotulos.centro_custo_id = campos.centro_custo?.id || null;
    rotulos.sem_comprovante = Boolean(campos.sem_comprovante?.valor);
    const ignorados = [...new Set(naoUsar)].filter((chave) => CAMPOS_EXCLUIVEIS_DO_TREINO.includes(chave));
    if (ignorados.length) rotulos._nao_usar_no_treino = ignorados;
    return rotulos;
}

/** Campos que faltaram na aprovacao: fora do treino e da medicao (vazio nao e resposta certa). */
function rotulosComFaltantes(rotulos, faltando) {
    if (!faltando.length) return rotulos;
    return { ...rotulos, _faltou_na_aprovacao: faltando, _nao_usar_no_treino: [...new Set([...(rotulos._nao_usar_no_treino || []), ...faltando])] };
}

function mudarEstado(db, despesa, para, motivo, autor) {
    db.prepare("UPDATE despesas SET estado = ?, revisado_por = ?, revisado_em = ?, atualizado_em = ? WHERE id = ?")
        .run(para, autor, agora(), agora(), despesa.id);
    registrarHistorico(db, despesa.id, despesa.estado, para, motivo);
}

/**
 * Aprovacao humana. A despesa vira exemplo de treino validado.
 * NAO lanca no Conta Azul: o lancamento real e outra etapa, ainda desligada.
 */
function aprovar(db, despesaId, autor, { naoUsarNoTreino = [] } = {}) {
    const quem = String(autor || "").trim();
    if (!quem) throw new Error("Informe quem está aprovando.");
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) throw new Error(`Despesa #${despesaId} não encontrada.`);
    if (!EDITAVEIS.includes(despesa.estado)) throw new Error(`Despesa #${despesaId} está ${despesa.estado}; não pode ser aprovada.`);
    const faltando = faltandoParaAprovar(despesa.campos);
    // Faltou informacao (operador nao mandou): aprova so com o porque escrito no
    // comentario para a IA; os campos faltantes ficam fora do treino.
    if (faltando.length && !String(despesa.comentario_ia || "").trim()) {
        const nomes = faltando.map((chave) => CAMPOS[chave]?.rotulo || chave);
        throw new Error(`Preencha antes de aprovar: ${nomes.join(", ")}. Ou escreva no "Comentário para a IA" por que está aprovando assim.`);
    }
    transacao(db, () => {
        mudarEstado(db, despesa, ESTADOS.APROVADO, "aprovada_na_central", quem);
        db.prepare(`INSERT INTO exemplos_treino (despesa_id, rotulos, entrada, aprovado_por, aprovado_em) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(despesa_id) DO UPDATE SET rotulos = excluded.rotulos, entrada = excluded.entrada,
                aprovado_por = excluded.aprovado_por, aprovado_em = excluded.aprovado_em`)
            .run(despesaId, json(rotulosComFaltantes(rotulosDoExemplo(despesa.campos, naoUsarNoTreino), faltando)), json(entradaDoExemplo(db, despesa)), quem, agora());
    });
    return lerDespesa(db, despesaId);
}

/**
 * Aprova varias de uma vez (botao "Aprovar todas desta lista", ex.: todas as
 * notas de um dia ja conferidas). Cada uma passa pela mesma conferencia de
 * aprovar(): a que estiver faltando campo obrigatorio (sem comentario dizendo
 * por que) nao e aprovada e volta em `falhas` com o motivo.
 */
function aprovarVarias(db, ids, autor) {
    const quem = String(autor || "").trim();
    if (!quem) throw new Error("Informe quem está aprovando.");
    const lista = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
    if (!lista.length) throw new Error("Nenhuma nota para aprovar.");
    const aprovadas = [];
    const falhas = [];
    for (const id of lista) {
        try {
            aprovar(db, id, quem);
            aprovadas.push(id);
        } catch (erro) { falhas.push({ id, erro: erro.message }); }
    }
    return { aprovadas, falhas };
}

/**
 * Corrige uma nota JA APROVADA (botao "Editar" em Prontas para enviar), sem ela
 * sair da etapa: reabre, corrige e aprova de novo numa transacao so — se a
 * aprovacao falhar (ex.: campo obrigatorio apagado), nada muda.
 * (A rota barra nota ja lancada no Conta Azul oficial: corrigir aqui nao muda la.)
 */
function corrigirAprovada(db, cad, despesaId, alteracoes, autor, opcoesAprovar = {}) {
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) throw new Error(`Despesa #${despesaId} não encontrada.`);
    if (despesa.estado !== ESTADOS.APROVADO) throw new Error(`Despesa #${despesaId} está ${despesa.estado}; o "Editar" é para nota aprovada.`);
    // Campos que ja estavam fora do treino continuam fora.
    const exemplo = db.prepare("SELECT rotulos FROM exemplos_treino WHERE despesa_id = ?").get(despesaId);
    let jaFora = [];
    try { jaFora = JSON.parse(exemplo?.rotulos || "{}")._nao_usar_no_treino || []; } catch (_) { /* sem exemplo */ }
    const naoUsarNoTreino = [...new Set([...jaFora, ...(opcoesAprovar.naoUsarNoTreino || [])])];
    return transacao(db, () => {
        reabrir(db, despesaId, "editada depois de aprovada", autor);
        if (Array.isArray(alteracoes) && alteracoes.length) corrigir(db, cad, despesaId, alteracoes, autor);
        return aprovar(db, despesaId, autor, { ...opcoesAprovar, naoUsarNoTreino });
    });
}

/**
 * Duplica uma nota (ex.: um comprovante com 2 pedagios iguais que virou uma
 * despesa so). A copia usa a mesma foto, mensagem e lote, vai para "Para
 * revisar" com os mesmos campos, e nunca e regerada (nao tem leitura propria).
 */
/**
 * Diz de quem e a nota (ex.: caiu em "Nao identificado" e agora se sabe quem
 * mandou). Vale para a FOTO inteira (todas as notas dela). Com
 * `todasDoNumero`, vincula o numero do WhatsApp a pessoa: as outras notas
 * desse numero e as proximas fotos tambem vao para ela.
 * A nota passa a ser da pessoa em tudo: aba, pasta do Drive, regras dela.
 */
function atribuirNota(db, cad, despesaId, pessoaId, autor, { todasDoNumero = false, regras = {}, hoje = new Date() } = {}) {
    const quem = String(autor || "").trim();
    if (!quem) throw new Error("Informe quem está revisando.");
    const pessoa = (cad.pessoas || []).find((item) => item.id === String(pessoaId || ""));
    if (!pessoa) throw new Error("Escolha uma pessoa do cadastro.");
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) throw new Error(`Despesa #${despesaId} não encontrada.`);
    if (despesa.estado === ESTADOS.DESCARTADO) throw new Error(`Despesa #${despesaId} está descartada.`);
    const mensagem = despesa.mensagem_ref ? db.prepare("SELECT * FROM mensagens WHERE id = ?").get(despesa.mensagem_ref) : null;
    const numeroReal = mensagem && /@(s\.whatsapp\.net|lid)$/.test(String(mensagem.remetente_id || ""));
    if (todasDoNumero && numeroReal) {
        const r = vincularRemetente(db, cad, mensagem.remetente_id, pessoa.id, { regras, hoje });
        db.prepare(`UPDATE despesas SET pasta_drive_operador = NULL, pasta_drive_definida_por = NULL, pasta_drive_definida_em = NULL
            WHERE mensagem_ref IN (SELECT id FROM mensagens WHERE remetente_id = ?)`).run(String(mensagem.remetente_id));
        registrarHistorico(db, despesaId, despesa.estado, despesa.estado, `numero_vinculado_a_${pessoa.id}_por_${quem}`);
        return { pessoa: pessoa.nome, notas: 1 + r.regeradas, numero_vinculado: true, regeradas: r.regeradas };
    }
    // So esta foto: as notas da mesma mensagem (foto com 2 notas, copias) vao juntas.
    const ids = mensagem
        ? db.prepare("SELECT id FROM despesas WHERE mensagem_ref = ? AND estado <> 'DESCARTADO'").all(mensagem.id).map((l) => l.id)
        : [Number(despesaId)];
    transacao(db, () => {
        if (mensagem) {
            const interpretacao = lerJson(mensagem.interpretacao, {});
            interpretacao.atribuicao = { pessoa_id: pessoa.id, por: quem, desde: agora(), origem: "central", enviada_por: mensagem.pessoa_id || null };
            db.prepare("UPDATE mensagens SET pessoa_id = ?, interpretacao = ? WHERE id = ?").run(pessoa.id, json(interpretacao), mensagem.id);
        }
        for (const id of ids) {
            const linha = lerDespesa(db, id);
            const campos = { ...linha.campos, remetente: { ...(linha.campos.remetente || {}), valor: pessoa.nome, pessoa_id: pessoa.id, origem: "atribuida_na_central", por: quem } };
            // A pasta do Drive passa a ser a da pessoa (some a pasta escolhida a mao antes);
            // a rotina do Drive move a foto que ja estava arquivada.
            db.prepare(`UPDATE despesas SET campos = ?, atualizado_em = ?, pasta_drive_operador = NULL, pasta_drive_definida_por = NULL, pasta_drive_definida_em = NULL
                WHERE id = ?`).run(json(campos), agora(), id);
            registrarHistorico(db, id, linha.estado, linha.estado, `atribuida_a_${pessoa.id}_por_${quem}`);
        }
    });
    // Previa refeita com as regras da pessoa (so as que ninguem corrigiu ainda).
    let regeradas = 0;
    for (const id of ids) {
        try { regenerarPrevia(db, cad, id, { regras, hoje }); regeradas += 1; } catch (_) { /* corrigida/aprovada: so troca o dono */ }
    }
    return { pessoa: pessoa.nome, notas: ids.length, numero_vinculado: false, regeradas };
}

function duplicar(db, despesaId, autor) {
    const quem = String(autor || "").trim();
    if (!quem) throw new Error("Informe quem está revisando.");
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) throw new Error(`Despesa #${despesaId} não encontrada.`);
    if (despesa.estado === ESTADOS.DESCARTADO) throw new Error(`Despesa #${despesaId} está descartada; não dá para duplicar.`);
    const campos = { ...structuredClone(despesa.campos), copia_de: { valor: Number(despesaId), por: quem, em: agora() } };
    const pendencias = [`Cópia da #${despesaId} (feita por ${quem}): confira o valor e os dados desta nota.`];
    const original = db.prepare("SELECT pasta_drive_operador, pasta_drive_definida_por, pasta_drive_definida_em FROM despesas WHERE id = ?").get(despesaId);
    return transacao(db, () => {
        const { lastInsertRowid } = db.prepare(`INSERT INTO despesas (documento_id, midia_id, mensagem_ref, lote_id, estado, campos, campos_originais, pendencias, avisos,
                duplicada_de, criado_em, atualizado_em, pasta_drive_operador, pasta_drive_definida_por, pasta_drive_definida_em)
            VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`).run(
            despesa.midia_id ?? null, despesa.mensagem_ref ?? null, despesa.lote_id ?? null, ESTADOS.AGUARDANDO_REVISAO,
            json(campos), json(campos), json(pendencias), json(despesa.avisos || []), agora(), agora(),
            original?.pasta_drive_operador ?? null, original?.pasta_drive_definida_por ?? null, original?.pasta_drive_definida_em ?? null);
        const novaId = Number(lastInsertRowid);
        registrarHistorico(db, novaId, null, ESTADOS.AGUARDANDO_REVISAO, `duplicada da #${despesaId} por ${quem}`);
        registrarHistorico(db, Number(despesaId), despesa.estado, despesa.estado, `duplicada por ${quem}: cópia #${novaId}`);
        return lerDespesa(db, novaId);
    });
}

/** Descarta (nao e despesa, foto ilegivel, duplicata confirmada...). Sai do treino. */
function descartar(db, despesaId, motivo, autor) {
    const quem = String(autor || "").trim();
    const porque = String(motivo || "").trim();
    if (!quem) throw new Error("Informe quem está revisando.");
    if (!porque) throw new Error("Informe o motivo do descarte.");
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) throw new Error(`Despesa #${despesaId} não encontrada.`);
    if (despesa.estado === ESTADOS.DESCARTADO) return despesa;
    transacao(db, () => {
        mudarEstado(db, despesa, ESTADOS.DESCARTADO, `descartada: ${porque}`.slice(0, 300), quem);
        db.prepare("DELETE FROM exemplos_treino WHERE despesa_id = ?").run(despesaId);
    });
    return lerDespesa(db, despesaId);
}

/**
 * Volta para revisao: aprovada (o exemplo sai do treino ate nova aprovacao),
 * descartada, ou duplicata que a pessoa confirmou ser outra compra.
 */
function reabrir(db, despesaId, motivo, autor) {
    const quem = String(autor || "").trim();
    if (!quem) throw new Error("Informe quem está revisando.");
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) throw new Error(`Despesa #${despesaId} não encontrada.`);
    if (EDITAVEIS.includes(despesa.estado)) return despesa;
    transacao(db, () => {
        mudarEstado(db, despesa, ESTADOS.AGUARDANDO_REVISAO, `reaberta: ${String(motivo || "sem motivo").trim()}`.slice(0, 300), quem);
        db.prepare("DELETE FROM exemplos_treino WHERE despesa_id = ?").run(despesaId);
    });
    return lerDespesa(db, despesaId);
}

/**
 * Manda uma nota (antiga) para o "Treino IA", ou devolve para a esteira.
 * No Treino IA a nota continua podendo ser revisada e aprovada (vira exemplo
 * para a IA), mas sai de "Para revisar"/"Prontas"/"Enviadas" e nunca e enviada
 * ao Conta Azul. Nota do historico importado ja nasce la e nao volta.
 */
function moverParaTreino(db, despesaId, ativo, autor) {
    const quem = String(autor || "").trim();
    if (!quem) throw new Error("Informe quem está revisando.");
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) throw new Error(`Despesa #${despesaId} não encontrada.`);
    if (!ativo) {
        const remetente = despesa.mensagem_ref ? db.prepare("SELECT remetente_id FROM mensagens WHERE id = ?").get(despesa.mensagem_ref)?.remetente_id : null;
        if (String(remetente || "").startsWith("historico:")) throw new Error(`A nota #${despesaId} veio do histórico importado: ela só existe para o Treino IA.`);
    }
    transacao(db, () => {
        db.prepare("UPDATE despesas SET treino_ia_por = ?, treino_ia_em = ?, atualizado_em = ? WHERE id = ?")
            .run(ativo ? quem : null, ativo ? agora() : null, agora(), despesaId);
        registrarHistorico(db, despesaId, despesa.estado, despesa.estado, ativo ? `movida para o Treino IA (${quem})` : `voltou do Treino IA para a esteira (${quem})`);
    });
    return lerDespesa(db, despesaId);
}

/**
 * Marca campos de exemplos JA aprovados como "nao valem para treino" (ex.:
 * centro de custo e pagamento inventados em notas antigas).
 */
function marcarNaoUsarNoTreino(db, despesaIds, campos, autor) {
    const quem = String(autor || "").trim();
    if (!quem) throw new Error("Informe quem está alterando.");
    const validos = campos.filter((chave) => CAMPOS_EXCLUIVEIS_DO_TREINO.includes(chave));
    let alterados = 0;
    transacao(db, () => {
        for (const id of despesaIds) {
            const exemplo = db.prepare("SELECT rotulos FROM exemplos_treino WHERE despesa_id = ?").get(id);
            if (!exemplo) continue;
            const rotulos = lerJson(exemplo.rotulos, {});
            rotulos._nao_usar_no_treino = [...new Set([...(rotulos._nao_usar_no_treino || []), ...validos])];
            db.prepare("UPDATE exemplos_treino SET rotulos = ? WHERE despesa_id = ?").run(json(rotulos), id);
            registrarHistorico(db, id, "APROVADO", "APROVADO", `treino: nao usar ${validos.join(", ")} (${quem})`);
            alterados += 1;
        }
    });
    return { alterados };
}

/**
 * Confirma de quem e um id do WhatsApp e regera as previas ainda sem correcao
 * desse remetente (o remetente passa a ser reconhecido daqui em diante).
 */
function vincularRemetente(db, cad, whatsappId, pessoaId, { regras = {}, hoje = new Date(), origem = "confirmacao_central" } = {}) {
    if (!cad.pessoas.some((pessoa) => pessoa.id === pessoaId)) throw new Error("Pessoa não cadastrada.");
    contexto.vincularRemetente(db, whatsappId, pessoaId, origem);
    const pendentes = db.prepare(`
        SELECT d.id FROM despesas d JOIN mensagens m ON m.id = d.mensagem_ref
        WHERE m.remetente_id = ? AND d.estado IN (${ESTADOS_REGERAVEIS.map(() => "?").join(",")})
          AND NOT EXISTS (SELECT 1 FROM correcoes c WHERE c.despesa_id = d.id)`).all(String(whatsappId), ...ESTADOS_REGERAVEIS);
    for (const linha of pendentes) regenerarPrevia(db, cad, linha.id, { regras, hoje });
    return { regeradas: pendentes.length };
}

/**
 * Refaz, com os cadastros atuais, todas as previas em revisao que ninguem
 * corrigiu ainda (ex.: depois de cadastrar um projeto ou um apelido novo).
 */
function regenerarPendentes(db, cad, { regras = {}, hoje = new Date() } = {}) {
    const linhas = db.prepare(`
        SELECT d.id FROM despesas d
        WHERE d.estado IN (${ESTADOS_REGERAVEIS.map(() => "?").join(",")}) AND d.mensagem_ref IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM correcoes c WHERE c.despesa_id = d.id)`).all(...ESTADOS_REGERAVEIS);
    const falhas = [];
    for (const { id } of linhas) {
        try { regenerarPrevia(db, cad, id, { regras, hoje }); } catch (erro) { falhas.push({ id, erro: erro.message }); }
    }
    return { regeradas: linhas.length - falhas.length, falhas };
}

// ---------------------------------------------------------------------------
// Consultas para o painel
// ---------------------------------------------------------------------------

// ESTEIRA: cada nota real fica numa etapa so.
//   revisar   -> aguardando revisao (inclui as "classificadas", que eram uma aba a parte)
//   aprovadas -> "Prontas para enviar": aprovadas que ainda nao subiram para a conta OFICIAL
//   problema  -> o envio para a OFICIAL falhou, ficou incompleto/incerto ou subiu sem a foto
//   enviadas  -> lancadas na conta OFICIAL (envio para a conta de teste nao conta: e ensaio)
// As tres ultimas sao todas estado APROVADO: a etapa vem do ULTIMO envio da nota
// para a empresa oficial (tabela envios_conta_azul), nada novo e gravado.
const ETAPAS_ENVIO = ["aprovadas", "problema", "enviadas"];
const ABAS = {
    revisar: [ESTADOS.AGUARDANDO_REVISAO, ESTADOS.CLASSIFICADO],
    aprovadas: [ESTADOS.APROVADO],
    problema: [ESTADOS.APROVADO],
    enviadas: [ESTADOS.APROVADO],
    fora: [ESTADOS.BLOQUEADO_DUPLICADO, ESTADOS.DESCARTADO],
    // Notas do treino com o historico (ferramentas/treino-historico.js): ficam
    // aqui, fora da esteira — inclusive as ja aprovadas, que sao notas ANTIGAS
    // ja lancadas no Conta Azul (envia-las de novo duplicaria o lancamento).
    simuladas: [ESTADOS.AGUARDANDO_REVISAO, ESTADOS.CLASSIFICADO, ESTADOS.APROVADO],
};
// "Treino IA": historico antigo (treino-historico.js) ou nota antiga mandada a mao pelo botao.
const SIMULADA_SQL = "(COALESCE(msg.remetente_id, '') LIKE 'historico:%' OR d.treino_ia_em IS NOT NULL)";
/** Filtro de origem por aba: simuladas so na aba delas; na esteira, so as reais. */
const filtroOrigem = (aba) => (aba === "simuladas" ? `AND ${SIMULADA_SQL}` : ["revisar", ...ETAPAS_ENVIO].includes(aba) ? `AND NOT ${SIMULADA_SQL}` : "");

/** Literal SQL seguro do ID da empresa oficial (vem do config; so letras, numeros e hifen). */
const empresaSql = (empresaOficial) => (/^[A-Za-z0-9-]+$/.test(String(empresaOficial || "")) ? `'${empresaOficial}'` : "NULL");

/** Etapa de envio de uma nota APROVADA, pelo ultimo envio dela para a conta oficial. */
function etapaEnvioSql(empresaOficial) {
    return `COALESCE((SELECT CASE
            WHEN e.status = 'ENVIADO' AND COALESCE(CASE WHEN json_valid(e.relatorio) THEN json_extract(e.relatorio, '$.anexo.ok') END, 1) <> 0 THEN 'enviadas'
            WHEN e.status = 'EM_ANDAMENTO' THEN 'aprovadas'
            ELSE 'problema' END
        FROM envios_conta_azul e WHERE e.despesa_id = d.id AND e.empresa_id = ${empresaSql(empresaOficial)} AND e.status <> 'SUBSTITUIDO'
        ORDER BY e.id DESC LIMIT 1), 'aprovadas')`;
}

/** Em qual aba a nota esta (para a contagem e para a busca). */
function abaDaNota(estadoNota, simulada, etapaEnvio) {
    if (simulada && ABAS.simuladas.includes(estadoNota)) return "simuladas";
    if (estadoNota === ESTADOS.APROVADO) return etapaEnvio || "aprovadas";
    return Object.keys(ABAS).find((chave) => !["simuladas", ...ETAPAS_ENVIO].includes(chave) && ABAS[chave].includes(estadoNota)) || null;
}

/** Quantas notas em cada aba (os numeros nas abas e na barra da esteira). */
function contarAbas(db, empresaOficial) {
    const contagem = Object.fromEntries(Object.keys(ABAS).map((nome) => [nome, 0]));
    for (const { estado, simulada, etapa, total } of db.prepare(`SELECT d.estado, (${SIMULADA_SQL}) AS simulada,
            CASE WHEN d.estado = '${ESTADOS.APROVADO}' THEN ${etapaEnvioSql(empresaOficial)} END AS etapa, COUNT(*) AS total
        FROM despesas d LEFT JOIN mensagens msg ON msg.id = d.mensagem_ref GROUP BY 1, 2, 3`).all()) {
        const nome = abaDaNota(estado, simulada, etapa);
        if (nome) contagem[nome] += total;
    }
    return contagem;
}

/** "150", "150,50", "R$ 1.234,56" -> numero; texto que nao e valor -> null. */
function valorDaBusca(texto) {
    const limpo = String(texto || "").replace(/r\$|\s/gi, "");
    if (!/^\d[\d.,]*$/.test(limpo)) return null;
    const normal = limpo.includes(",") ? limpo.replace(/\./g, "").replace(",", ".") : limpo;
    const numero = Number(normal);
    return Number.isFinite(numero) ? numero : null;
}

/**
 * Busca rapida em TODAS as etapas de uma vez (fornecedor, descricao, quem
 * mandou, centro de custo, numero da nota ou valor). Cada item diz em que aba
 * esta, para a pessoa se localizar.
 */
function buscar(db, texto, { empresaOficial = null, limite = 200 } = {}) {
    const termo = String(texto || "").trim().toLowerCase();
    if (!termo) return [];
    const numeroNota = /^#?\d+$/.test(termo) ? Number(termo.replace("#", "")) : null;
    const valor = valorDaBusca(termo);
    const como = `%${termo.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    // "sem leitura": notas com foto que o Azure nao leu (cota do mes acabou ou leitura falhou).
    const semLeitura = /^sem leitura$/.test(termo) ? 1 : 0;
    const etapa = etapaEnvioSql(empresaOficial);
    const texto_ = (expr) => `lower(COALESCE(${expr}, '')) LIKE ? ESCAPE '\\'`;
    const linhas = db.prepare(`
        SELECT d.*, m.recebida_em, msg.remetente_nome, ${OPERADOR_SQL} AS operador, (${SIMULADA_SQL}) AS simulada,
            CASE WHEN d.estado = '${ESTADOS.APROVADO}' THEN ${etapa} END AS etapa_envio,
            (SELECT COUNT(*) FROM correcoes c WHERE c.despesa_id = d.id) AS correcoes
        FROM despesas d LEFT JOIN midias m ON m.id = d.midia_id LEFT JOIN mensagens msg ON msg.id = d.mensagem_ref
        WHERE ${texto_("json_extract(d.campos, '$.fornecedor.valor')")} OR ${texto_("json_extract(d.campos, '$.descricao.valor')")}
            OR ${texto_("msg.remetente_nome")} OR ${texto_("json_extract(d.campos, '$.remetente.valor')")} OR ${texto_("json_extract(d.campos, '$.centro_custo.nome')")}
            OR d.id = ? OR ABS(COALESCE(json_extract(d.campos, '$.valor.valor'), -1) - ?) < 0.005
            OR (? = 1 AND d.midia_id IS NOT NULL AND d.documento_id IS NULL AND d.estado NOT IN ('DESCARTADO', 'BLOQUEADO_DUPLICADO'))
        ORDER BY COALESCE(m.recebida_em, d.criado_em) DESC, d.id DESC LIMIT ?`)
        .all(como, como, como, como, como, numeroNota ?? -1, valor ?? -1e9, semLeitura, limite);
    return linhas.map((linha) => ({ ...resumo(linha), aba: abaDaNota(linha.estado, linha.simulada, linha.etapa_envio) }));
}

// Operador = a PESSOA que mandou a nota (nao o grupo: um grupo pode ter
// varios operadores). Sem vinculo, cai em "nao identificado".
const SEM_OPERADOR = "nao_identificado";
const OPERADOR_SQL = `COALESCE(msg.pessoa_id, json_extract(d.campos, '$.remetente.pessoa_id'), '${SEM_OPERADOR}')`;

function nomeDoOperador(id, nomes, nomeNoWhatsApp = null) {
    if (id === SEM_OPERADOR) return "Não identificado";
    return nomes.get(id) || nomeNoWhatsApp || id;
}

/** id -> nome das pessoas do cadastro (para os rotulos). */
function nomesDasPessoas(cad) {
    return new Map((cad?.pessoas || []).map((pessoa) => [pessoa.id, pessoa.nome]));
}

function resumo(linha) {
    const campos = lerJson(linha.campos, {});
    return {
        id: linha.id, estado: linha.estado, midia_id: linha.midia_id, operador: linha.operador || null,
        data: campos.data_competencia?.valor || null, valor: campos.valor?.valor ?? null,
        fornecedor: campos.fornecedor?.valor || null, tipo: campos.tipo?.valor || null,
        descricao: campos.descricao?.valor || null, centro_custo: campos.centro_custo?.nome || null,
        remetente: campos.remetente?.valor || linha.remetente_nome || null,
        pendencias: lerJson(linha.pendencias, []).length, recebida_em: linha.recebida_em || linha.criado_em,
        sem_comprovante: Boolean(campos.sem_comprovante?.valor), corrigida: Boolean(linha.correcoes),
    };
}

const DATA_DA_NOTA_SQL = "json_extract(d.campos, '$.data_competencia.valor')";
// recebida_em e UTC: foto das 23h de Brasilia ja e "amanha" em UTC. Brasil sem horario de verao.
const DATA_RECEBIDA_SQL = "date(COALESCE(m.recebida_em, d.criado_em), '-3 hours')";
const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Filtro de periodo (datas AAAA-MM-DD, inclusivas). Pela data da nota
 * (competencia) ou pela data em que a foto chegou. Devolve SQL + parametros.
 */
function filtroPeriodo({ de = null, ate = null, pela = "nota" } = {}) {
    const coluna = pela === "recebida" ? DATA_RECEBIDA_SQL : DATA_DA_NOTA_SQL;
    const partes = [];
    const parametros = [];
    if (DATA_ISO.test(String(de || ""))) { partes.push(`${coluna} >= ?`); parametros.push(String(de)); }
    if (DATA_ISO.test(String(ate || ""))) { partes.push(`${coluna} <= ?`); parametros.push(String(ate)); }
    return { sql: partes.map((p) => `AND ${p}`).join(" "), parametros, ativo: partes.length > 0 };
}

/**
 * Lista de uma aba, opcionalmente so de um operador e de um periodo.
 * `operadores` traz, para a aba atual, quantas notas cada operador tem
 * (operadores do cadastro aparecem mesmo com zero).
 */
const TIPO_SQL = "json_extract(d.campos, '$.tipo.valor')";

function listar(db, { aba = "revisar", limite = 300, operador = null, tipo = null, cad = null, de = null, ate = null, pela = "nota", empresaOficial = null } = {}) {
    if (!ABAS[aba]) aba = "revisar";
    const estados = ABAS[aba];
    // Etapas da esteira depois da aprovacao: mesmo estado, separadas pelo envio a conta oficial.
    const origem = `${filtroOrigem(aba)} ${ETAPAS_ENVIO.includes(aba) ? `AND ${etapaEnvioSql(empresaOficial)} = '${aba}'` : ""}`;
    // Enviadas: a enviada por ultimo primeiro.
    const ordemEnvio = aba === "enviadas"
        ? `(SELECT MAX(e.criado_em) FROM envios_conta_azul e WHERE e.despesa_id = d.id AND e.empresa_id = ${empresaSql(empresaOficial)}) DESC,` : "";
    const marcadores = estados.map(() => "?").join(",");
    const filtrarOperador = operador && operador !== "todos";
    const filtrarTipo = tipo && tipo !== "todos";
    const periodo = filtroPeriodo({ de, ate, pela });
    // Com periodo escolhido a pessoa quer ver tudo daquele intervalo.
    const teto = periodo.ativo ? 2000 : 1000;
    const filtrosExtra = `${filtrarOperador ? `AND ${OPERADOR_SQL} = ?` : ""} ${filtrarTipo ? `AND ${TIPO_SQL} = ?` : ""}`;
    const parametrosExtra = [...(filtrarOperador ? [String(operador)] : []), ...(filtrarTipo ? [String(tipo)] : [])];
    const linhas = db.prepare(`
        SELECT d.*, m.recebida_em, msg.remetente_nome, ${OPERADOR_SQL} AS operador,
            (SELECT COUNT(*) FROM correcoes c WHERE c.despesa_id = d.id) AS correcoes
        FROM despesas d LEFT JOIN midias m ON m.id = d.midia_id LEFT JOIN mensagens msg ON msg.id = d.mensagem_ref
        WHERE d.estado IN (${marcadores}) ${origem} ${periodo.sql} ${filtrosExtra}
        ORDER BY ${ordemEnvio} ${periodo.ativo && pela !== "recebida" ? `${DATA_DA_NOTA_SQL} DESC,` : ""} COALESCE(m.recebida_em, d.criado_em) DESC, d.id DESC LIMIT ?`)
        .all(...estados, ...periodo.parametros, ...parametrosExtra, periodo.ativo ? teto : Math.min(Number(limite) || 300, teto));
    const contagem = contarAbas(db, empresaOficial);

    const nomes = nomesDasPessoas(cad);
    const porOperador = new Map();
    for (const pessoa of cad?.pessoas || []) {
        // Operadores e quem tem pasta de notas no Drive (ex.: Rodrigo, gestor que tambem manda nota).
        if (pessoa.papel === "OPERADOR" || pessoa.pasta_drive) porOperador.set(pessoa.id, { id: pessoa.id, nome: pessoa.nome, total: 0 });
    }
    // Operadores e tipos: contados so com aba/periodo (sem o proprio filtro de operador/tipo),
    // para os chips/select mostrarem quanto tem de cada opcao mesmo com outro filtro ja escolhido.
    for (const linha of db.prepare(`
        SELECT ${OPERADOR_SQL} AS operador, MAX(msg.remetente_nome) AS remetente_nome, COUNT(*) AS total
        FROM despesas d LEFT JOIN midias m ON m.id = d.midia_id LEFT JOIN mensagens msg ON msg.id = d.mensagem_ref
        WHERE d.estado IN (${marcadores}) ${origem} ${periodo.sql} ${filtrarTipo ? `AND ${TIPO_SQL} = ?` : ""} GROUP BY operador`)
        .all(...estados, ...periodo.parametros, ...(filtrarTipo ? [String(tipo)] : []))) {
        porOperador.set(linha.operador, { id: linha.operador, nome: nomeDoOperador(linha.operador, nomes, linha.remetente_nome), total: linha.total });
    }
    const operadores = [...porOperador.values()]
        .sort((a, b) => (a.id === SEM_OPERADOR) - (b.id === SEM_OPERADOR) || b.total - a.total || a.nome.localeCompare(b.nome));
    const tipos = db.prepare(`
        SELECT ${TIPO_SQL} AS tipo, COUNT(*) AS total
        FROM despesas d LEFT JOIN midias m ON m.id = d.midia_id LEFT JOIN mensagens msg ON msg.id = d.mensagem_ref
        WHERE d.estado IN (${marcadores}) ${origem} ${periodo.sql} ${filtrarOperador ? `AND ${OPERADOR_SQL} = ?` : ""} GROUP BY tipo`)
        .all(...estados, ...periodo.parametros, ...(filtrarOperador ? [String(operador)] : []))
        .map((linha) => ({ codigo: linha.tipo || "SEM_TIPO", total: linha.total }))
        .sort((a, b) => b.total - a.total);
    const itens = linhas.map(resumo);
    const soma = itens.reduce((total, item) => total + (Number(item.valor) || 0), 0);
    return {
        itens, contagem, operadores, tipos, total_da_aba: operadores.reduce((total, item) => total + item.total, 0),
        periodo: periodo.ativo ? { de: de || null, ate: ate || null, pela: pela === "recebida" ? "recebida" : "nota", notas: itens.length, valor: Math.round(soma * 100) / 100 } : null,
    };
}

function detalhar(db, despesaId) {
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) return null;
    const midia = despesa.midia_id ? db.prepare("SELECT id, arquivo, recebida_em, legenda, grupo_id, remetente_id FROM midias WHERE id = ?").get(despesa.midia_id) : null;
    const mensagem = despesa.mensagem_ref ? db.prepare("SELECT texto, remetente_id, remetente_nome, pessoa_id, enviada_em FROM mensagens WHERE id = ?").get(despesa.mensagem_ref) : null;
    const documento = despesa.documento_id ? db.prepare("SELECT indice, papel, ocr FROM documentos WHERE id = ?").get(despesa.documento_id) : null;
    const ocr = documento ? lerJson(documento.ocr, {}) : null;
    const irmas = despesa.midia_id ? db.prepare("SELECT id, estado FROM despesas WHERE midia_id = ? AND id <> ?").all(despesa.midia_id, despesaId) : [];
    const lote = despesa.lote_id ? db.prepare("SELECT data_declarada, projeto_texto, cartao, quantidades, observacoes, criado_em FROM lotes WHERE id = ?").get(despesa.lote_id) : null;
    return {
        ...despesa,
        midia,
        mensagem: mensagem ? { ...mensagem, vinculada: Boolean(mensagem.pessoa_id) } : null,
        // De quem e a nota (mesma regra da lista/abas). null = "Nao identificado".
        operador: mensagem?.pessoa_id || despesa.campos?.remetente?.pessoa_id || null,
        numero_whatsapp: /@(s\.whatsapp\.net|lid)$/.test(String(mensagem?.remetente_id || "")),
        documento: documento ? {
            indice: documento.indice, papel: documento.papel,
            leitura: { fornecedor: ocr.fornecedor, cnpj: ocr.cnpj, data: ocr.data, hora: ocr.hora, valor: ocr.valor, confianca: ocr.confianca,
                placa: ocr.placa, litragem: ocr.litragem, odometro: ocr.odometro, forma_pagamento: ocr.forma_pagamento, produto_principal: ocr.produto_principal },
            texto: String(ocr.texto_bruto || "").slice(0, 6000),
        } : null,
        lote: lote ? { ...lote, quantidades: lerJson(lote.quantidades, null), observacoes: lerJson(lote.observacoes, null) } : null,
        outras_da_mesma_foto: irmas,
        historico: db.prepare("SELECT de, para, motivo, em FROM historico_estados WHERE despesa_id = ? ORDER BY id").all(despesaId),
        correcoes: db.prepare("SELECT campo, valor_anterior, valor_novo, tipo_erro, observacao, autor, em FROM correcoes WHERE despesa_id = ? ORDER BY id").all(despesaId)
            .map((linha) => ({ ...linha, valor_anterior: lerJson(linha.valor_anterior), valor_novo: lerJson(linha.valor_novo) })),
        editavel: EDITAVEIS.includes(despesa.estado),
        // Treino IA: mandada a mao (pode voltar) ou do historico importado (nao volta).
        treino_ia: Boolean(despesa.treino_ia_em) || String(mensagem?.remetente_id || "").startsWith("historico:"),
        do_historico: String(mensagem?.remetente_id || "").startsWith("historico:"),
        valores: Object.fromEntries(Object.keys(CAMPOS).map((chave) => [chave, valorDe(despesa.campos, chave)])),
    };
}

/**
 * Avalia campo a campo uma despesa APROVADA: a previa da IA bateu com o que a
 * pessoa aprovou? Se nao, qual foi o motivo da correcao.
 * @returns {Array<{chave:string, resultado:'ACERTO'|'LEITURA'|'CLASSIFICACAO'|'NAO_INFORMADO'|'OUTRO', iaVazia:boolean}>}
 */
function avaliarCampos(despesa, corrigidos) {
    const final = lerJson(despesa.campos, {});
    const original = lerJson(despesa.campos_originais, null) || final;
    const ignorados = new Set(lerJson(despesa.rotulos, {})?._nao_usar_no_treino || []);
    const resultado = [];
    for (const chave of Object.keys(CAMPOS)) {
        if (ignorados.has(chave)) continue;
        const valorFinal = valorDe(final, chave);
        const valorIa = valorDe(original, chave);
        if (valorFinal == null && valorIa == null) continue;
        // Descricao de template refeita so porque outro campo foi corrigido
        // e consequencia daquele erro, nao um erro proprio da descricao.
        if (chave === "descricao" && !corrigidos.has("descricao") && !iguais(valorIa, valorFinal)) continue;
        const motivo = iguais(valorIa, valorFinal) ? "ACERTO" : (corrigidos.get(chave) || CAMPOS[chave].erro);
        resultado.push({ chave, resultado: TIPOS_ERRO.includes(motivo) || motivo === "ACERTO" ? motivo : "CLASSIFICACAO", iaVazia: valorIa == null });
    }
    return resultado;
}

/** Correcoes (ultimo motivo por campo) das despesas aprovadas. */
function correcoesDasAprovadas(db) {
    const mapa = new Map();
    for (const linha of db.prepare(`SELECT c.despesa_id, c.campo, c.tipo_erro FROM correcoes c
        JOIN despesas d ON d.id = c.despesa_id WHERE d.estado = 'APROVADO' ORDER BY c.id`).all()) {
        if (!mapa.has(linha.despesa_id)) mapa.set(linha.despesa_id, new Map());
        mapa.get(linha.despesa_id).set(linha.campo, linha.tipo_erro);
    }
    return mapa;
}

// "Nao informado" nao e erro da IA (a informacao nao existia): fica fora da conta do acerto.
const acuraciaDe = (acertos, avaliados, naoInformado) => (avaliados - naoInformado > 0 ? acertos / (avaliados - naoInformado) : null);

/**
 * Metricas por campo sobre o que foi APROVADO: quanto da previa da IA a pessoa
 * aceitou sem mexer, separando os motivos das correcoes.
 */
function metricas(db, { nomes = new Map() } = {}) {
    const aprovadas = db.prepare(`SELECT d.id, d.campos, d.campos_originais, e.rotulos FROM despesas d
        LEFT JOIN exemplos_treino e ON e.despesa_id = d.id WHERE d.estado = 'APROVADO'`).all();
    const correcoes = correcoesDasAprovadas(db);
    const porCampo = {};
    let semCorrecao = 0;
    for (const despesa of aprovadas) {
        const corrigidos = correcoes.get(despesa.id) || new Map();
        if (!corrigidos.size) semCorrecao += 1;
        for (const { chave, resultado, iaVazia } of avaliarCampos(despesa, corrigidos)) {
            const item = porCampo[chave] ||= { rotulo: CAMPOS[chave].rotulo, avaliados: 0, acertos: 0, ia_vazia: 0,
                erros_leitura: 0, erros_classificacao: 0, nao_informado: 0, outros: 0 };
            item.avaliados += 1;
            if (iaVazia) item.ia_vazia += 1;
            if (resultado === "ACERTO") item.acertos += 1;
            else if (resultado === "LEITURA") item.erros_leitura += 1;
            else if (resultado === "NAO_INFORMADO") item.nao_informado += 1;
            else if (resultado === "OUTRO") item.outros += 1;
            else item.erros_classificacao += 1;
        }
    }
    for (const item of Object.values(porCampo)) item.acuracia = acuraciaDe(item.acertos, item.avaliados, item.nao_informado);
    const estados = Object.fromEntries(db.prepare("SELECT estado, COUNT(*) AS total FROM despesas GROUP BY estado").all().map((linha) => [linha.estado, linha.total]));
    const tiposErro = Object.fromEntries(db.prepare("SELECT tipo_erro, COUNT(*) AS total FROM correcoes GROUP BY tipo_erro").all().map((linha) => [linha.tipo_erro, linha.total]));
    return {
        aprovadas: aprovadas.length,
        aprovadas_sem_correcao: semCorrecao,
        exemplos_treino: db.prepare("SELECT COUNT(*) AS total FROM exemplos_treino").get().total,
        estados, correcoes_por_tipo: tiposErro, por_campo: porCampo,
        por_operador: metricasPorOperador(db, nomes, correcoes),
    };
}

/**
 * Por operador: quantas notas mandou, em que pe estao, o acerto da IA nas
 * aprovadas e o que mais FALTOU informar (cartao, projeto, pessoas) — mostra
 * quem precisa ser orientado sobre a mensagem padrao.
 */
function metricasPorOperador(db, nomes, correcoes) {
    const linhas = db.prepare(`
        SELECT d.id, d.estado, d.campos, d.campos_originais, e.rotulos, ${OPERADOR_SQL} AS operador, msg.remetente_nome
        FROM despesas d LEFT JOIN mensagens msg ON msg.id = d.mensagem_ref LEFT JOIN exemplos_treino e ON e.despesa_id = d.id`).all();
    const porOperador = new Map();
    for (const linha of linhas) {
        const item = porOperador.get(linha.operador) || {
            operador: linha.operador, nome: nomeDoOperador(linha.operador, nomes, linha.remetente_nome),
            notas: 0, para_revisar: 0, aprovadas: 0, descartadas: 0, avaliados: 0, acertos: 0, nao_informado: 0,
            faltou: { pagamento: 0, centro_custo: 0, pessoas: 0 },
        };
        porOperador.set(linha.operador, item);
        if (linha.estado === ESTADOS.DESCARTADO) { item.descartadas += 1; continue; }
        item.notas += 1;
        if (EDITAVEIS.includes(linha.estado)) item.para_revisar += 1;
        if (linha.estado !== ESTADOS.APROVADO) continue;
        item.aprovadas += 1;
        for (const { chave, resultado } of avaliarCampos(linha, correcoes.get(linha.id) || new Map())) {
            item.avaliados += 1;
            if (resultado === "ACERTO") item.acertos += 1;
            if (resultado === "NAO_INFORMADO") {
                item.nao_informado += 1;
                if (chave in item.faltou) item.faltou[chave] += 1;
            }
        }
    }
    return [...porOperador.values()].map(({ avaliados, acertos, nao_informado: naoInformado, ...item }) => ({
        ...item, nao_informado: naoInformado, acuracia: acuraciaDe(acertos, avaliados, naoInformado),
    })).sort((a, b) => (a.operador === SEM_OPERADOR) - (b.operador === SEM_OPERADOR) || b.notas - a.notas || a.nome.localeCompare(b.nome));
}

/** Pessoas ainda nao reconhecidas que mandaram despesas (para vincular na Central). */
function remetentesNaoVinculados(db) {
    return db.prepare(`
        SELECT m.remetente_id, MAX(m.remetente_nome) AS nome, COUNT(DISTINCT d.id) AS despesas
        FROM mensagens m JOIN despesas d ON d.mensagem_ref = m.id
        WHERE m.pessoa_id IS NULL AND m.remetente_id NOT IN (SELECT whatsapp_id FROM remetentes_vinculados)
          AND m.remetente_id NOT IN (SELECT whatsapp_id FROM remetentes_ignorados)
          AND d.estado <> 'DESCARTADO'
        GROUP BY m.remetente_id ORDER BY despesas DESC`).all();
}

/** Quem saiu da empresa: some do aviso de remetentes nao reconhecidos (as notas ficam). */
function ignorarRemetente(db, whatsappId, { nome = null, motivo = "não trabalha mais aqui", por = null } = {}) {
    if (!whatsappId) throw new Error("Remetente não informado.");
    db.prepare("INSERT OR REPLACE INTO remetentes_ignorados (whatsapp_id, nome, motivo, por, em) VALUES (?, ?, ?, ?, ?)")
        .run(whatsappId, nome, motivo, por, agora());
    return { whatsapp_id: whatsappId, ignorado: true };
}

/**
 * Comentario do revisor para a IA aprender. Vale em qualquer estado (inclusive
 * aprovada); se a nota ja e exemplo de treino, o exemplo e atualizado.
 * `anexos`: prints anexados ao comentario (ex.: print da conversa onde o
 * revisor explicou algo pro operador) — lista de {nome, classe, tamanho,
 * arquivo} ja salva em disco por assistente/anexos.js. null = nao mexe nos
 * anexos existentes; [] = remove todos.
 */
function comentarParaIa(db, despesaId, texto, autor, anexos = null) {
    const quem = String(autor || "").trim();
    if (!quem) throw new Error("Informe quem está comentando.");
    const comentario = String(texto || "").replace(/\s+\n/g, "\n").trim().slice(0, 2000) || null;
    const despesa = lerDespesa(db, despesaId);
    if (!despesa) throw new Error(`Despesa #${despesaId} não encontrada.`);
    const listaAnexos = anexos === null ? (despesa.comentario_ia_anexos || []) : anexos;
    const algo = Boolean(comentario) || listaAnexos.length > 0;
    transacao(db, () => {
        db.prepare("UPDATE despesas SET comentario_ia = ?, comentario_ia_por = ?, comentario_ia_em = ?, comentario_ia_anexos = ?, atualizado_em = ? WHERE id = ?")
            .run(comentario, algo ? quem : null, algo ? agora() : null, listaAnexos.length ? json(listaAnexos) : null, agora(), despesaId);
        registrarHistorico(db, despesaId, despesa.estado, despesa.estado, comentario ? `comentário para a IA (${quem})` : (listaAnexos.length ? `prints anexados ao comentário (${quem})` : `comentário para a IA removido (${quem})`));
        const exemplo = db.prepare("SELECT entrada FROM exemplos_treino WHERE despesa_id = ?").get(despesaId);
        if (exemplo) {
            const entrada = lerJson(exemplo.entrada, {});
            entrada.comentario_da_revisao = comentario;
            db.prepare("UPDATE exemplos_treino SET entrada = ? WHERE despesa_id = ?").run(json(entrada), despesaId);
        }
    });
    return lerDespesa(db, despesaId);
}

/** Comentarios para a IA mais recentes (aba Treino e assistente). */
function comentariosParaIa(db, limite = 50) {
    return db.prepare(`SELECT id, estado, comentario_ia AS comentario, comentario_ia_por AS por, comentario_ia_em AS em, comentario_ia_anexos,
            json_extract(campos, '$.tipo.valor') AS tipo, json_extract(campos, '$.valor.valor') AS valor
        FROM despesas WHERE comentario_ia IS NOT NULL ORDER BY comentario_ia_em DESC LIMIT ?`).all(Math.min(Number(limite) || 50, 200))
        .map((l) => ({ ...l, comentario_ia_anexos: lerJson(l.comentario_ia_anexos, []) }));
}

module.exports = {
    comentarParaIa, comentariosParaIa,
    CAMPOS, ESTADOS, ABAS, TIPOS_ERRO, SEM_OPERADOR, erroSugerido, nomesDasPessoas,
    opcoes, listar, buscar, contarAbas, detalhar, corrigir, corrigirAprovada, duplicar, atribuirNota, aprovar, aprovarVarias, descartar, reabrir, moverParaTreino, vincularRemetente, metricas, remetentesNaoVinculados, ignorarRemetente,
    regenerar: regenerarPrevia, regenerarPendentes, marcarNaoUsarNoTreino, CAMPOS_EXCLUIVEIS_DO_TREINO,
    valorDoCampo: valorDe,
};
