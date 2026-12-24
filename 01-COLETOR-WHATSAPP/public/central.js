"use strict";

// Central de revisao: escolhe uma despesa, confere com a foto, corrige e aprova.
// Toda correcao vai com o tipo de erro (LEITURA x CLASSIFICACAO) para o treino.

const $ = (seletor) => document.querySelector(seletor);
const estado = { aba: "revisar", selecionada: null, opcoes: null, detalhe: null, giro: 0, comentarioAnexos: [] };

const NOMES_ESTADO = {
    AGUARDANDO_REVISAO: ["Para revisar", "pend"], CLASSIFICADO: ["Classificada", "okk"], APROVADO: ["Aprovada", "okk"],
    BLOQUEADO_DUPLICADO: ["Duplicada", "mau"], DESCARTADO: ["Descartada", "mau"],
};
const ORIGENS = {
    nota: "lido na nota", mensagem_do_operador: "digitado pelo operador", mensagem_da_foto: "legenda da foto",
    cabecalho_do_lote: "cabeçalho do dia", mensagem_anterior_do_operador: "projeto informado antes", orientacao_da_gerencia: "orientação da gerência",
    placa_da_frota: "categoria da frota", regra_do_tipo: "regra do tipo", regra_especial: "regra especial", correcao_humana: "corrigido por pessoa",
    template_abastecimento: "modelo de abastecimento", template_refeicao: "modelo de refeição", template_simples: "modelo", nome_lido_na_nota: "lido na nota",
    fornecedor_recorrente: "fornecedor recorrente", mercado_nao_recorrente: "mercado genérico", mensagem: "mensagem",
    legenda_da_foto: "legenda da foto", lote_do_dia: "mensagem do dia", estabelecimento_da_nota: "tipo de estabelecimento na nota",
    itens_da_nota: "itens da nota", horario_da_nota_pista: "pelo horário da nota (só pista)", horario_da_nota_confirmado_pelo_lote: "horário confirmado pela mensagem do dia",
    quantidade_do_lote_semantica_indeterminada: "\"Qtd\" da mensagem do dia (não confirmado)", texto: "mensagem", regra_especial_sem_categoria: "regra especial (sem categoria)",
    escrito_na_nota: "escrito à mão na nota", mensagem_depois_da_foto: "mensagem depois da foto", mensagem_do_bloco: "mensagem do dia (depois das fotos)", nomes_na_legenda: "nomes na legenda", nota_com_ano_corrigido: "lido na nota (ano corrigido pela mensagem)",
};
Object.assign(ORIGENS, {
    fornecedor_generico_do_tipo: "fornecedor padrão do tipo", itens_da_nota: "estimado pelos itens da nota (confirme)",
    hospedes_na_nota: "hóspedes na nota (confirme)", habito_do_operador: "costume do operador (confirme)", valor_da_diaria: "estimado pelo valor da diária (confirme)", nota_confirmada_pela_mensagem: "nota (confere com a mensagem)", texto_da_nota: "texto da nota", frota_por_semelhanca: "parecida com a frota",
    material_de_campo: "material de campo (pelos itens/loja)", template_material: "modelo de material de campo",
    costume_cadastrado: "costume cadastrado (confirme)", despesa_administrativa: "regra de despesa administrativa",
    cartao_do_centro_de_custo: "cartão do centro de custo",
    pessoas_do_mesmo_dia: "como nas outras notas do dia", pratos_da_nota: "pratos contados na nota (confirme)", pessoas_de_dias_anteriores: "como em notas dos dias anteriores (confirme)",
});
const nomeOrigem = (codigo) => ORIGENS[codigo] || String(codigo).replaceAll("_", " ");
const MOTIVOS = { LEITURA: "leitura", CLASSIFICACAO: "classificação", NAO_INFORMADO: "não informado", OUTRO: "outro" };
const PAGAMENTOS_EXTRA = [["CARTAO_CREDITO", "Cartão de crédito (banco não informado)"], ["CARTAO_DEBITO", "Cartão de débito"], ["PIX", "PIX"], ["DINHEIRO", "Dinheiro"]];

// ---------------------------------------------------------------------------
// Utilitarios
// ---------------------------------------------------------------------------

/** replaceChildren do navegador escreve "null" para item vazio (bug "nullnullnullnull"): troca so pelos itens reais. */
function trocarFilhos(no, ...filhos) {
    no.replaceChildren(...filhos.flat().filter((filho) => filho !== null && filho !== undefined && filho !== false));
}

function el(tag, atributos = {}, ...filhos) {
    const no = document.createElement(tag);
    for (const [chave, valor] of Object.entries(atributos)) {
        if (valor === null || valor === undefined || valor === false) continue;
        if (chave === "class") no.className = valor;
        else if (chave.startsWith("on")) no.addEventListener(chave.slice(2), valor);
        else if (chave === "dataset") Object.assign(no.dataset, valor);
        else no.setAttribute(chave, valor === true ? "" : valor);
    }
    for (const filho of filhos.flat()) if (filho !== null && filho !== undefined && filho !== false) no.append(filho instanceof Node ? filho : String(filho));
    return no;
}

/**
 * Aviso no topo quando a coleta para (programa fora do ar) ou o WhatsApp cai.
 * Confere a cada 30 s; a bandeja do Windows religa o programa sozinha.
 */
// ---------------------------------------------------------------------------
// Avisos da gerencia: mensagem da Vanessa/Murillo que muda projeto ou cartao
// ---------------------------------------------------------------------------

const ROTULOS_REGRA = { centro: "centro", cartao: "cartão" };
const dataCurtaBr = (iso) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "");

async function carregarAvisosGerencia() {
    const caixa = $("#avisosGerencia");
    let avisos = [];
    try { avisos = await api("/avisos-gerencia"); } catch (_) { return; }
    caixa.classList.toggle("oculto", !avisos.length);
    caixa.replaceChildren(...avisos.map((a) => {
        const hora = new Date(a.em).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
        const validas = a.regras.filter((r) => !r.erro);
        const decidir = (aceito) => executar(async () => {
            const r = await api(`/avisos-gerencia/${a.id}`, { aceito, autor: revisor() });
            await carregarAvisosGerencia();
            if (aceito && r.resumo) {
                avisar(`Regra confirmada. ${r.resumo.reclassificadas} nota(s) em revisão refeitas: ${r.resumo.centros_preenchidos} centro(s) e ${r.resumo.cartoes_preenchidos} cartão(ões) preenchidos.`, "ok");
                await carregarLista();
            }
        });
        return el("div", { class: "aviso-gerencia" },
            el("div", {}, el("b", {}, `📣 ${a.quem}, ${hora}`), a.operadores_do_grupo.length ? ` (grupo de ${a.operadores_do_grupo.join(", ")})` : "", ": ",
                el("q", {}, a.texto.length > 220 ? `${a.texto.slice(0, 220)}…` : a.texto)),
            el("ul", {}, a.regras.map((r) => el("li", { class: r.erro ? "recusada" : "" },
                r.erro ? `Não reconhecido: ${r.pessoa_id} · ${ROTULOS_REGRA[r.campo] || r.campo} "${r.valor}" (${r.erro})`
                    : `→ ${r.operador}: ${ROTULOS_REGRA[r.campo]} ${r.nome || r.valor} desde ${dataCurtaBr(r.desde)}${r.ate ? ` até ${dataCurtaBr(r.ate)}` : ""}`))),
            el("div", { class: "acoes" },
                validas.length ? el("button", { type: "button", class: "primary", onclick: () => decidir(true) }, "Confirmar") : null,
                el("button", { type: "button", class: "ghost", onclick: () => decidir(false) }, "Ignorar")));
    }));
}

/** Faixa no topo quando a cota mensal do Azure acaba (confere a cada 2 min). */
async function carregarAvisoAzure() {
    const caixa = $("#avisoAzure");
    let c;
    try { c = await api("/cota-azure"); } catch (_) { return; }
    const [ano, mes] = String(c.mes || "").split("-").map(Number);
    const volta = ano ? `01/${String(mes === 12 ? 1 : mes + 1).padStart(2, "0")}/${mes === 12 ? ano + 1 : ano}` : "o próximo mês";
    if (c.disponivel) {
        const perto = c.limite && c.restantes <= 30;
        caixa.classList.toggle("oculto", !perto);
        caixa.classList.remove("esgotado");
        if (perto) caixa.replaceChildren(el("b", {}, `⚠️ Azure quase no limite: ${c.paginas} de ${c.limite} páginas neste mês (sobram ${c.restantes}).`),
            " Quando acabar, as fotos continuam virando nota, mas sem leitura automática.");
        return;
    }
    caixa.classList.remove("oculto");
    caixa.classList.add("esgotado");
    const verNotas = el("button", { type: "button", class: "primary", onclick: () => {
        const campo = $("#buscaNotas"); campo.value = "sem leitura"; campo.dispatchEvent(new Event("input", { bubbles: true }));
    } }, "Ver notas sem leitura");
    caixa.replaceChildren(
        el("div", {}, el("b", {}, `🚫 Limite do Azure acabou: ${c.paginas} de ${c.limite} páginas lidas neste mês. Volta a ler sozinho em ${volta}.`)),
        c.modo === "manual"
            ? el("div", {}, "As fotos do WhatsApp e do envio manual continuam virando nota, ", el("b", {}, "com a foto anexada, mas sem leitura"),
                ": abra a nota em “Para revisar”, preencha valor, data, fornecedor e tipo olhando a imagem, aprove e envie ao Conta Azul como sempre.")
            : el("div", {}, `As fotos ficam esperando na fila até a leitura voltar (${c.fila} na fila).`),
        c.sem_leitura_abertas || c.fila ? el("div", { class: "acoes" },
            el("span", {}, [c.sem_leitura_abertas ? `${c.sem_leitura_abertas} nota(s) sem leitura esperando preenchimento` : "", c.fila ? `${c.fila} foto(s) na fila` : ""].filter(Boolean).join(" · ") + "."),
            c.sem_leitura_abertas ? verNotas : null) : null);
}

function vigiarColeta() {
    const faixa = document.getElementById("statusColeta");
    const mostrar = (texto, parada) => {
        faixa.textContent = texto;
        faixa.classList.toggle("parada", Boolean(parada));
        faixa.classList.toggle("oculto", !texto);
    };
    // O WhatsApp derruba a conexao de vez em quando e o programa religa sozinho
    // em segundos (e as mensagens desse intervalo chegam assim que volta). Antes,
    // pegar um desses segundos ja acendia o alarme — parecia que tinha caido.
    // Agora: so avisa na hora quando precisa de alguem (QR Code / desconectado);
    // reconexao automatica so vira aviso se passar de 1 minuto.
    let foraDesde = null;
    const conferir = async () => {
        try {
            const resposta = await fetch("/api/status", { cache: "no-store" });
            const status = await resposta.json();
            const whats = status?.whatsapp?.status;
            if (whats === "conectado") { foraDesde = null; mostrar(""); return; }
            foraDesde ??= Date.now();
            if (["aguardando_qr", "aguardando_codigo", "desconectado"].includes(whats) || !whats) {
                mostrar("WhatsApp pede QR Code: notas novas NÃO estão chegando. Abra o Painel principal e leia o QR com o celular.", true);
            } else if (whats === "erro") {
                mostrar("WhatsApp parado por erro: notas novas NÃO estão chegando. Abra o Painel principal para ver o motivo.", true);
            } else if (Date.now() - foraDesde >= 60000) {
                const minutos = Math.max(1, Math.round((Date.now() - foraDesde) / 60000));
                mostrar(`WhatsApp tentando reconectar há ${minutos} min (internet do computador?). As mensagens desse período chegam quando voltar.`);
            } else mostrar("");
        } catch (_) {
            mostrar("A coleta do WhatsApp está PARADA. Ela religa sozinha em até 1 minuto; se não voltar, use 'Reiniciar coleta' no ícone perto do relógio.", true);
        }
    };
    conferir();
    setInterval(conferir, 20000);
}

const moeda = (valor) => (valor == null ? "—" : Number(valor).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
const dataBr = (iso) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10).split("-").reverse().join("/") : "—");
const dataHora = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }); };
const numeroBr = (valor) => (valor == null || valor === "" ? "" : String(valor).replace(".", ","));

async function api(caminho, corpo) {
    const resposta = await fetch(`/api/central${caminho}`, corpo === undefined ? {} : {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo),
    });
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok) throw new Error(dados.erro || `Erro ${resposta.status}`);
    return dados;
}

/** Arquivo (File) -> base64 puro, sem o prefixo "data:...;base64,". */
function arquivoParaBase64(file) {
    return new Promise((resolve, reject) => {
        const leitor = new FileReader();
        leitor.onload = () => resolve(String(leitor.result || "").replace(/^data:[^,]*,/, ""));
        leitor.onerror = () => reject(new Error(`Não consegui ler "${file.name}".`));
        leitor.readAsDataURL(file);
    });
}

let avisoTimer = null;
function avisar(texto, tipo = "erro") {
    const caixa = $("#aviso");
    caixa.textContent = texto;
    caixa.className = `aviso ${tipo === "ok" ? "ok-msg" : ""}`;
    clearTimeout(avisoTimer);
    avisoTimer = setTimeout(() => caixa.classList.add("oculto"), tipo === "ok" ? 3500 : 9000);
}

function revisor() {
    const campo = $("#revisor");
    const nome = campo.value.trim();
    campo.classList.toggle("faltando", !nome);
    if (!nome) { campo.focus(); throw new Error("Informe seu nome no campo Revisor (topo da página)."); }
    try { localStorage.setItem("vmac-revisor", nome); } catch (_) { /* sem armazenamento */ }
    return nome;
}

async function executar(acao, mensagemOk) {
    try {
        await acao();
        if (mensagemOk) avisar(mensagemOk, "ok");
    } catch (erro) { avisar(erro.message); }
}

// ---------------------------------------------------------------------------
// Lista
// ---------------------------------------------------------------------------

// Operador escolhido no filtro (lembrado no navegador). "todos" = sem filtro.
estado.operador = (() => { try { return localStorage.getItem("vmac-operador") || "todos"; } catch (_) { return "todos"; } })();
// Tipo de nota escolhido no filtro (lembrado no navegador). "todos" = sem filtro.
estado.tipo = (() => { try { return localStorage.getItem("vmac-tipo") || "todos"; } catch (_) { return "todos"; } })();

function desenharFiltroOperador(operadores, totalDaAba) {
    const barra = $("#filtroOperador");
    // Operador lembrado que sumiu do cadastro: volta para "todos".
    if (estado.operador !== "todos" && !operadores.some((item) => item.id === estado.operador)) estado.operador = "todos";
    const botao = (id, rotulo, total) => el("button", {
        type: "button", class: `chip-operador${id === "nao_identificado" ? " sem-operador" : ""}${total === 0 ? " zerado" : ""}`,
        "aria-pressed": String(estado.operador === id), title: id === "todos" ? "Todas as notas desta aba" : `Só as notas de ${rotulo}`,
        onclick: () => {
            estado.operador = id;
            estado.selecionada = null;
            try { localStorage.setItem("vmac-operador", id); } catch (_) { /* sem armazenamento */ }
            executar(carregarLista);
        },
    }, rotulo, " ", el("span", { class: "n" }, total));
    barra.replaceChildren(el("span", { class: "rotulo-operadores" }, "Operador:"), botao("todos", "Todos", totalDaAba),
        ...operadores.map((item) => botao(item.id, item.nome, item.total)));
}

// Periodo escolhido (lembrado no navegador): todas | dia | mes | ano | intervalo.
estado.periodo = (() => {
    const padrao = { modo: "todas", dia: "", mes: "", ano: "", de: "", ate: "", pela: "nota" };
    try { return { ...padrao, ...JSON.parse(localStorage.getItem("vmac-periodo") || "{}") }; } catch (_) { return padrao; }
})();

const doisDigitos = (n) => String(n).padStart(2, "0");

/** Converte o modo escolhido em datas de/ate (AAAA-MM-DD, inclusivas). */
function intervaloDoPeriodo(p) {
    if (p.modo === "dia" && p.dia) return { de: p.dia, ate: p.dia };
    if (p.modo === "mes" && /^\d{4}-\d{2}$/.test(p.mes)) {
        const [a, m] = p.mes.split("-").map(Number);
        return { de: `${p.mes}-01`, ate: `${p.mes}-${doisDigitos(new Date(a, m, 0).getDate())}` };
    }
    if (p.modo === "ano" && /^\d{4}$/.test(p.ano)) return { de: `${p.ano}-01-01`, ate: `${p.ano}-12-31` };
    if (p.modo === "intervalo" && (p.de || p.ate)) return { de: p.de || null, ate: p.ate || null };
    return null;
}

function mudarPeriodo(alteracao) {
    Object.assign(estado.periodo, alteracao);
    estado.selecionada = null;
    try { localStorage.setItem("vmac-periodo", JSON.stringify(estado.periodo)); } catch (_) { /* sem armazenamento */ }
    executar(carregarLista);
}

const ROTULO_TIPO_FILTRO = { SEM_TIPO: "Sem tipo" };

function mudarTipo(valor) {
    estado.tipo = valor;
    estado.selecionada = null;
    try { localStorage.setItem("vmac-tipo", valor); } catch (_) { /* sem armazenamento */ }
    executar(carregarLista);
}

/** Texto do filtro ativo ("de 12/11/2026 · de Almir"), ou null sem filtro nenhum. */
function descricaoDoFiltro() {
    const partes = [];
    const intervalo = intervaloDoPeriodo(estado.periodo);
    if (intervalo) {
        const quando = intervalo.de && intervalo.de === intervalo.ate ? `de ${dataBr(intervalo.de)}`
            : `de ${intervalo.de ? dataBr(intervalo.de) : "…"} até ${intervalo.ate ? dataBr(intervalo.ate) : "…"}`;
        partes.push(estado.periodo.pela === "recebida" ? `que chegaram ${quando}` : quando);
    }
    if (estado.operador && estado.operador !== "todos") {
        partes.push(`de ${(estado.operadoresDaAba || []).find((o) => o.id === estado.operador)?.nome || estado.operador}`);
    }
    if (estado.tipo && estado.tipo !== "todos") {
        partes.push(`tipo ${ROTULO_TIPO_FILTRO[estado.tipo] || estado.opcoes?.tipos?.find((t) => t.codigo === estado.tipo)?.rotulo || estado.tipo}`);
    }
    return partes.length ? partes.join(" · ") : null;
}

function desenharFiltroPeriodo(resumo, tipos = []) {
    const p = estado.periodo;
    const hoje = new Date();
    if (!p.dia) p.dia = `${hoje.getFullYear()}-${doisDigitos(hoje.getMonth() + 1)}-${doisDigitos(hoje.getDate())}`;
    if (!p.mes) p.mes = p.dia.slice(0, 7);
    if (!p.ano) p.ano = p.dia.slice(0, 4);
    const modos = [["todas", "Todas"], ["dia", "Dia"], ["mes", "Mês"], ["ano", "Ano"], ["intervalo", "De… até…"]];
    const chips = modos.map(([id, rotulo]) => el("button", {
        type: "button", class: "chip-operador", "aria-pressed": String(p.modo === id), onclick: () => mudarPeriodo({ modo: id }),
    }, rotulo));
    const entrada = (tipo, chave, extra = {}) => el("input", {
        type: tipo, value: p[chave] || "", class: "entrada-periodo", ...extra,
        onchange: (evento) => mudarPeriodo({ [chave]: evento.target.value }),
    });
    const anos = [];
    for (let a = hoje.getFullYear() + 1; a >= 2024; a -= 1) anos.push(String(a));
    const controle = {
        dia: () => entrada("date", "dia", { "aria-label": "Dia" }),
        mes: () => entrada("month", "mes", { "aria-label": "Mês" }),
        ano: () => el("select", { class: "entrada-periodo", "aria-label": "Ano", onchange: (evento) => mudarPeriodo({ ano: evento.target.value }) },
            ...anos.map((a) => el("option", { value: a, selected: a === p.ano }, a))),
        intervalo: () => el("span", { class: "intervalo" }, entrada("date", "de", { "aria-label": "De" }), " até ", entrada("date", "ate", { "aria-label": "Até" })),
    }[p.modo];
    const pela = el("select", { class: "entrada-periodo", title: "Qual data usar no filtro", "aria-label": "Filtrar pela data",
        onchange: (evento) => mudarPeriodo({ pela: evento.target.value }) },
    el("option", { value: "nota", selected: p.pela !== "recebida" }, "pela data da nota"),
    el("option", { value: "recebida", selected: p.pela === "recebida" }, "pela data em que chegou"));
    // Tipo da nota (abastecimento, almoço, manutenção...): so mostra os tipos que existem
    // nesta aba/período, com quantas notas tem de cada.
    const rotuloTipo = (codigo) => ROTULO_TIPO_FILTRO[codigo] || estado.opcoes?.tipos?.find((t) => t.codigo === codigo)?.rotulo || codigo.replaceAll("_", " ");
    if (estado.tipo !== "todos" && !tipos.some((t) => t.codigo === estado.tipo)) estado.tipo = "todos";
    const totalTipos = tipos.reduce((soma, t) => soma + t.total, 0);
    const filtroTipo = tipos.length ? el("select", { class: "entrada-periodo", title: "Filtrar por tipo de nota", "aria-label": "Filtrar por tipo de nota",
        onchange: (evento) => mudarTipo(evento.target.value) },
    el("option", { value: "todos", selected: estado.tipo === "todos" }, `Todos os tipos (${totalTipos})`),
    ...tipos.map((t) => el("option", { value: t.codigo, selected: t.codigo === estado.tipo }, `${rotuloTipo(t.codigo)} (${t.total})`))) : null;
    // Na aba Aprovadas: copia agora as fotos para o Drive (o programa tambem faz sozinho a cada 10 min).
    const botaoDrive = estado.aba === "aprovadas" ? el("button", {
        type: "button", class: "chip-operador", title: "Copia as fotos das notas aprovadas para a pasta do operador, no mês e dia da nota",
        onclick: (evento) => executar(async () => {
            evento.target.disabled = true;
            try {
                const r = await api("/arquivo-drive/executar", {});
                if (r.desligado) throw new Error("Arquivo no Drive desligado (config: central.arquivo_drive.habilitado).");
                if (r.erro) throw new Error(r.erro);
                const partes = [`${r.copiadas.length} foto(s) copiada(s)`, r.movidas.length ? `${r.movidas.length} movida(s)` : null,
                    `${r.ja_estavam} já estavam lá`, r.pastas_novas.length ? `pasta(s) nova(s): ${r.pastas_novas.join(", ")}` : null,
                    r.erros.length ? `${r.erros.length} com erro: ${r.erros.slice(0, 3).map((e) => `#${e.despesas.join("-")} ${e.erro}`).join("; ")}` : null].filter(Boolean);
                avisar(`Drive: ${partes.join(" · ")}`, r.erros.length ? "erro" : "ok");
            } finally { evento.target.disabled = false; }
        }),
    }, "📁 Enviar fotos ao Drive") : null;
    // Em Prontas para enviar: com filtro (data/operador/tipo) envia SO as notas da lista
    // na tela; sem filtro, todas as prontas. Antes o botao ignorava o filtro e mandava
    // todas, mesmo com a lista mostrando so as de um dia.
    const filtroAtivo = descricaoDoFiltro();
    const visiveis = (estado.itensVisiveis || []).map((item) => item.id);
    const botaoEnviarTodas = estado.aba === "aprovadas" ? el("button", {
        type: "button", class: "chip-operador", disabled: Boolean(filtroAtivo && !visiveis.length),
        title: filtroAtivo
            ? `Envia ao Conta Azul SÓ as ${visiveis.length} nota(s) desta lista (${filtroAtivo}), com a foto anexada. Você escolhe a conta e confere os números antes de confirmar.`
            : "Envia ao Conta Azul todas as notas prontas que ainda não subiram, com a foto anexada (as do histórico antigo nunca vão). Você escolhe a conta (teste ou oficial) antes de confirmar. As enviadas para a oficial passam para \"Enviadas\".",
        onclick: () => executar(() => (filtroAtivo ? abrirEnvio({ ids: visiveis, filtro: filtroAtivo }) : abrirEnvio({ todas: true }))),
    }, filtroAtivo ? `📤 Enviar as ${visiveis.length} desta lista ao Conta Azul` : "📤 Enviar todas ao Conta Azul") : null;
    // So o filtro em si (período + tipo): as acoes da aba (Drive, enviar,
    // reclassificar...) vao numa barra separada (#acoesAba), para nao virar
    // uma fileira so de botoes e chips misturados.
    trocarFilhos($("#filtroPeriodo"),
        el("span", { class: "rotulo-operadores" }, "Período:"), ...chips,
        controle ? controle() : null, p.modo !== "todas" ? pela : null,
        filtroTipo,
        resumo ? el("span", { class: "resumo-periodo" }, `${resumo.notas} nota(s) · ${moeda(resumo.valor)}`) : null);
    const barraAcoes = $("#acoesAba");
    const botaoUploadManual = el("button", { type: "button", class: "chip-operador",
        title: "Para uma nota que não chegou pelo WhatsApp (ex.: caiu a conexão, foto só salva no celular): manda a foto aqui, escolhendo de quem é, e ela entra no mesmo fluxo (leitura, revisão, aprovação).",
        onclick: () => executar(abrirUploadManual) }, "📎 Enviar nota que não chegou");
    // Em Para revisar, com filtro (ex.: um dia): aprova de uma vez SO as notas da lista
    // na tela. Sem filtro nao aparece, para nunca aprovar a fila inteira sem querer.
    const botaoAprovarTodas = estado.aba === "revisar" && filtroAtivo && visiveis.length ? el("button", {
        type: "button", class: "chip-operador aprovar-lista",
        title: `Aprova de uma vez as ${visiveis.length} nota(s) desta lista (${filtroAtivo}). A nota aberta é salva antes. As que estiverem faltando campo obrigatório não são aprovadas e ficam na lista.`,
        onclick: (evento) => executar(() => aprovarDaLista(visiveis, filtroAtivo, evento.target)),
    }, `✅ Aprovar as ${visiveis.length} desta lista`) : null;
    trocarFilhos(barraAcoes, botaoUploadManual, botaoDrive, botaoEnviarTodas, botaoAprovarTodas,
        estado.aba === "revisar" ? el("button", { type: "button", class: "chip-operador", title: "A IA lê suas observações e as mensagens da gerência, propõe regras (centro e cartão de cada operador) e reclassifica as notas em revisão. Não lê as fotos de novo.",
            onclick: () => executar(abrirReclassificacao) }, "🔁 Reclassificar com minhas observações") : null,
        estado.aba === "revisar" ? el("button", { type: "button", class: "chip-operador", title: "A IA lê agora as mensagens novas da Vanessa e do Murillo (sozinha ela lê uma vez por dia, às 18:30). Mudança de projeto ou cartão aparece no topo para Confirmar.",
            onclick: (evento) => executar(async () => {
                evento.target.disabled = true;
                avisar("Lendo as mensagens da gerência…", "ok");
                try {
                    const r = await api("/avisos-gerencia/ler-agora", {});
                    await carregarAvisosGerencia();
                    avisar(r.adiadas ? "A assinatura do Claude não respondeu agora; tente mais tarde." : `Gerência: ${r.analisadas} mensagem(ns) nova(s) lida(s), ${r.avisos} com mudança de projeto/cartão.`, r.adiadas ? "erro" : "ok");
                } finally { evento.target.disabled = false; }
            }) }, "📣 Ler mensagens da gerência") : null);
    barraAcoes.classList.toggle("vazia", !barraAcoes.children.length);
}

// ---------------------------------------------------------------------------
// Reclassificar com as observacoes (regras do operador aprendidas)
// ---------------------------------------------------------------------------

const dataBrCurta = (iso) => (iso ? iso.split("-").reverse().join("/") : "");
const ROTULO_CAMPO = { centro: "Centro de custo", cartao: "Cartão" };

function fecharJanela() { $("#janelaRegras")?.remove(); }

// ---------------------------------------------------------------------------
// Nota que nao chegou pelo WhatsApp (upload manual da foto)
// ---------------------------------------------------------------------------

async function abrirUploadManual() {
    fecharJanela();
    // Arquivo: clicar para escolher, arrastar para a caixa ou colar (Ctrl+V) com a janela aberta.
    const TIPOS_ACEITOS = { "image/jpeg": ".jpg", "image/png": ".png", "image/bmp": ".bmp", "application/pdf": ".pdf" };
    const arquivo = el("input", { type: "file", accept: Object.keys(TIPOS_ACEITOS).join(","), class: "oculto" });
    let arquivoEscolhido = null;
    let urlPrevia = null;
    const previa = el("div", { class: "zona-arquivo-previa" });
    const zona = el("div", { class: "zona-arquivo", tabindex: "0", role: "button", "aria-label": "Escolher, arrastar ou colar a foto ou PDF da nota" },
        el("div", { class: "zona-arquivo-texto" },
            el("b", {}, "Clique para escolher, arraste o arquivo aqui ou cole (Ctrl+V)"),
            el("span", {}, "Foto (JPG, PNG, BMP) ou PDF da nota")),
        previa);
    const definirArquivo = (f) => {
        if (!f) return;
        const tipo = f.type || "";
        const ext = (f.name?.match(/\.[a-z0-9]+$/i)?.[0] || "").toLowerCase();
        const valido = TIPOS_ACEITOS[tipo] || [".jpg", ".jpeg", ".png", ".bmp", ".pdf"].includes(ext);
        if (!valido) { erro.textContent = `"${f.name || "arquivo"}" não é foto (JPG/PNG/BMP) nem PDF.`; erro.classList.remove("oculto"); return; }
        // Imagem colada costuma vir sem nome (ou "image.png"): da um nome com a extensao certa.
        if (!ext && TIPOS_ACEITOS[tipo]) f = new File([f], `colada_${Date.now()}${TIPOS_ACEITOS[tipo]}`, { type: tipo });
        arquivoEscolhido = f;
        erro.classList.add("oculto");
        if (urlPrevia) URL.revokeObjectURL(urlPrevia);
        urlPrevia = URL.createObjectURL(f);
        const ehPdf = tipo === "application/pdf" || /\.pdf$/i.test(f.name);
        trocarFilhos(previa,
            ehPdf ? el("span", { class: "zona-arquivo-icone" }, "📄") : el("img", { src: urlPrevia, alt: "Prévia da nota" }),
            el("span", { class: "zona-arquivo-nome" }, `${f.name} · ${(f.size / 1024).toFixed(0)} KB`),
            el("button", { type: "button", class: "ghost", onclick: (e) => { e.stopPropagation(); arquivoEscolhido = null; arquivo.value = ""; trocarFilhos(previa); zona.classList.remove("com-arquivo"); } }, "Trocar"));
        zona.classList.add("com-arquivo");
    };
    arquivo.addEventListener("change", () => definirArquivo(arquivo.files?.[0]));
    zona.addEventListener("click", () => arquivo.click());
    zona.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); arquivo.click(); } });
    zona.addEventListener("dragover", (e) => { e.preventDefault(); zona.classList.add("arrastando"); });
    zona.addEventListener("dragleave", () => zona.classList.remove("arrastando"));
    const aoColar = (e) => {
        if (!document.body.contains(zona)) { document.removeEventListener("paste", aoColar); return; }
        const item = [...(e.clipboardData?.items || [])].find((i) => i.kind === "file");
        if (!item) return; // texto colado na legenda segue normal
        e.preventDefault();
        definirArquivo(item.getAsFile());
    };
    document.addEventListener("paste", aoColar);
    const pessoas = estado.opcoes?.pessoas || [];
    const quem = el("select", { "aria-label": "De quem é a nota" },
        el("option", { value: "" }, "Não sei / outro"),
        ...pessoas.map((p) => el("option", { value: p.id }, p.nome)));
    const legenda = el("textarea", { rows: 3, placeholder: "Legenda/comentário que viria junto da foto no WhatsApp (opcional): centro de custo, forma de pagamento, quem participou…" });
    const erro = el("p", { class: "aviso-ia oculto" });
    const botaoEnviar = el("button", { type: "button", class: "primary" }, "Enviar para processar");
    botaoEnviar.addEventListener("click", () => executar(async () => {
        if (!arquivoEscolhido) { erro.textContent = "Escolha a foto (ou PDF) da nota."; erro.classList.remove("oculto"); return; }
        erro.classList.add("oculto");
        botaoEnviar.disabled = true;
        try {
            const arquivo_base64 = await arquivoParaBase64(arquivoEscolhido);
            const resposta = await fetch("/api/documentos/upload", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ arquivo_base64, nome_arquivo: arquivoEscolhido.name, legenda: legenda.value.trim() || null, pessoa_id: quem.value || null }),
            });
            const dados = await resposta.json().catch(() => ({}));
            if (!resposta.ok) throw new Error(dados.erro || `Erro ${resposta.status}`);
            fecharJanela();
            avisar(`Nota enviada: vai passar pela leitura (Azure) e aparecer em "Para revisar" em instantes${quem.value ? "" : " — como não foi dito de quem é, vai como remetente não identificado"}.`, "ok");
        } finally { botaoEnviar.disabled = false; }
    }));
    const janela = el("div", { class: "janela-fundo", id: "janelaRegras", onclick: (e) => { if (e.target.id === "janelaRegras") fecharJanela(); } },
        el("div", { class: "janela", role: "dialog", "aria-label": "Enviar nota que não chegou" },
            el("div", { class: "janela-topo" }, el("b", {}, "📎 Enviar nota que não chegou pelo WhatsApp"), el("button", { type: "button", class: "ghost", onclick: fecharJanela }, "✕")),
            el("div", { class: "janela-corpo" },
                el("p", { class: "origem" }, "Use só quando a foto não chegou pelo WhatsApp de jeito nenhum (ex.: a conexão caiu, ou o operador só tem a foto salva). Ela entra no mesmo fluxo de sempre: leitura do Azure, revisão e aprovação. Se o limite do Azure do mês tiver acabado, a nota aparece em “Para revisar” com a foto, mas sem leitura: preencha os campos à mão."),
                el("div", { class: "campo-arquivo" }, el("span", {}, "Foto ou PDF da nota"), zona, arquivo),
                el("label", {}, el("span", {}, "De quem é"), quem),
                el("label", {}, el("span", {}, "Legenda / comentário (opcional)"), legenda),
                erro,
                el("div", { class: "janela-acoes" }, botaoEnviar))));
    // Soltar o arquivo em qualquer ponto da janela tambem vale (e o navegador nao abre o arquivo no lugar da Central).
    janela.addEventListener("dragover", (e) => e.preventDefault());
    janela.addEventListener("drop", (e) => { e.preventDefault(); zona.classList.remove("arrastando"); definirArquivo(e.dataTransfer?.files?.[0]); });
    document.body.append(janela);
}

async function abrirReclassificacao() {
    fecharJanela();
    const corpo = el("div", { class: "janela-corpo" }, el("p", { class: "origem" }, "Lendo suas observações e as mensagens da gerência… (pode levar até 1 minuto; nenhuma foto é lida de novo)"));
    const janela = el("div", { class: "janela-fundo", id: "janelaRegras", onclick: (e) => { if (e.target.id === "janelaRegras") fecharJanela(); } },
        el("div", { class: "janela", role: "dialog", "aria-label": "Reclassificar com minhas observações" },
            el("div", { class: "janela-topo" }, el("b", {}, "🔁 Reclassificar com minhas observações"), el("button", { type: "button", class: "ghost", onclick: fecharJanela }, "✕")),
            corpo));
    document.body.append(janela);
    const [r, vigentes] = await Promise.all([api("/regras-operador/propor", {}), api("/regras-operador")]);
    const marcadas = new Set(r.propostas.map((_, i) => i));
    const linhaProposta = (p, i) => el("label", { class: "regra" },
        el("input", { type: "checkbox", checked: true, onchange: (e) => (e.target.checked ? marcadas.add(i) : marcadas.delete(i)) }),
        el("span", {}, el("b", {}, `${p.operador} · ${ROTULO_CAMPO[p.campo]}: ${p.nome || p.valor}`), ` · desde ${dataBrCurta(p.desde)}${p.ate ? ` até ${dataBrCurta(p.ate)}` : ""}`,
            el("small", {}, `${p.motivo || ""}${p.correcoes ? ` · ${p.correcoes} correção(ões) suas` : ""}${p.fonte ? ` · "${String(p.fonte).slice(0, 140)}"` : ""}`)));
    const ativas = vigentes.filter((v) => v.ativa);
    const reclassificar = async (comRegras) => {
        const regras = comRegras ? r.propostas.filter((_, i) => marcadas.has(i)) : [];
        corpo.replaceChildren(el("p", { class: "origem" }, "Reclassificando as notas em revisão…"));
        const resumo = comRegras && regras.length
            ? await api("/regras-operador/confirmar", { regras, autor: revisor() })
            : await api("/regras-operador/reclassificar", {});
        fecharJanela();
        avisar(`${regras.length ? `${regras.length} regra(s) confirmada(s). ` : ""}${resumo.reclassificadas} nota(s) reclassificada(s): ${resumo.centros_preenchidos} centro(s) e ${resumo.cartoes_preenchidos} cartão(ões) preenchidos, ${resumo.placas_deduzidas} placa(s) pelo km, ${resumo.sem_pendencia} ficaram sem pendência.`, "ok");
        await carregarLista();
    };
    trocarFilhos(corpo,
        el("p", { class: "origem" }, `Lido: ${r.fontes.correcoes} correção(ões) de centro/cartão, ${r.fontes.comentarios} comentário(s) para a IA e ${r.fontes.mensagens_gerencia} mensagem(ns) da gerência (últimos 45 dias).`),
        r.aviso_ia ? el("p", { class: "aviso-ia" }, `A IA não respondeu (${r.aviso_ia}); abaixo só as regras tiradas das suas correções repetidas.`) : null,
        el("h4", {}, r.propostas.length ? "Regras novas para confirmar" : "Nenhuma regra nova encontrada"),
        ...r.propostas.map(linhaProposta),
        r.descartadas.length ? el("details", {}, el("summary", {}, `${r.descartadas.length} sugestão(ões) recusada(s) pelo cadastro`),
            ...r.descartadas.map((d) => el("div", { class: "regra recusada" }, `${d.pessoa_id} · ${ROTULO_CAMPO[d.campo] || d.campo}: ${d.valor} — ${d.erro}`))) : null,
        ativas.length ? el("details", {}, el("summary", {}, `Regras em vigor (${ativas.length})`),
            ...ativas.map((v) => el("div", { class: "regra" }, el("span", {}, `${v.pessoa_id} · ${ROTULO_CAMPO[v.campo]}: ${v.valor} · desde ${dataBrCurta(v.desde)}${v.ate ? ` até ${dataBrCurta(v.ate)}` : ""}`),
                el("button", { type: "button", class: "ghost", onclick: async (e) => { await api(`/regras-operador/${v.id}/desativar`, {}); e.target.closest(".regra").remove(); } }, "desativar")))) : null,
        el("p", { class: "origem" }, "Só as notas em revisão sem correção sua são refeitas. Aprovadas e simuladas não mudam."),
        el("div", { class: "janela-acoes" },
            r.propostas.length ? el("button", { type: "button", class: "primary", onclick: () => executar(() => reclassificar(true)) }, "Confirmar regras e reclassificar") : null,
            el("button", { type: "button", class: "secondary", onclick: () => executar(() => reclassificar(false)) }, r.propostas.length ? "Só reclassificar (sem regras novas)" : "Reclassificar com as regras em vigor"),
            el("button", { type: "button", class: "ghost", onclick: fecharJanela }, "Cancelar")));
}

// ---------------------------------------------------------------------------
// Envio ao Conta Azul (uma nota, ou todas as aprovadas que faltam)
// ---------------------------------------------------------------------------

const NOME_CONTA = { teste: "conta de teste", oficial: "conta OFICIAL", outra: "outra empresa" };
const NOME_STATUS_ENVIO = {
    ENVIADO: "enviada", ENVIADO_INCOMPLETO: "enviada com pendência", INCERTO: "incerta — confira no Conta Azul",
    FALHOU: "não enviada", NAO_ENVIADO: "não enviada", EM_ANDAMENTO: "em andamento", SUBSTITUIDO: "substituída por um reenvio",
};
let envioTimer = null;

function fecharEnvio() { clearInterval(envioTimer); envioTimer = null; fecharJanela(); }

/** Na nota aprovada: para onde ja foi enviada e o botao de enviar. */
function blocoEnvioContaAzul(detalhe) {
    if (detalhe.estado !== "APROVADO") return null;
    const envios = detalhe.envios || [];
    const linha = (e) => el("li", {}, [
        dataHora(e.em), NOME_CONTA[e.conta] || `empresa ${e.empresa_id}`, NOME_STATUS_ENVIO[e.status] || e.status,
        e.anexo ? (e.anexo.ok ? "foto anexada" : "SEM a foto anexada") : null,
        e.faltou.length ? `faltou: ${e.faltou.join(", ")}` : null, e.erro ? `erro: ${e.erro}` : null, e.por ? `por ${e.por}` : null,
    ].filter(Boolean).join(" · "));
    return el("div", { class: "bloco envio-ca" }, el("h3", {}, "Conta Azul"),
        envios.length ? el("ul", { class: "historico" }, envios.map(linha)) : el("p", { class: "origem" }, "Esta nota ainda não foi enviada ao Conta Azul."),
        el("div", { class: "acoes" },
            el("button", { type: "button", class: "primary", title: "Cria o lançamento no Conta Azul com as informações desta nota e anexa a foto, na conta escolhida no botão do topo (teste ou OFICIAL). Envia na hora, sem perguntar.",
                onclick: () => executar(() => abrirEnvio({ ids: [detalhe.id] })) }, "📤 Enviar ao Conta Azul")));
}

function linhaResultadoEnvio(r) {
    const ok = r.status === "ENVIADO";
    const explicacao = r.erro || (r.faltou?.length ? `faltou: ${r.faltou.join(", ")}` : "");
    return el("div", { class: `regra ${ok ? "" : "recusada"}` },
        el("span", {}, el("b", {}, `${ok ? "✓" : "✗"} #${r.despesa_id} · ${NOME_STATUS_ENVIO[r.status] || r.status}`), explicacao ? el("small", {}, explicacao) : null));
}

/** Andamento (ou resultado) de um envio dentro da janela. */
function desenharAndamentoEnvio(corpo, tarefa) {
    const rodando = tarefa.status === "RODANDO";
    const feitos = tarefa.feitos ?? tarefa.resultados.length;
    const contar = (...status) => tarefa.resultados.filter((r) => status.includes(r.status)).length;
    const resumo = `${contar("ENVIADO")} enviada(s) completas · ${contar("ENVIADO_INCOMPLETO")} com pendência · ${contar("INCERTO")} incerta(s) · ${contar("FALHOU", "NAO_ENVIADO")} não enviada(s)`;
    const titulo = { RODANDO: tarefa.parando ? "Parando depois da nota atual…" : "Enviando…", CONCLUIDO: "Envio concluído.", PARADO: "Envio parado.", ERRO: "O envio não começou." }[tarefa.status] || tarefa.status;
    // As que nao subiram primeiro: sao as que pedem atencao.
    const ordenados = [...tarefa.resultados].sort((a, b) => (a.status === "ENVIADO") - (b.status === "ENVIADO"));
    trocarFilhos(corpo,
        el("h4", {}, `${titulo} ${NOME_CONTA[tarefa.conta]} · ${feitos} de ${tarefa.total}`),
        el("progress", { class: "barra-envio", max: tarefa.total, value: feitos }),
        tarefa.erro ? el("p", { class: "aviso-ia" }, tarefa.erro) : null,
        tarefa.resultados.length ? el("p", { class: "origem" }, resumo) : null,
        ...ordenados.slice(0, 200).map(linhaResultadoEnvio),
        el("p", { class: "origem" }, rodando ? "Pode fechar esta janela: o envio continua. Abra de novo pelo mesmo botão para acompanhar." : `Iniciado por ${tarefa.por}.`),
        el("div", { class: "janela-acoes" },
            rodando && !tarefa.parando ? el("button", { type: "button", class: "danger ghost", onclick: () => executar(async () => { await api("/envio/parar", {}); }) }, "Parar") : null,
            el("button", { type: "button", class: rodando ? "ghost" : "primary", onclick: fecharEnvio }, "Fechar")));
}

/** Acompanha o envio em andamento ate terminar; depois atualiza a lista e a nota aberta. */
function acompanharEnvio(corpo) {
    clearInterval(envioTimer);
    const olhar = async () => {
        if (!$("#janelaRegras")) { clearInterval(envioTimer); envioTimer = null; return; }
        try {
            const { tarefa } = await api("/envio/andamento");
            if (!tarefa) return;
            desenharAndamentoEnvio(corpo, tarefa);
            if (tarefa.status !== "RODANDO") { clearInterval(envioTimer); envioTimer = null; await recarregarDepoisDoEnvio(); }
        } catch (_) { /* tenta de novo no proximo ciclo */ }
    };
    envioTimer = setInterval(olhar, 2000);
    olhar();
}

async function recarregarDepoisDoEnvio() {
    await carregarLista();
    if (estado.selecionada != null) await selecionar(estado.selecionada);
}

/** Janela de envio: escolhe a conta, confirma e mostra o resultado. */
async function abrirEnvio({ ids = null, todas = false, filtro = null }) {
    fecharEnvio();
    // Varias notas escolhidas (lista filtrada): roda em segundo plano, como "todas".
    const varias = !todas && (ids?.length || 0) > 1;
    const listaIds = !todas && ids ? (ids.length > 40 ? `${ids.slice(0, 40).map((id) => `#${id}`).join(", ")} e mais ${ids.length - 40}` : ids.map((id) => `#${id}`).join(", ")) : "";
    const corpo = el("div", { class: "janela-corpo" }, el("p", { class: "origem" }, "Conferindo as contas do Conta Azul…"));
    const janela = el("div", { class: "janela-fundo", id: "janelaRegras", onclick: (e) => { if (e.target.id === "janelaRegras") fecharEnvio(); } },
        el("div", { class: "janela", role: "dialog", "aria-label": "Enviar ao Conta Azul" },
            el("div", { class: "janela-topo" }, el("b", {}, todas ? "📤 Enviar todas ao Conta Azul" : varias || filtro ? `📤 Enviar ${ids.length} nota(s) desta lista ao Conta Azul` : `📤 Enviar a nota #${ids[0]} ao Conta Azul`), el("button", { type: "button", class: "ghost", onclick: fecharEnvio }, "✕")),
            corpo));
    document.body.append(janela);
    const situacao = await api("/envio/situacao");
    // Ja tem um envio rodando (talvez iniciado por outra pessoa): mostra o andamento dele.
    if (situacao.tarefa?.status === "RODANDO") { desenharAndamentoEnvio(corpo, situacao.tarefa); acompanharEnvio(corpo); return; }

    // A conta e a escolhida no botao do topo (Conta de teste / Conta OFICIAL): o
    // envio nao pergunta de novo (trocar para a OFICIAL ja pede digitar OFICIAL).
    let conta = "teste";
    try { conta = (await (await fetch("/api/conta-azul/perfil")).json()).perfil === "oficial" ? "oficial" : "teste"; } catch (_) { /* fica a de teste */ }
    const escolhida = situacao.contas.find((c) => c.conta === conta) || { liberada: false };
    const motivoBloqueio = !situacao.lancamento_habilitado ? "O lançamento está desligado no config (central.lancamento_habilitado): nada será enviado."
        : !escolhida.liberada ? `A ${NOME_CONTA[conta]} não está liberada para envio${conta === "oficial" ? " (config.json → central.envio_conta_azul.oficial)" : " (envio desligado no config)"}.`
            : todas && !escolhida.pendentes ? `Não há nota pronta esperando envio para a ${NOME_CONTA[conta]}.` : null;
    const botaoEnviar = el("button", { type: "button", class: "primary", disabled: Boolean(motivoBloqueio) }, conta === "oficial" ? "Enviar para a conta OFICIAL" : "Enviar para a conta de teste");
    const oQueVai = el("p", {}, todas
        ? `${escolhida.pendentes ?? 0} nota(s) pronta(s) ainda não enviada(s) vão para a ${NOME_CONTA[conta]}, uma a uma (TODAS as prontas, sem filtro).`
        : `SÓ estas ${ids.length} nota(s)${filtro ? ` (${filtro})` : ""} vão para a ${NOME_CONTA[conta]}, uma a uma: ${listaIds}. As outras prontas não vão. Nota que já subiu para essa conta não sobe de novo (aparece como "já foi enviada").`);
    botaoEnviar.addEventListener("click", () => executar(async () => {
        const autor = revisor();
        botaoEnviar.disabled = true;
        trocarFilhos(corpo, el("p", { class: "origem" }, todas || varias ? "Começando o envio…" : "Enviando: criando o lançamento e anexando a foto… (leva alguns segundos)"));
        try {
            const { tarefa } = await api("/envio/enviar", { conta, ids, todas, autor, aguardar: !todas && !varias });
            desenharAndamentoEnvio(corpo, tarefa);
            if (tarefa.status === "RODANDO") acompanharEnvio(corpo);
            else await recarregarDepoisDoEnvio();
        } catch (erro) {
            trocarFilhos(corpo, el("p", { class: "aviso-ia" }, erro.message),
                el("div", { class: "janela-acoes" }, el("button", { type: "button", class: "primary", onclick: fecharEnvio }, "Fechar")));
        }
    }));
    // Uma nota so: envia direto na conta do topo, sem perguntar nada.
    if (!todas && !varias && !filtro) {
        const falta = motivoBloqueio || ($("#revisor").value.trim() ? null : "Escreva o seu nome no campo Revisor (topo da página) e clique de novo.");
        if (falta) {
            trocarFilhos(corpo, el("p", { class: "aviso-ia" }, falta),
                el("div", { class: "janela-acoes" }, el("button", { type: "button", class: "primary", onclick: fecharEnvio }, "Fechar")));
            return;
        }
        botaoEnviar.click();
        return;
    }
    trocarFilhos(corpo,
        motivoBloqueio ? el("p", { class: "aviso-ia" }, motivoBloqueio) : null,
        el("p", {}, el("b", {}, `Conta: ${conta === "oficial" ? "OFICIAL (empresa real)" : "de teste"}`), el("small", { class: "origem" }, " · a escolhida no botão do topo da Central")),
        oQueVai,
        el("p", { class: "origem" }, "O programa cria o lançamento com as informações da nota e o robô de tela anexa a foto (a janela do robô dessa conta abre sozinha se estiver fechada; precisa estar logada). Nota já enviada para a conta não sobe de novo."),
        el("div", { class: "janela-acoes" }, botaoEnviar, el("button", { type: "button", class: "ghost", onclick: fecharEnvio }, "Cancelar")));
}

// Nome de cada etapa (etiqueta nos resultados da busca).
const NOME_ABA = {
    revisar: "Para revisar", aprovadas: "Pronta p/ enviar", problema: "Envio com problema", enviadas: "Enviada (oficial)",
    fora: "Duplicada/descartada", simuladas: "Treino IA",
};
// Lista vazia: o que isso quer dizer em cada etapa.
const VAZIO_DA_ABA = {
    revisar: "Nada esperando revisão.", aprovadas: "Tudo em dia: nenhuma nota aprovada esperando envio ao Conta Azul oficial.",
    problema: "Nenhum envio com problema. 👍", enviadas: "Nenhuma nota lançada no Conta Azul oficial ainda.",
};

function itemDaLista(item, { comEtapa = false } = {}) {
    const rotulo = item.tipo ? item.tipo.replaceAll("_", " ") : "SEM TIPO";
    return el("button", {
        class: "item", type: "button", "aria-current": item.id === estado.selecionada ? "true" : "false",
        onclick: () => selecionar(item.id),
    },
    el("span", { class: "topo" }, el("span", {}, `#${item.id} · ${rotulo}`), el("span", {}, moeda(item.valor))),
    el("span", { class: "sub" }, `${dataBr(item.data)} · ${item.fornecedor || "fornecedor não lido"}`),
    el("span", { class: "sub" }, `${item.remetente || "remetente não vinculado"} · ${item.centro_custo || "sem centro"}`),
    el("span", {},
        comEtapa && item.aba ? el("span", { class: "etiqueta etapa", title: "Em que etapa da esteira a nota está" }, NOME_ABA[item.aba] || item.aba) : null,
        comEtapa && item.aba ? " " : null,
        item.pendencias ? el("span", { class: "etiqueta pend" }, `${item.pendencias} pendência(s)`) : el("span", { class: "etiqueta okk" }, "sem pendências"),
        item.corrigida ? " " : null, item.corrigida ? el("span", { class: "etiqueta" }, "corrigida") : null,
        item.sem_comprovante ? " " : null, item.sem_comprovante ? el("span", { class: "etiqueta mau" }, "sem comprovante") : null,
        (item.envios || []).flatMap((e) => [" ", el("span", { class: `etiqueta ${e.status === "ENVIADO" ? "okk" : "pend"}`, title: "Já enviada ao Conta Azul" },
            `📤 ${e.conta === "oficial" ? "oficial" : e.conta === "teste" ? "teste" : "outra empresa"}${e.status === "ENVIADO" ? "" : " (pendência)"}`)])));
}

// Busca rapida: procura em TODAS as etapas e mostra em qual cada nota esta.
estado.busca = "";
async function carregarBusca() {
    const termo = estado.busca;
    const { itens, contagem } = await api(`/busca?q=${encodeURIComponent(termo)}`);
    if (termo !== estado.busca) return; // a pessoa ja digitou outra coisa
    mostrarContagem(contagem);
    const resumoBusca = $("#buscaResumo");
    resumoBusca.textContent = `${itens.length >= 200 ? "200+ " : itens.length} resultado(s) em todas as etapas · filtros de operador/período não valem na busca`;
    resumoBusca.classList.remove("oculto");
    const lista = $("#lista");
    lista.replaceChildren();
    if (!itens.length) {
        lista.append(el("div", { class: "vazio" }, `Nenhuma nota encontrada para "${termo}".`));
        mostrarVazio();
        return;
    }
    for (const item of itens) lista.append(itemDaLista(item, { comEtapa: true }));
    if (estado.selecionada == null || !itens.some((item) => item.id === estado.selecionada)) await selecionar(itens[0].id);
}

function modoBusca(ativo) {
    for (const id of ["#filtroOperador", "#filtroPeriodo", "#acoesAba"]) $(id).classList.toggle("oculto", ativo);
    if (!ativo) $("#buscaResumo").classList.add("oculto");
}

async function carregarLista() {
    if (estado.busca) return carregarBusca();
    const filtro = estado.operador && estado.operador !== "todos" ? `&operador=${encodeURIComponent(estado.operador)}` : "";
    const filtroTipo = estado.tipo && estado.tipo !== "todos" ? `&tipo=${encodeURIComponent(estado.tipo)}` : "";
    const intervalo = intervaloDoPeriodo(estado.periodo);
    const filtroData = intervalo ? `${intervalo.de ? `&de=${intervalo.de}` : ""}${intervalo.ate ? `&ate=${intervalo.ate}` : ""}&pela=${estado.periodo.pela}` : "";
    const { itens, contagem, operadores, tipos, total_da_aba: totalDaAba, periodo } = await api(`/despesas?aba=${encodeURIComponent(estado.aba)}${filtro}${filtroTipo}${filtroData}`);
    mostrarContagem(contagem);
    // O botao de envio da aba usa exatamente as notas desta lista (com filtro).
    estado.itensVisiveis = itens;
    estado.operadoresDaAba = operadores || [];
    desenharFiltroOperador(operadores || [], totalDaAba ?? itens.length);
    desenharFiltroPeriodo(periodo, tipos || []);
    const lista = $("#lista");
    lista.replaceChildren();
    if (!itens.length) {
        const nome = (operadores || []).find((item) => item.id === estado.operador)?.nome;
        const noPeriodo = intervaloDoPeriodo(estado.periodo) ? " neste período" : "";
        const semFiltro = !nome && !noPeriodo && !(estado.tipo && estado.tipo !== "todos");
        lista.append(el("div", { class: "vazio" }, nome ? `Nenhuma nota de ${nome} nesta aba${noPeriodo}.`
            : semFiltro && VAZIO_DA_ABA[estado.aba] ? VAZIO_DA_ABA[estado.aba] : `Nada nesta aba${noPeriodo}.`));
        if (!itens.some((item) => item.id === estado.selecionada)) mostrarVazio();
        return;
    }
    for (const item of itens) lista.append(itemDaLista(item));
    if (estado.selecionada == null || !itens.some((item) => item.id === estado.selecionada)) await selecionar(itens[0].id);
}

function mostrarVazio() {
    estado.selecionada = null;
    $("#detalhe").replaceChildren(el("div", { class: "vazio" }, "Escolha uma despesa na lista."));
}

async function selecionar(id) {
    estado.selecionada = id;
    estado.giro = 0;
    for (const botao of document.querySelectorAll(".item")) botao.setAttribute("aria-current", botao.textContent.startsWith(`#${id} `) ? "true" : "false");
    try {
        estado.detalhe = await api(`/despesas/${id}`);
        desenharDetalhe();
    } catch (erro) { avisar(erro.message); }
}

// ---------------------------------------------------------------------------
// Detalhe
// ---------------------------------------------------------------------------

function origemDe(campos, chave) {
    const mapa = {
        data_competencia: campos.data_competencia, valor: campos.valor, fornecedor: campos.fornecedor, litros: campos.abastecimento?.litros,
        odometro: campos.abastecimento?.odometro, placa: campos.abastecimento?.placa, tipo: campos.tipo, pessoas: campos.pessoas,
        descricao: campos.descricao, categoria: campos.categoria, centro_custo: campos.centro_custo, pagamento: campos.pagamento, conta_pix: campos.pagamento,
    };
    return mapa[chave]?.origem || null;
}

function controle(campo, valor, desabilitado) {
    const opcoes = estado.opcoes;
    const comum = { name: campo.chave, disabled: desabilitado };
    switch (campo.tipo) {
        case "data": return el("input", { ...comum, type: "date", value: valor || "" });
        case "numero": return el("input", { ...comum, inputmode: "decimal", value: numeroBr(valor) });
        // Hodometro com ponto de milhar, como na descricao ("184.428"); ao salvar o ponto e ignorado.
        case "inteiro": return el("input", { ...comum, inputmode: "numeric",
            value: campo.chave === "odometro" && valor != null && valor !== "" ? Number(valor).toLocaleString("pt-BR") : valor ?? "" });
        // Campos de lista: caixa com seta e lista agrupada de fundo branco, que aceita digitar e filtra.
        case "tipo": return combo(comum, valor, opcoes.tipos.map((tipo) => ({ valor: tipo.codigo, rotulo: tipo.rotulo })), { livre: false, placeholder: "Escolha ou digite o tipo" });
        case "categoria": return combo(comum, valor, opcoes.categorias.map((c) => ({ valor: c.nome, rotulo: `${c.nome}${c.id ? "" : " · sem ID"}`, grupo: c.grupo })),
            { livre: false, placeholder: "Escolha ou digite a categoria", casar: categoriaPeloTexto });
        case "centro": return combo(comum, valor, opcoes.centros.map((c) => ({ valor: c.nome, busca: c.projeto,
            rotulo: `${c.nome}${c.ativo === false ? " (inativo)" : c.ativo == null ? " (não confirmado)" : ""}${c.id ? "" : " · sem ID"}`,
            grupo: c.ativo === true ? "Projetos ativos" : "Inativos / não confirmados" })).sort((a, b) => Number(b.grupo === "Projetos ativos") - Number(a.grupo === "Projetos ativos")),
            { livre: true, placeholder: "Digite ou escolha o centro de custo", vazio: "Nenhum centro com esse nome. O texto digitado fica como informado na revisão." });
        // As contas de PIX (C6 SN, Banco do Brasil, Reembolso) nao aparecem aqui: escolhe "PIX"
        // e a conta vai no campo "Conta do PIX" logo abaixo. Nota com uma delas mostra "PIX".
        case "pagamento": return combo(comum, opcoes.cartoes.some((c) => c.opcao_pix && c.codigo === valor) ? "PIX" : valor, [
            ...opcoes.cartoes.filter((cartao) => !cartao.opcao_pix).map((cartao) => ({ valor: cartao.codigo, rotulo: cartao.rotulo, grupo: "Cartões" })),
            ...PAGAMENTOS_EXTRA.map(([codigo, rotulo]) => ({ valor: codigo, rotulo, grupo: "Outras formas" }))], { livre: false, placeholder: "Escolha ou digite o pagamento" });
        case "conta_pix": return combo(comum, valor, opcoes.cartoes.filter((cartao) => cartao.opcao_pix || cartao.codigo === valor)
            .map((cartao) => ({ valor: cartao.codigo, rotulo: cartao.rotulo_pix || cartao.rotulo })), { livre: false, placeholder: "De qual conta saiu o PIX?" });
        default: return campo.chave === "fornecedor"
            ? combo(comum, valor, (opcoes.fornecedores || []).map((nome) => ({ valor: nome, rotulo: nome })), { livre: true, placeholder: "Escolha ou digite o fornecedor" })
            : el("input", { ...comum, value: valor ?? "" });
    }
}

// ---------------------------------------------------------------------------
// Caixa de centro de custo: parece a lista de antes (grupos ativos / inativos),
// aceita digitar e filtra enquanto digita.
// ---------------------------------------------------------------------------

const semAcento = (texto) => String(texto || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * Caixa de lista que aceita digitar. `opcoes`: [{ valor, rotulo, grupo?, busca? }].
 * Mostra o rotulo; o valor gravado fica em dataset.valor (ex.: tipo "ALMOCO",
 * mostrado "ALMOÇO"). `livre`: o texto digitado vale mesmo fora da lista
 * (categoria, centro, fornecedor); sem `livre`, so vale o que estiver na lista.
 */
function combo(comum, valor, opcoes, { livre = false, placeholder = "", vazio = "Nada encontrado.", casar = null } = {}) {
    const achar = (v) => opcoes.find((o) => o.valor === v) || null;
    const inicial = achar(valor);
    const entrada = el("input", { ...comum, value: inicial ? inicial.rotulo : (valor ?? ""), class: "combo-centro", placeholder, autocomplete: "off", role: "combobox", "aria-expanded": "false" });
    entrada.dataset.valor = valor ?? "";
    let painel = null;
    let marcado = -1;
    const fechar = () => { if (painel) painel.remove(); painel = null; marcado = -1; entrada.setAttribute("aria-expanded", "false"); };
    /** Define o valor (escolha na lista ou "Usar sugestao"). */
    entrada.definir = (novo) => {
        const opcao = achar(novo) || opcoes.find((o) => semAcento(o.rotulo) === semAcento(novo)) || null;
        entrada.dataset.valor = opcao ? opcao.valor : (livre ? String(novo ?? "") : entrada.dataset.valor);
        entrada.value = opcao ? opcao.rotulo : (livre ? String(novo ?? "") : (achar(entrada.dataset.valor)?.rotulo ?? ""));
        entrada.dispatchEvent(new Event("input"));
        entrada.dispatchEvent(new Event("change"));
        fechar();
    };
    const desenhar = (filtrar) => {
        const termo = filtrar ? semAcento(entrada.value).trim() : "";
        const visiveis = opcoes.filter((o) => !termo || semAcento(`${o.rotulo} ${o.valor} ${o.busca || ""}`).includes(termo));
        if (!painel) { painel = el("div", { class: "combo-lista", role: "listbox" }); document.body.append(painel); }
        const r = entrada.getBoundingClientRect();
        Object.assign(painel.style, { left: `${r.left + window.scrollX}px`, top: `${r.bottom + window.scrollY + 2}px`, width: `${Math.max(r.width, 260)}px` });
        const item = (o) => el("div", { class: `combo-item${o.valor === entrada.dataset.valor ? " atual" : ""}`, role: "option", onmousedown: (e) => { e.preventDefault(); entrada.definir(o.valor); } }, o.rotulo);
        const filhos = [];
        let grupoAtual = null;
        for (const o of visiveis) {
            if (o.grupo && o.grupo !== grupoAtual) { grupoAtual = o.grupo; filhos.push(el("div", { class: "combo-grupo" }, o.grupo)); }
            filhos.push(item(o));
        }
        painel.replaceChildren(...(filhos.length ? filhos : [el("div", { class: "combo-vazio" }, livre ? vazio : "Nada com esse nome. Escolha uma opção da lista.")]));
        entrada.setAttribute("aria-expanded", "true");
        marcado = -1;
    };
    entrada.addEventListener("focus", () => desenhar(false));
    entrada.addEventListener("click", () => desenhar(false));
    entrada.addEventListener("input", (e) => {
        if (!e.isTrusted) return;
        if (livre) entrada.dataset.valor = entrada.value;
        desenhar(true);
    });
    entrada.addEventListener("blur", () => setTimeout(() => {
        fechar();
        // Sem "livre": texto que nao e uma opcao volta para o ultimo valor valido.
        if (!livre) {
            const exata = opcoes.find((o) => semAcento(o.rotulo) === semAcento(entrada.value) || semAcento(o.valor) === semAcento(entrada.value));
            // `casar`: texto digitado que nao e igual a uma opcao vira a opcao certa da lista
            // (ex.: categoria "cafe" -> "Café da manhã"), nunca o texto como foi escrito.
            const casada = exata?.valor ?? (casar && entrada.value.trim() ? casar(entrada.value) : null);
            if (casada && achar(casada) && casada !== entrada.dataset.valor) entrada.definir(casada);
            else entrada.value = achar(entrada.dataset.valor)?.rotulo ?? entrada.dataset.valor ?? "";
        }
    }, 120));
    entrada.addEventListener("keydown", (e) => {
        if (!painel) return;
        const itens = [...painel.querySelectorAll(".combo-item")];
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            marcado = Math.max(0, Math.min(itens.length - 1, marcado + (e.key === "ArrowDown" ? 1 : -1)));
            itens.forEach((it, i) => it.classList.toggle("marcado", i === marcado));
            itens[marcado]?.scrollIntoView({ block: "nearest" });
        } else if (e.key === "Enter" && marcado >= 0 && itens[marcado]) {
            e.preventDefault();
            itens[marcado].dispatchEvent(new MouseEvent("mousedown"));
        } else if (e.key === "Escape") fechar();
    });
    return entrada;
}

/**
 * Palavras do comeco de uma descricao que dizem o tipo da despesa (pedido do Yan,
 * 15/12/2026: digitou "CAFÉ DA MANHÃ - 5 PESSOAS" e a categoria nao acompanhou).
 * Ordem importa: o mais especifico primeiro ("cafe da manha" antes de "cafe").
 */
const PALAVRAS_DO_TIPO = [
    ["CAFE_DA_MANHA", ["cafe da manha", "cafe"]],
    ["ALMOCO", ["almoco"]],
    ["JANTAR", ["jantar", "janta"]],
    ["LANCHE", ["lanche"]],
    ["HOSPEDAGEM", ["hospedagem", "hotel", "pousada", "diaria de hotel"]],
    ["PEDAGIO", ["pedagio"]],
    ["ESTACIONAMENTO", ["estacionamento"]],
    ["AGUA", ["agua"]],
    ["TRANSPORTE", ["transporte", "uber", "taxi"]],
    ["MANUTENCAO", ["manutencao"]],
];

/** Tipo (codigo) pelo comeco do texto, ou null. So tipos que existem nas opcoes. */
function tipoPeloTexto(texto) {
    const t = semAcento(texto).replace(/[^a-z0-9]+/g, " ").trim();
    if (!t) return null;
    const existentes = new Set((estado.opcoes?.tipos || []).map((tipo) => tipo.codigo));
    let melhor = null;
    for (const [codigo, palavras] of PALAVRAS_DO_TIPO) {
        if (!existentes.has(codigo)) continue;
        for (const palavra of palavras) {
            if ((t === palavra || t.startsWith(`${palavra} `)) && (!melhor || palavra.length > melhor.tamanho)) melhor = { codigo, tamanho: palavra.length };
        }
    }
    return melhor?.codigo || null;
}

/**
 * Categoria da lista que corresponde ao texto digitado: nome igual (sem acento),
 * tipo reconhecido pelo texto (a categoria oficial do tipo) ou uma unica categoria
 * que contem o texto. Nada parecido: null (o campo volta para o valor de antes).
 */
function categoriaPeloTexto(texto) {
    const categorias = estado.opcoes?.categorias || [];
    const t = semAcento(texto).trim();
    if (!t) return null;
    const igual = categorias.find((c) => semAcento(c.nome) === t);
    if (igual) return igual.nome;
    const codigo = tipoPeloTexto(texto);
    const doTipo = codigo && (estado.opcoes?.tipos || []).find((tipo) => tipo.codigo === codigo)?.categoria;
    if (doTipo && categorias.some((c) => c.nome === doTipo)) return doTipo;
    const contem = categorias.filter((c) => semAcento(c.nome).includes(t));
    return contem.length === 1 ? contem[0].nome : null;
}

const CAMPOS_ABASTECIMENTO = ["litros", "odometro", "placa"];

/**
 * Motivo da correcao (aparece quando o campo e alterado): leitura,
 * classificacao, nao informado ou outro, mais uma explicacao livre para a IA
 * entender o que errou. Campo que so o operador informa e estava vazio ja vem
 * como "nao informado".
 */
function blocoMotivo(campo, valorAtual) {
    const vazio = valorAtual === null || valorAtual === undefined || valorAtual === "";
    const sugerido = vazio && estado.opcoes.informados_pelo_operador?.includes(campo.chave) ? "NAO_INFORMADO" : campo.erro_sugerido;
    const motivo = el("select", { class: "motivo-erro", "aria-label": `Motivo da correção de ${campo.rotulo}` },
        estado.opcoes.tipos_erro.map((tipo) => el("option", { value: tipo.codigo, selected: tipo.codigo === sugerido }, tipo.rotulo)));
    // Explicacao sempre opcional, inclusive no motivo "Outro" (pedido do Yan, 16/11/2026).
    const explicacao = el("input", { class: "explicacao-erro", maxlength: 300, placeholder: "Explique o erro (opcional) — ex.: operador não disse o cartão" });
    return el("div", { class: "tipo-erro" }, el("span", {}, "Motivo da correção:"), motivo, explicacao);
}

const TIPOS_COM_PESSOAS = ["ALMOCO", "JANTAR", "CAFE_DA_MANHA", "LANCHE", "HOSPEDAGEM"];
/** Campo que so faz sentido em certos tipos (litros/placa so em abastecimento; pessoas em refeicao/hospedagem). */
function campoCabeNoTipo(chave, tipo) {
    if (CAMPOS_ABASTECIMENTO.includes(chave)) return tipo === "ABASTECIMENTO";
    if (chave === "pessoas") return TIPOS_COM_PESSOAS.includes(tipo);
    return true;
}

// Fornecedor generico escolhido -> tipo (espelha o servidor: revisao.tipoDoFornecedor).
/** Categoria (nome da lista) que o fornecedor ja diz, ou null. Mesma regra da leitura automatica. */
function categoriaPeloFornecedor(fornecedor) {
    const texto = ` ${semAcento(fornecedor).replace(/[^a-z0-9]+/g, " ").trim()} `;
    if (!texto.trim()) return null;
    for (const regra of estado.opcoes?.categoria_por_fornecedor || []) {
        const bate = (regra.palavras || []).some((palavra) => {
            const termo = ` ${semAcento(palavra).replace(/[^a-z0-9]+/g, " ").trim()} `;
            return termo.trim() && texto.includes(termo);
        });
        if (bate && (estado.opcoes?.categorias || []).some((c) => c.nome === regra.categoria)) return regra.categoria;
    }
    return null;
}

function tipoPeloFornecedor(fornecedor, tipoAtual, horaNota) {
    const nome = semAcento(fornecedor).trim();
    if (/^(restaurantes?|padaria|lanchonete)$/.test(nome)) {
        if (["ALMOCO", "JANTAR", "CAFE_DA_MANHA", "LANCHE"].includes(tipoAtual)) return tipoAtual;
        const [h, m] = String(horaNota || "").split(":").map(Number);
        if (Number.isNaN(h)) return "ALMOCO";
        const minutos = h * 60 + (m || 0);
        return minutos >= 300 && minutos < 630 ? "CAFE_DA_MANHA" : minutos < 930 ? "ALMOCO" : minutos < 1080 ? "LANCHE" : "JANTAR";
    }
    if (/^(hoteis|hotel|pousada)$/.test(nome)) return "HOSPEDAGEM";
    if (/^postos? de combustive(l|is)$/.test(nome)) return "ABASTECIMENTO";
    if (/^materiais de campo$/.test(nome)) return "OUTROS";
    if (/^manutencao veiculos$/.test(nome)) return "MANUTENCAO";
    return null;
}

/**
 * Campos ligados SEMPRE (pedido do Yan, 19/11/2026), sem precisar salvar e mesmo
 * depois de mexer a mao (digitar, Ctrl+Z):
 *  - Tipo -> Categoria do tipo e Descricao do modelo:
 *      refeicao/hospedagem: "ALMOÇO - 3 PESSOAS" (o numero vem de Pessoas);
 *      abastecimento: "24,448L od 179.963 - RBT2E25" (Litros, Hodometro, Placa);
 *      outros tipos: o nome do tipo ("PEDÁGIO"), se a descricao era de um modelo.
 *  - Pessoas -> numero da descricao de refeicao.
 *  - Litros, Hodometro, Placa -> descricao de abastecimento.
 * O que vem depois do modelo (ex.: "- (PIX MURILLO)") continua no fim.
 */
function preencherPeloTipo(campos, detalhe) {
    const entrada = (chave) => campos.querySelector(`#c-${chave}`);
    const tipo = entrada("tipo");
    const categoria = entrada("categoria");
    const descricao = entrada("descricao");
    const pessoas = entrada("pessoas");
    const litros = entrada("litros");
    const odometro = entrada("odometro");
    const placa = entrada("placa");
    if (!tipo || tipo.disabled) return;
    const tipos = estado.opcoes?.tipos || [];
    const infoTipo = (codigo) => tipos.find((t) => t.codigo === codigo) || null;
    const comModeloDePessoas = (info) => Boolean(info && (info.refeicao || info.codigo === "HOSPEDAGEM"));
    const escapar = (texto) => texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Inicio de descricao de modelo: "ALMOÇO - 3 PESSOAS", "24,4L od 1.234 - ABC1D23", "GERADOR - 9,7L", "PEDÁGIO".
    const rotulosPessoas = tipos.filter(comModeloDePessoas).map((t) => escapar(t.rotulo));
    const RE_PESSOAS = rotulosPessoas.length ? new RegExp(`^\\s*(?:${rotulosPessoas.join("|")})\\s*-\\s*(?:\\d+(?:\\s+PESSOAS?)?)?`, "i") : null;
    // Placa opcional: enquanto ela nao e digitada (ou o carro nao tem), o modelo fica "45,5L od 170.017 -".
    const RE_ABASTECIMENTO = /^\s*[\d.,]+\s*L\s+od(?:\s+[\d.,]+)?\s*-(?:\s*[A-Z0-9]{7}(?![A-Z0-9]))?/i;
    const RE_GERADOR = /^\s*GERADOR\s*-\s*[\d.,]+\s*L/i;
    const RE_ROTULO = tipos.length ? new RegExp(`^\\s*(?:${tipos.map((t) => escapar(t.rotulo)).join("|")})\\s*$`, "i") : null;
    /** [inicio de modelo encontrado, resto] — ou null se a descricao e texto livre. */
    const separarModelo = (texto) => {
        for (const re of [RE_PESSOAS, RE_ABASTECIMENTO, RE_GERADOR, RE_ROTULO]) {
            const achado = re && texto.match(re);
            if (achado) return [achado[0], texto.slice(achado[0].length)];
        }
        return texto.trim() ? null : ["", ""];
    };
    const numero = (controle) => Number(String(controle ? valorDoControle(controle) ?? "" : "").replace(/\D/g, ""));
    const litrosDe = (texto) => {
        const t = String(texto || "").trim();
        if (!t) return null;
        const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
        return n > 0 ? n : null;
    };
    /** Litros como foram digitados ("38,650" fica "38,650"; "45.5" vira "45,5"). */
    const litrosTexto = (texto) => {
        const t = String(texto || "").trim().replace(/\s+/g, "");
        return t.includes(",") ? t.replace(/\.(?=\d{3}(?:\D|$))/g, "") : t.replace(".", ",");
    };
    /** Descricao do modelo do tipo atual (null = este tipo nao tem modelo com os dados de agora). */
    const modeloDoTipo = (info, atual) => {
        if (!info) return null;
        if (comModeloDePessoas(info)) {
            // So o que esta no campo agora (o valor salvo antes nao volta sozinho depois de trocar o tipo).
            const n = pessoas ? numero(pessoas) : Number(detalhe.valores?.pessoas) || 0;
            return n > 0 ? `${info.rotulo} - ${n} ${n === 1 ? "PESSOA" : "PESSOAS"}` : `${info.rotulo} - `;
        }
        if (info.codigo === "ABASTECIMENTO") {
            // Monta enquanto digita (pedido do Yan, 24/12/2026): litros -> "45,5L od -",
            // hodometro -> "45,5L od 170.017 -", placa completa -> "45,5L od 170.017 - PRE3B59".
            const brutoLitros = litros ? valorDoControle(litros) : null;
            if (!litrosDe(brutoLitros)) return null;
            const l = `${litrosTexto(brutoLitros)}L`;
            if (RE_GERADOR.test(atual)) return `GERADOR - ${l}`;
            const pl = String(placa ? valorDoControle(placa) || "" : "").toUpperCase().replace(/[^A-Z0-9]/g, "");
            const od = numero(odometro);
            return `${l} ${od > 0 ? `od ${String(od).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}` : "od"} -${pl.length === 7 ? ` ${pl}` : ""}`;
        }
        return info.rotulo;
    };
    // Descricao que o programa montou sozinho (itens da nota, modelo de agua/material...) e
    // ninguem mexeu: ao trocar o Tipo ela da lugar ao modelo do tipo novo (pedido do Yan,
    // 23/11/2026: "BIFE ACEBOLADO..." ficava mesmo depois de escolher ALMOÇO).
    // Texto do operador (mensagem/legenda) ou digitado na revisao continua intocado.
    const descricaoCarregada = String(descricao?.value || "").trim();
    const descricaoAutomatica = /^(itens_da_nota|template_)/.test(String(detalhe.campos?.descricao?.origem || ""));
    let tipoTrocado = false;
    // Ultima descricao que o PROGRAMA escreveu (carregada de modelo ou trocada aqui).
    // Enquanto ninguem digitar por cima, a troca de Tipo (a mao ou pelo fornecedor)
    // leva a descricao junto: "ÁGUA - 5 UNIDADES", "TÁXI", "COCA COLA - 5"... nao
    // podem ficar com o tipo antigo (pedido do Yan, 07/12/2026).
    let automatica = descricaoAutomatica ? descricaoCarregada : null;
    let tipoAnterior = valorDoControle(tipo);
    let trocaPelaDescricao = false;
    const comecaComRotulo = (texto, codigo) => {
        const rotulo = semAcento(infoTipo(codigo)?.rotulo || "").trim();
        return Boolean(rotulo) && semAcento(texto).trim().startsWith(rotulo);
    };
    const atualizarDescricao = ({ porTipo = false } = {}) => {
        if (!descricao) return;
        const atual = String(descricao.value || "");
        let partes = separarModelo(atual);
        if (!partes && porTipo && ((automatica !== null && atual.trim() === automatica.trim()) || comecaComRotulo(atual, tipoAnterior))) partes = ["", ""];
        if (!partes && tipoTrocado && descricaoAutomatica && atual.trim() === descricaoCarregada) partes = ["", ""];
        const info = infoTipo(valorDoControle(tipo));
        // Escolheu Hospedagem ou refeicao: a descricao SEMPRE vira o modelo "HOSPEDAGEM - N PESSOAS",
        // mesmo com texto livre escrito (pedido do Yan, 08/12/2026: so mudava o tipo).
        if (!partes && porTipo && comModeloDePessoas(info)) partes = ["", ""];
        if (!partes) return; // texto livre (nao e de modelo): fica como esta
        // Tipo novo sem dados para o modelo completo (ex.: abastecimento sem litros): fica o
        // nome do tipo; o modelo completo entra quando os litros/placa forem preenchidos.
        const modelo = modeloDoTipo(info, atual) ?? (porTipo && info ? info.rotulo : null);
        if (modelo === null) return;
        const resto = partes[1].trim();
        const novo = resto ? `${modelo.trimEnd()} ${resto}` : modelo;
        if (novo === atual) return;
        automatica = novo;
        descricao.value = novo;
        descricao.dispatchEvent(new Event("input"));
        descricao.dispatchEvent(new Event("change"));
    };
    tipo.addEventListener("change", () => {
        const info = infoTipo(valorDoControle(tipo));
        if (!info) return;
        tipoTrocado = true;
        const veioDaDescricao = trocaPelaDescricao;
        trocaPelaDescricao = false;
        if (categoria && info.categoria && valorDoControle(categoria) !== info.categoria && typeof categoria.definir === "function") categoria.definir(info.categoria);
        // Quem troca o tipo DIGITA os dados do tipo novo: o programa nao preenche a
        // quantidade de pessoas sozinho (nem do cabecalho do dia, nem a do tipo antigo).
        // Pedido do Yan, 10/12/2026: lanche -> almoco virava "6 pessoas" sozinho.
        if (veioDaDescricao) { tipoAnterior = valorDoControle(tipo); return; } // o texto digitado fica como esta
        if (pessoas && String(valorDoControle(pessoas)).trim() !== "") {
            if (typeof pessoas.definir === "function") pessoas.definir("");
            else {
                pessoas.value = "";
                pessoas.dispatchEvent(new Event("input"));
                pessoas.dispatchEvent(new Event("change"));
            }
        }
        atualizarDescricao({ porTipo: true });
        tipoAnterior = valorDoControle(tipo);
    });
    // Descricao digitada pela pessoa ("CAFÉ DA MANHÃ - 5 PESSOAS", "hotel 2 pessoas"):
    // o Tipo e a Categoria acompanham (categoria da lista, nunca o texto digitado) e o
    // numero de pessoas escrito vai para o campo Pessoas. Pedido do Yan, 15/12/2026.
    descricao?.addEventListener("change", (e) => {
        if (!e.isTrusted) return;
        const codigo = tipoPeloTexto(descricao.value);
        const info = codigo && infoTipo(codigo);
        if (!info) return;
        if (codigo !== valorDoControle(tipo) && typeof tipo.definir === "function") {
            trocaPelaDescricao = true;
            tipo.definir(codigo);
            trocaPelaDescricao = false;
        } else if (categoria && info.categoria && valorDoControle(categoria) !== info.categoria && typeof categoria.definir === "function") {
            categoria.definir(info.categoria);
        }
        const qtd = semAcento(descricao.value).match(/(\d+)\s*(?:pessoas?|pax|p\b)/);
        if (pessoas && qtd && comModeloDePessoas(info) && String(valorDoControle(pessoas)) !== qtd[1]) {
            if (typeof pessoas.definir === "function") pessoas.definir(qtd[1]);
            else {
                pessoas.value = qtd[1];
                pessoas.dispatchEvent(new Event("input"));
                pessoas.dispatchEvent(new Event("change"));
            }
        }
    });
    for (const campo of [pessoas, litros, odometro, placa]) {
        campo?.addEventListener("input", () => atualizarDescricao());
        campo?.addEventListener("change", () => atualizarDescricao());
    }
    // Placa da frota -> Categoria do veiculo (pedido do Yan, 24/12/2026): OVN5J98 em
    // abastecimento vira "HILUX - OVN5J98"; em manutencao, a categoria de manutencao dele.
    // Aceita O/0 e I/1 trocados (JKM0I96 = JKMOI96 = JKM0196).
    const parecida = (texto) => String(texto || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/O/g, "0").replace(/I/g, "1");
    const categoriaPelaPlaca = () => {
        if (!placa || !categoria || typeof categoria.definir !== "function") return;
        const codigoTipo = valorDoControle(tipo);
        if (!["ABASTECIMENTO", "MANUTENCAO"].includes(codigoTipo)) return;
        const pl = parecida(valorDoControle(placa));
        if (pl.length !== 7) return;
        const veiculo = (estado.opcoes?.frota || []).find((v) => parecida(v.placa) === pl);
        const nome = veiculo && (codigoTipo === "MANUTENCAO" ? veiculo.manutencao : veiculo.categoria);
        if (nome && valorDoControle(categoria) !== nome) categoria.definir(nome);
    };
    placa?.addEventListener("input", categoriaPelaPlaca);
    placa?.addEventListener("change", categoriaPelaPlaca);
    tipo.addEventListener("change", categoriaPelaPlaca);
}

/** A previa acompanha a revisao: tipo mostra/esconde campos; fornecedor escolhido muda o tipo. */
function ligarCamposDependentes(campos, detalhe) {
    const entrada = (chave) => campos.querySelector(`#c-${chave}`);
    const tipo = entrada("tipo");
    const fornecedor = entrada("fornecedor");
    const pagamento = entrada("pagamento");
    const aplicar = () => {
        const atual = tipo ? valorDoControle(tipo) : detalhe.valores.tipo;
        // "Conta do PIX" so aparece com pagamento PIX.
        const ehPix = (pagamento ? valorDoControle(pagamento) : detalhe.valores.pagamento) === "PIX";
        for (const linha of campos.querySelectorAll(".campo")) {
            linha.classList.toggle("oculto", !campoCabeNoTipo(linha.dataset.chave, atual) || (linha.dataset.chave === "conta_pix" && !ehPix));
        }
    };
    tipo?.addEventListener("change", aplicar);
    preencherPeloTipo(campos, detalhe);
    pagamento?.addEventListener("change", aplicar);
    pagamento?.addEventListener("input", aplicar);
    fornecedor?.addEventListener("change", () => {
        if (!tipo || typeof tipo.definir !== "function") return;
        const novo = tipoPeloFornecedor(valorDoControle(fornecedor), valorDoControle(tipo), detalhe.campos.hora_da_nota?.valor);
        if (novo && novo !== valorDoControle(tipo)) tipo.definir(novo);
        // Fornecedor que ja diz a categoria (LAVANDERIA -> Lavanderia): pedido do Yan, 15/12/2026.
        const categoria = entrada("categoria");
        const pelo = categoriaPeloFornecedor(valorDoControle(fornecedor));
        if (pelo && categoria && typeof categoria.definir === "function" && !(estado.opcoes?.tipos_categoria_propria || []).includes(valorDoControle(tipo))
            && valorDoControle(categoria) !== pelo) categoria.definir(pelo);
    });
    aplicar();
}

function linhaCampo(campo, detalhe) {
    const valor = detalhe.valores[campo.chave];
    const origem = origemDe(detalhe.campos, campo.chave);
    const entrada = controle(campo, valor, !detalhe.editavel);
    const linha = el("div", { class: "campo", dataset: { chave: campo.chave, inicial: valorDoControle(entrada, campo) } },
        el("label", { for: `c-${campo.chave}` }, campo.rotulo),
        el("div", { class: "entrada" }, entrada,
            el("span", { class: `origem ${origem === "correcao_humana" ? "humana" : ""}` }, origem ? nomeOrigem(origem) : "sem valor"),
            blocoMotivo(campo, valor)));
    entrada.id = `c-${campo.chave}`;
    const sugestaoPagamento = detalhe.campos.pagamento?.sugestao;
    const sugestao = valor ? null
        : campo.chave === "categoria" ? detalhe.campos.categoria?.sugestao
            : campo.chave === "centro_custo" ? detalhe.campos.centro_custo?.sugestao
            : campo.chave === "placa" && detalhe.campos.abastecimento?.placa?.sugestao
                ? { nome: detalhe.campos.abastecimento.placa.sugestao.valor, origem: detalhe.campos.abastecimento.placa.sugestao.origem }
                : campo.chave === "pagamento" && sugestaoPagamento
                    ? { nome: sugestaoPagamento.rotulo, valor: sugestaoPagamento.codigo, origem: sugestaoPagamento.origem, amostras: sugestaoPagamento.amostras } : null;
    if (sugestao?.nome && detalhe.editavel) {
        const confianca = sugestao.confianca ? ` · ${Math.round(sugestao.confianca * 100)}% de confiança` : "";
        const origemSugestao = { placa_fora_da_frota: "placa fora da frota", frota_por_semelhanca: "placa parecida com a frota",
            habito_do_operador: `costume do operador em ${sugestao.amostras || "várias"} notas`,
            costume_cadastrado: "costume cadastrado do operador", despesa_administrativa: "despesa administrativa" }[sugestao.origem] || "aprendido da planilha";
        linha.querySelector(".entrada").insertBefore(el("div", { class: "sugestao" },
            `Sugestão (${origemSugestao}${confianca}): `, el("b", {}, sugestao.nome), " ",
            el("button", { type: "button", class: "secondary", onclick: () => {
                if (typeof entrada.definir === "function") { entrada.definir(sugestao.valor ?? sugestao.nome); return; }
                entrada.value = sugestao.valor ?? sugestao.nome;
                entrada.dispatchEvent(new Event("input"));
                entrada.dispatchEvent(new Event("change"));
            } }, "Usar sugestão")), linha.querySelector(".origem"));
    }
    entrada.addEventListener("input", () => linha.classList.toggle("mudou", valorDoControle(entrada, campo) !== linha.dataset.inicial));
    entrada.addEventListener("change", () => linha.classList.toggle("mudou", valorDoControle(entrada, campo) !== linha.dataset.inicial));
    return linha;
}

function valorDoControle(entrada) { return String(entrada.dataset?.valor !== undefined ? entrada.dataset.valor : entrada.value ?? "").trim(); }

function blocoLista(titulo, itens, classe) {
    if (!itens?.length) return null;
    return el("div", { class: "bloco" }, el("h3", {}, titulo), el("ul", { class: `lista-pend ${classe}` }, itens.map((texto) => el("li", {}, texto))));
}

function blocoFoto(detalhe) {
    if (!detalhe.imagem_url) {
        return el("div", { class: "foto" }, el("div", { class: "vazio" }, detalhe.midia ? "Imagem não encontrada nas pastas de dados." : "Despesa sem foto (informada só por mensagem)."));
    }
    if (detalhe.imagem_tipo === "pdf") return visualizadorDePdf(detalhe.imagem_url, `Comprovante da despesa #${detalhe.id}`, false);
    return visualizadorDeFoto(detalhe.imagem_url, `Comprovante da despesa #${detalhe.id}`, false);
}

/** Nota que veio em PDF: mostrada pelo leitor de PDF do navegador (zoom e paginas dele). */
function visualizadorDePdf(url, titulo, telaCheia) {
    const quadro = el("iframe", { src: `${url}#view=FitH`, title: titulo, class: "foto-pdf" });
    const botoes = el("div", { class: "foto-acoes" },
        el("span", { class: "etiqueta" }, "📄 PDF"),
        telaCheia
            ? el("button", { type: "button", class: "primary", onclick: fecharTelaCheia }, "Fechar (Esc)")
            : el("button", { type: "button", class: "secondary", onclick: () => abrirTelaCheia(url, titulo, true) }, "Tela cheia"),
        el("a", { class: "secondary botao-link", href: url, target: "_blank", rel: "noopener" }, "Abrir em nova aba"),
        el("span", { class: "origem" }, "Use o zoom e as páginas do próprio leitor de PDF"));
    return el("div", { class: `foto${telaCheia ? " cheia" : ""}` }, botoes, el("div", { class: "foto-area pdf" }, quadro));
}

/**
 * Foto com zoom em niveis (botoes, Ctrl+roda do mouse), arrastar para mover,
 * girar e tela cheia — para ler a nota inteira sem cortar.
 */
function visualizadorDeFoto(url, alt, telaCheia) {
    let zoom = 1;
    const img = el("img", { src: url, alt, draggable: "false" });
    const area = el("div", { class: "foto-area" }, img);
    const rotulo = el("span", { class: "foto-zoom" }, "100%");
    const aplicar = () => {
        img.style.width = `${zoom * 100}%`;
        img.style.transform = estado.giro ? `rotate(${estado.giro}deg)` : "";
        rotulo.textContent = `${Math.round(zoom * 100)}%`;
    };
    const mudarZoom = (fator) => { zoom = Math.min(6, Math.max(0.5, zoom * fator)); aplicar(); };
    area.addEventListener("wheel", (evento) => {
        if (!evento.ctrlKey) return;
        evento.preventDefault();
        mudarZoom(evento.deltaY < 0 ? 1.2 : 1 / 1.2);
    }, { passive: false });
    // Arrastar com o mouse para andar pela nota ampliada.
    let arrasto = null;
    area.addEventListener("mousedown", (evento) => { arrasto = { x: evento.clientX, y: evento.clientY, esquerda: area.scrollLeft, topo: area.scrollTop }; area.classList.add("arrastando"); });
    window.addEventListener("mouseup", () => { arrasto = null; area.classList.remove("arrastando"); });
    area.addEventListener("mousemove", (evento) => {
        if (!arrasto) return;
        area.scrollLeft = arrasto.esquerda - (evento.clientX - arrasto.x);
        area.scrollTop = arrasto.topo - (evento.clientY - arrasto.y);
    });
    img.addEventListener("dblclick", () => mudarZoom(zoom >= 2 ? 1 / zoom : 2));
    const botoes = el("div", { class: "foto-acoes" },
        el("button", { type: "button", class: "secondary", title: "Diminuir", onclick: () => mudarZoom(1 / 1.25) }, "−"),
        rotulo,
        el("button", { type: "button", class: "secondary", title: "Aumentar", onclick: () => mudarZoom(1.25) }, "+"),
        el("button", { type: "button", class: "secondary", onclick: () => { zoom = 1; aplicar(); } }, "Ajustar"),
        el("button", { type: "button", class: "secondary", onclick: () => { estado.giro = (estado.giro + 90) % 360; aplicar(); } }, "Girar"),
        telaCheia
            ? el("button", { type: "button", class: "primary", onclick: fecharTelaCheia }, "Fechar (Esc)")
            : el("button", { type: "button", class: "secondary", onclick: () => abrirTelaCheia(url, alt) }, "Tela cheia"),
        el("span", { class: "origem" }, "Ctrl + roda do mouse dá zoom · arraste para mover · duplo clique amplia"));
    aplicar();
    return el("div", { class: `foto${telaCheia ? " cheia" : ""}` }, botoes, area);
}

function abrirTelaCheia(url, alt, pdf = false) {
    fecharTelaCheia();
    const camada = el("div", { class: "tela-cheia", id: "telaCheia", role: "dialog", "aria-label": "Foto em tela cheia" }, pdf ? visualizadorDePdf(url, alt, true) : visualizadorDeFoto(url, alt, true));
    camada.addEventListener("click", (evento) => { if (evento.target === camada) fecharTelaCheia(); });
    document.body.append(camada);
}

function fecharTelaCheia() { document.querySelector("#telaCheia")?.remove(); }
document.addEventListener("keydown", (evento) => { if (evento.key === "Escape") fecharTelaCheia(); });

function blocoLeitura(detalhe) {
    if (!detalhe.documento) return null;
    const leitura = detalhe.documento.leitura;
    const linhas = [["Fornecedor", leitura.fornecedor], ["CNPJ", leitura.cnpj], ["Data", dataBr(leitura.data)], ["Hora", leitura.hora],
        ["Valor", leitura.valor != null ? moeda(leitura.valor) : null], ["Confiança", leitura.confianca != null ? `${Math.round(leitura.confianca * 100)}%` : null],
        ["Placa", leitura.placa], ["Litros", leitura.litragem], ["Hodômetro", leitura.odometro != null && leitura.odometro !== "" ? Number(leitura.odometro).toLocaleString("pt-BR") : leitura.odometro], ["Pagamento no cupom", leitura.forma_pagamento], ["Produto", leitura.produto_principal]]
        .filter(([, valor]) => valor !== null && valor !== undefined && valor !== "" && valor !== "—");
    return el("div", { class: "bloco" },
        el("h3", {}, `O que o OCR leu${detalhe.documento.indice ? ` (comprovante ${detalhe.documento.indice + 1} da foto)` : ""}`),
        el("table", { class: "tabela-leitura" }, el("tbody", {}, linhas.map(([rotulo, valor]) => el("tr", {}, el("td", {}, rotulo), el("td", {}, String(valor)))))),
        detalhe.documento.texto ? el("details", { class: "leitura" }, el("summary", {}, "Texto completo lido"), el("pre", {}, detalhe.documento.texto)) : null);
}

function blocoMensagem(detalhe) {
    const msg = detalhe.mensagem;
    const partes = [];
    if (msg?.texto) partes.push(el("div", { class: "mensagem" }, msg.texto));
    if (detalhe.lote) {
        const lote = detalhe.lote;
        const resumo = [lote.data_declarada && `data ${dataBr(lote.data_declarada)}`, lote.projeto_texto && `projeto "${lote.projeto_texto}"`, lote.cartao && `cartão ${lote.cartao}`].filter(Boolean).join(" · ");
        if (resumo) partes.push(el("p", { class: "origem" }, `Cabeçalho do dia: ${resumo}`));
    }
    return el("div", { class: "bloco" }, el("h3", {}, `Mensagem${msg?.remetente_nome ? ` de ${msg.remetente_nome}` : ""}${msg?.enviada_em ? ` · ${dataHora(msg.enviada_em)}` : ""}`),
        partes.length ? partes : el("p", { class: "origem" }, "Sem legenda."));
}

/**
 * Nota antiga misturada com as novas: "🧠 Mandar para Treino IA" tira da esteira
 * (fica so para treinar a IA, nunca vai ao Conta Azul). No Treino IA: "Voltar
 * para a esteira" (menos as do historico importado, que so existem para treino).
 */
function botaoTreinoIa(detalhe) {
    if (detalhe.do_historico) return null;
    const mover = (ativo) => executar(async () => {
        await api(`/despesas/${detalhe.id}/treino-ia`, { ativo, autor: revisor() });
        estado.selecionada = null;
        await carregarLista();
    }, ativo ? `Nota #${detalhe.id} mandada para o Treino IA (fora da esteira; não vai para o Conta Azul).` : `Nota #${detalhe.id} voltou para a esteira.`);
    return detalhe.treino_ia
        ? el("button", { type: "button", class: "secondary", title: "Volta esta nota para a esteira normal (Para revisar → Prontas para enviar → Enviadas).", onclick: () => mover(false) }, "↩ Voltar para a esteira")
        : el("button", { type: "button", class: "secondary", title: "Nota antiga misturada com as novas: sai da esteira e vai para a aba Treino IA. Lá ela ainda pode ser revisada e aprovada para treinar a IA, mas nunca é enviada ao Conta Azul.",
            onclick: () => mover(true) }, "🧠 Mandar para Treino IA");
}

/** A nota ja virou (ou pode ter virado) lancamento no Conta Azul oficial? */
function lancadaNaOficial(detalhe) {
    return (detalhe.envios || []).some((e) => e.conta === "oficial" && ["ENVIADO", "ENVIADO_INCOMPLETO", "INCERTO", "EM_ANDAMENTO"].includes(e.status));
}

function desenharDetalhe() {
    const detalhe = estado.detalhe;
    const [nomeEstado, classeEstado] = NOMES_ESTADO[detalhe.estado] || [detalhe.estado, ""];
    // "Editar" numa nota aprovada (ainda nao lancada na oficial): campos abertos ali mesmo.
    const editandoAprovada = detalhe.estado === "APROVADO" && estado.editandoAprovada === detalhe.id && !lancadaNaOficial(detalhe);
    const vista = editandoAprovada ? { ...detalhe, editavel: true } : detalhe;
    const campos = el("div", { class: "campos" }, estado.opcoes.campos.map((campo) => linhaCampo(campo, vista)));
    ligarCamposDependentes(campos, vista);
    const acoes = el("div", { class: "acoes" });
    if (editandoAprovada) {
        acoes.append(
            el("button", { type: "button", class: "primary", title: "Salva a correção (a nota continua aprovada) e já envia esta nota ao Conta Azul, na conta escolhida no topo.",
                onclick: () => executar(() => salvarAprovada(campos, true)) }, "💾 Salvar e enviar ao Conta Azul"),
            el("button", { type: "button", class: "secondary", onclick: () => executar(() => salvarAprovada(campos, false), "Correção salva. A nota continua aprovada.") }, "Só salvar"),
            el("button", { type: "button", class: "ghost", onclick: () => { estado.editandoAprovada = null; desenharDetalhe(); } }, "Cancelar"));
    } else if (detalhe.editavel) {
        acoes.append(
            el("button", { type: "button", class: "secondary", onclick: () => executar(() => salvar(campos), "Correções e comentário salvos.") }, "Salvar correções"),
            el("button", { type: "button", class: "primary", onclick: () => executar(() => aprovar(campos), "Aprovada. Virou exemplo de treino.") }, "Salvar e aprovar"),
            botaoTreinoIa(detalhe),
            marcadorNaoUsar(),
            detalhe.correcoes.length ? null : el("button", { type: "button", class: "ghost", title: "Gera a prévia de novo com os cadastros atuais (sem chamar o OCR)", onclick: () => executar(regenerar, "Prévia gerada de novo.") }, "Regerar prévia"));
    } else if (lancadaNaOficial(detalhe)) {
        // Ja virou lancamento no Conta Azul oficial: reabrir ou descartar aqui nao muda nada la.
        acoes.append(el("p", { class: "origem" }, "🔒 Já lançada no Conta Azul OFICIAL. Para corrigir ou excluir, faça direto no Conta Azul (mudar aqui não muda lá)."));
    } else {
        acoes.append(el("button", { type: "button", class: "secondary",
            title: detalhe.estado === "APROVADO" ? "Aprovou por engano? Volta para \"Para revisar\" (ainda não foi enviada ao Conta Azul oficial)." : null,
            onclick: () => executar(reabrir, "Voltou para revisão.") },
        detalhe.estado === "BLOQUEADO_DUPLICADO" ? "Não é duplicata: revisar" : detalhe.estado === "APROVADO" ? "↩ Voltar para revisão" : "Reabrir"));
        if (detalhe.estado === "APROVADO") {
            acoes.prepend(el("button", { type: "button", class: "primary", title: "Corrige um detalhe aqui mesmo, sem voltar para \"Para revisar\". Depois é só salvar e enviar.",
                onclick: () => { estado.editandoAprovada = detalhe.id; desenharDetalhe(); } }, "✏️ Editar"));
            acoes.append(botaoTreinoIa(detalhe));
        }
    }
    if (detalhe.estado !== "DESCARTADO") {
        acoes.append(el("button", { type: "button", class: "secondary",
            title: "Cria uma cópia desta nota (mesma foto e dados) em \"Para revisar\". Ex.: comprovante com 2 pedágios iguais. Depois é só conferir o valor da cópia.",
            onclick: () => executar(() => duplicarNota()) }, "⧉ Duplicar nota"));
    }
    if (detalhe.estado !== "DESCARTADO" && !lancadaNaOficial(detalhe)) {
        const motivo = el("input", { placeholder: "Motivo do descarte (ex.: não é despesa)", maxlength: 200 });
        acoes.append(el("div", { class: "descarte" }, motivo,
            el("button", { type: "button", class: "danger ghost", onclick: () => executar(() => descartar(motivo.value), "Descartada.") }, "Descartar")));
    }

    // Comentario livre para a IA aprender (nao vai para o Conta Azul), com prints opcionais
    // (ex.: a conversa onde o revisor explicou o caso pro operador).
    const comentario = el("textarea", { id: "comentarioIa", rows: 3, maxlength: 2000,
        placeholder: "Ex.: foto com duas notas — separar uma despesa para cada nota. / O operador pagou do bolso. / A placa está no canto do cupom." });
    comentario.value = detalhe.comentario_ia || "";
    estado.comentarioAnexos = (detalhe.comentario_ia_anexos || []).map((a) => ({ ...a, tipo: "existente" }));
    const caixaAnexos = el("div", { class: "coment-anexos" });
    const desenharAnexos = () => trocarFilhos(caixaAnexos, estado.comentarioAnexos.map((a, i) => {
        const url = a.tipo === "existente" ? `/api/central/assistente/anexos/despesa-${estado.selecionada}/${encodeURIComponent(a.arquivo)}` : a.previewUrl;
        const miniatura = a.classe === "imagem" && url ? el("img", { src: url, alt: a.nome }) : el("span", { class: "coment-chip-icone" }, a.classe === "pdf" ? "📄" : "📎");
        return el("span", { class: "coment-chip", title: a.nome },
            miniatura, el("small", { class: "coment-chip-nome" }, a.nome),
            el("button", { type: "button", class: "coment-chip-x", title: "Remover", onclick: () => { estado.comentarioAnexos.splice(i, 1); desenharAnexos(); } }, "✕"));
    }));
    desenharAnexos();
    const arquivoInput = el("input", { type: "file", accept: "image/*,.pdf", multiple: true, hidden: true, onchange: async (e) => {
        for (const file of [...e.target.files]) {
            const classe = file.type.startsWith("image/") ? "imagem" : (file.type === "application/pdf" ? "pdf" : null);
            if (!classe) { avisar(`"${file.name}": mande print (imagem) ou PDF.`); continue; }
            try {
                const dados = await arquivoParaBase64(file);
                estado.comentarioAnexos.push({ tipo: "novo", nome: file.name, classe, tamanho: file.size, mime: file.type, dados, previewUrl: classe === "imagem" ? URL.createObjectURL(file) : null });
            } catch (erro) { avisar(erro.message); }
        }
        e.target.value = "";
        desenharAnexos();
    } });
    comentario.addEventListener("paste", async (e) => {
        // Print colado (Win+Shift+S, Snipping Tool etc.): no Chrome/Edge o arquivo vem em
        // clipboardData.files OU em clipboardData.items (dataTransfer.items), conforme a origem —
        // mas quando os dois trazem a mesma imagem, cada API devolve um objeto File diferente pra
        // ela, então nao da pra comparar por identidade; por isso usa files quando tem, e so cai
        // pra items quando files vier vazio (bug: colava a mesma imagem 2x).
        const dosFiles = [...(e.clipboardData?.files || [])];
        const arquivos = (dosFiles.length ? dosFiles
            : [...(e.clipboardData?.items || [])].filter((item) => item.kind === "file").map((item) => item.getAsFile()).filter(Boolean))
            .filter((f) => f && f.type.startsWith("image/"));
        if (!arquivos.length) return;
        e.preventDefault();
        for (const file of arquivos) {
            const dados = await arquivoParaBase64(file);
            estado.comentarioAnexos.push({ tipo: "novo", nome: file.name || `print-${Date.now()}.png`, classe: "imagem", tamanho: file.size, mime: file.type || "image/png", dados, previewUrl: URL.createObjectURL(file) });
        }
        desenharAnexos();
        avisar(`${arquivos.length} print(s) colado(s). Clique em "Salvar comentário" para gravar.`, "ok");
    });
    const blocoComentario = el("div", { class: "bloco comentario-ia" },
        el("h3", {}, "Comentário para a IA aprender"),
        el("p", { class: "origem" }, "Explique o caso com suas palavras e, se quiser, anexe um print (ex.: a conversa onde você explicou pro operador). Cole com Ctrl+V ou use o clipe. Não vai para o Conta Azul: fica no exemplo de treino e na lista da aba Treino.",
            detalhe.comentario_ia_por ? ` Último: ${detalhe.comentario_ia_por}, ${dataHora(detalhe.comentario_ia_em)}.` : ""),
        comentario, caixaAnexos,
        el("div", { class: "acoes" },
            arquivoInput,
            el("button", { type: "button", class: "ghost", title: "Anexar print ou PDF", onclick: () => arquivoInput.click() }, "📎 Anexar print"),
            el("button", { type: "button", class: "secondary", onclick: () => executar(async () => {
                const novos = estado.comentarioAnexos.filter((a) => a.tipo === "novo").map((a) => ({ nome: a.nome, tipo: a.mime, dados: a.dados }));
                const manter = estado.comentarioAnexos.filter((a) => a.tipo === "existente").map((a) => a.arquivo);
                await api(`/despesas/${estado.selecionada}/comentario`, { texto: comentario.value, autor: revisor(), anexos_novos: novos, anexos_manter: manter });
                await recarregar();
            }, "Comentário salvo.") }, "Salvar comentário")));

    const historico = el("details", { class: "leitura" }, el("summary", {}, `Histórico (${detalhe.historico.length}) e correções (${detalhe.correcoes.length})`),
        el("ul", { class: "historico" },
            detalhe.historico.map((h) => el("li", {}, `${dataHora(h.em)} · ${h.de || "—"} → ${h.para}${h.motivo ? ` (${h.motivo})` : ""}`)),
            detalhe.correcoes.map((c) => el("li", {}, `${dataHora(c.em)} · ${c.autor} corrigiu ${c.campo}: ${JSON.stringify(c.valor_anterior)} → ${JSON.stringify(c.valor_novo)} [${MOTIVOS[c.tipo_erro] || c.tipo_erro}]${c.observacao ? ` — "${c.observacao}"` : ""}`))));

    const irmas = detalhe.outras_da_mesma_foto.length
        ? el("p", { class: "origem" }, "Outros comprovantes nesta mesma foto: ", detalhe.outras_da_mesma_foto.map((d) => el("a", { href: "#", onclick: (e) => { e.preventDefault(); selecionar(d.id); } }, `#${d.id} `)))
        : null;
    const duplicada = detalhe.duplicada_de ? el("p", { class: "origem" }, "Parecida com ", el("a", { href: "#", onclick: (e) => { e.preventDefault(); selecionar(detalhe.duplicada_de); } }, `#${detalhe.duplicada_de}`)) : null;

    $("#detalhe").replaceChildren(
        el("div", { class: "detalhe-topo" },
            el("h2", {}, `Despesa #${detalhe.id}`),
            el("span", { class: `etiqueta ${classeEstado}` }, nomeEstado)),
        el("div", { class: "corpo" },
            blocoFoto(detalhe),
            el("div", {},
                blocoDono(detalhe),
                blocoLista("Pendências", detalhe.pendencias, "pend"),
                blocoLista("Avisos", detalhe.avisos, "avi"),
                irmas, duplicada,
                el("div", { class: "bloco" }, el("h3", {}, "Prévia"), campos),
                acoes,
                blocoEnvioContaAzul(detalhe),
                blocoComentario,
                blocoMensagem(detalhe),
                blocoLeitura(detalhe),
                historico)));
}

/**
 * De quem e a nota. "Nao identificado": caixa em destaque para escolher a pessoa.
 * Identificada: linha discreta com "Trocar" (ex.: nota mandada pela pessoa errada).
 * A nota passa a ser da pessoa em tudo: aba, pasta do Drive, regras dela.
 */
function blocoDono(detalhe) {
    if (detalhe.estado === "DESCARTADO") return null;
    const lancada = lancadaNaOficial(detalhe);
    const pessoas = estado.opcoes.pessoas || [];
    const nomeAtual = pessoas.find((p) => p.id === detalhe.operador)?.nome || null;
    const semDono = !nomeAtual;
    const caixa = el("div", { class: `bloco dono${semDono ? " sem-dono" : ""}` });
    const abrirEscolha = () => {
        const escolha = el("select", { "aria-label": "Pessoa" }, el("option", { value: "" }, "Quem mandou esta nota?"),
            pessoas.filter((p) => p.id !== detalhe.operador).map((p) => el("option", { value: p.id }, p.nome)));
        const todas = detalhe.numero_whatsapp
            ? el("label", { class: "dono-todas", title: "Vincula o número do WhatsApp a essa pessoa: as outras notas desse número e as próximas fotos dele também vão para ela." },
                el("input", { type: "checkbox", ...(semDono ? { checked: true } : {}) }), " Todas as notas deste número (e as próximas)")
            : null;
        const atribuir = el("button", { type: "button", class: "primary", onclick: () => executar(async () => {
            if (!escolha.value) throw new Error("Escolha a pessoa.");
            const nome = escolha.selectedOptions[0].textContent;
            const r = await api(`/despesas/${detalhe.id}/atribuir`, { pessoa_id: escolha.value, autor: revisor(), todas_do_numero: Boolean(todas?.querySelector("input").checked) });
            await recarregar();
            avisar(r.numero_vinculado
                ? `Número vinculado a ${nome}: esta e as outras notas dele foram para a aba de ${nome} (${r.regeradas} prévia(s) refeita(s)). As próximas já chegam no nome certo.`
                : `Nota${r.notas > 1 ? `s desta foto (${r.notas})` : ""} atribuída${r.notas > 1 ? "s" : ""} a ${nome}: aba, pasta do Drive e regras de ${nome}.`, "ok");
        }) }, "Atribuir");
        caixa.replaceChildren(
            el("h3", {}, semDono ? "👤 De quem é esta nota?" : `👤 Trocar de quem é (hoje: ${nomeAtual})`),
            el("p", { class: "origem" }, semDono
                ? "Chegou como \"Não identificado\". Escolha quem mandou: a nota vai para a aba dela, para a pasta dela no Drive e usa as regras dela."
                : "A nota (e as outras da mesma foto) vai para a aba da pessoa escolhida, para a pasta dela no Drive e usa as regras dela."),
            lancada ? el("p", { class: "origem" }, "🔒 Já lançada no Conta Azul oficial: lá nada muda. Aqui muda a aba e a foto passa para a pasta da pessoa no Drive (em até 10 min).") : null,
            el("div", { class: "dono-linha" }, escolha, atribuir, semDono ? null : el("button", { type: "button", class: "ghost", onclick: () => desenhar() }, "Cancelar")),
            todas);
    };
    const desenhar = () => {
        if (semDono) { abrirEscolha(); return; }
        caixa.replaceChildren(el("p", { class: "dono-resumo" }, "👤 De: ", el("b", {}, nomeAtual), " ",
            el("button", { type: "button", class: "ghost pequeno", title: "Mandou pela pessoa errada? Passa a nota para outra pessoa.", onclick: abrirEscolha }, "Trocar")));
    };
    desenhar();
    return caixa;
}

// ---------------------------------------------------------------------------
// Acoes
// ---------------------------------------------------------------------------

function alteracoesDe(campos) {
    return [...campos.querySelectorAll(".campo.mudou")].map((linha) => ({
        campo: linha.dataset.chave,
        valor: valorDoControle(linha.querySelector(`#c-${CSS.escape(linha.dataset.chave)}`)),
        tipo_erro: linha.querySelector(".motivo-erro")?.value,
        observacao: linha.querySelector(".explicacao-erro")?.value.trim() || undefined,
    }));
}

/** Comentario (e prints anexados) para a IA escrito e ainda nao salvo: vai junto com Salvar correcoes e Aprovar. */
async function salvarComentarioPendente(autor) {
    const comentario = document.querySelector("#comentarioIa");
    if (!comentario) return false;
    const textoMudou = comentario.value.trim() !== (estado.detalhe.comentario_ia || "").trim();
    const anexosExistentesOriginais = (estado.detalhe.comentario_ia_anexos || []).map((a) => a.arquivo);
    const anexosAtuais = estado.comentarioAnexos.filter((a) => a.tipo === "existente").map((a) => a.arquivo);
    const temNovos = estado.comentarioAnexos.some((a) => a.tipo === "novo");
    const anexosMudaram = temNovos || anexosAtuais.length !== anexosExistentesOriginais.length
        || anexosAtuais.some((arquivo) => !anexosExistentesOriginais.includes(arquivo));
    if (!textoMudou && !anexosMudaram) return false;
    const novos = estado.comentarioAnexos.filter((a) => a.tipo === "novo").map((a) => ({ nome: a.nome, tipo: a.mime, dados: a.dados }));
    await api(`/despesas/${estado.selecionada}/comentario`, { texto: comentario.value, autor, anexos_novos: novos, anexos_manter: anexosAtuais });
    return true;
}

async function salvar(campos) {
    const autor = revisor();
    const alteracoes = alteracoesDe(campos);
    const comentou = await salvarComentarioPendente(autor);
    if (!alteracoes.length && !comentou) throw new Error("Nenhum campo foi alterado e não há comentário novo para a IA.");
    if (alteracoes.length) await api(`/despesas/${estado.selecionada}/corrigir`, { alteracoes, autor });
    await recarregar();
}

/** Botao "Editar" de nota aprovada: corrige (continua aprovada) e, se pedido, envia so ela ao Conta Azul. */
async function salvarAprovada(campos, enviar) {
    const autor = revisor();
    const id = estado.selecionada;
    await salvarComentarioPendente(autor);
    const alteracoes = alteracoesDe(campos);
    if (alteracoes.length) await api(`/despesas/${id}/corrigir-aprovada`, { alteracoes, autor });
    else if (!enviar) throw new Error("Nenhum campo foi alterado.");
    estado.editandoAprovada = null;
    await recarregar();
    if (enviar) await abrirEnvio({ ids: [id] });
}

/** "Centro e pagamento nao sao reais" (notas antigas de teste): esses dois campos ficam fora do treino. */
function marcadorNaoUsar() {
    let marcado = false;
    try { marcado = localStorage.getItem("vmac-nao-usar-centro-pagamento") === "1"; } catch (_) { /* sem armazenamento */ }
    const caixa = el("input", { type: "checkbox", id: "naoUsarCentroPagamento", checked: marcado });
    caixa.addEventListener("change", () => { try { localStorage.setItem("vmac-nao-usar-centro-pagamento", caixa.checked ? "1" : "0"); } catch (_) { /* ignora */ } });
    return el("label", { class: "nao-usar", title: "Use em notas antigas/de teste em que o centro de custo e o cartão foram preenchidos sem certeza" },
        caixa, " Centro de custo e pagamento não são reais (não usar no treino)");
}

async function aprovar(campos) {
    const autor = revisor();
    await salvarComentarioPendente(autor);
    const alteracoes = alteracoesDe(campos);
    if (alteracoes.length) await api(`/despesas/${estado.selecionada}/corrigir`, { alteracoes, autor });
    const naoUsar = document.querySelector("#naoUsarCentroPagamento")?.checked ? ["centro_custo", "pagamento"] : [];
    await api(`/despesas/${estado.selecionada}/aprovar`, { autor, nao_usar_no_treino: naoUsar });
    estado.selecionada = null;
    await recarregar();
}

/** Botao "Aprovar as N desta lista": salva a nota aberta (se mudou algo) e aprova todas as da lista. */
async function aprovarDaLista(ids, filtro, botao) {
    const autor = revisor();
    const itens = (estado.itensVisiveis || []).filter((item) => ids.includes(item.id));
    const total = itens.reduce((soma, item) => soma + (Number(item.valor) || 0), 0);
    if (!confirm(`Aprovar ${ids.length} nota(s) ${filtro}, total ${moeda(total)}?\n\nA nota aberta tem as alterações salvas antes. Nota faltando campo obrigatório não é aprovada e continua na lista.`)) return;
    if (botao) botao.disabled = true;
    try {
        // Nota aberta com campo mudado ou comentario novo: salva antes, para nao aprovar sem a correcao.
        const campos = document.querySelector(".campos");
        if (estado.selecionada != null && ids.includes(estado.selecionada) && estado.detalhe?.editavel && campos) {
            await salvarComentarioPendente(autor);
            const alteracoes = alteracoesDe(campos);
            if (alteracoes.length) await api(`/despesas/${estado.selecionada}/corrigir`, { alteracoes, autor });
        }
        const r = await api("/despesas/aprovar-varias", { ids, autor });
        estado.selecionada = null;
        await recarregar();
        if (r.falhas.length) {
            avisar(`${r.aprovadas.length} aprovada(s). ${r.falhas.length} não: ${r.falhas.slice(0, 4).map((f) => `#${f.id} ${f.erro}`).join(" · ")}${r.falhas.length > 4 ? " …" : ""}`);
        } else avisar(`${r.aprovadas.length} nota(s) aprovada(s). Viraram exemplo de treino.`, "ok");
    } finally { if (botao) botao.disabled = false; }
}

/** Duplica a nota aberta e abre a copia (em "Para revisar"). */
async function duplicarNota() {
    const original = estado.selecionada;
    if (!confirm(`Criar uma cópia da nota #${original} (mesma foto e mesmos dados) em "Para revisar"?`)) return;
    const autor = revisor();
    // Correcao ainda nao salva na nota aberta vai junto para a copia.
    const campos = document.querySelector(".campos");
    if (estado.detalhe?.editavel && campos) {
        const alteracoes = alteracoesDe(campos);
        if (alteracoes.length) await api(`/despesas/${original}/corrigir`, { alteracoes, autor });
    }
    const copia = await api(`/despesas/${original}/duplicar`, { autor });
    if (estado.aba !== "revisar") await trocarAba("revisar");
    else await recarregar();
    await selecionar(copia.id);
    avisar(`Cópia criada: nota #${copia.id} (de #${original}), em "Para revisar". Confira o valor dela.`, "ok");
}

async function descartar(motivo) {
    await api(`/despesas/${estado.selecionada}/descartar`, { motivo, autor: revisor() });
    estado.selecionada = null;
    await recarregar();
}

async function reabrir() {
    await api(`/despesas/${estado.selecionada}/reabrir`, { motivo: estado.detalhe.estado === "BLOQUEADO_DUPLICADO" ? "não é duplicata" : "reaberta na Central", autor: revisor() });
    await recarregar();
}

async function regenerar() {
    await api(`/despesas/${estado.selecionada}/regenerar`, {});
    await recarregar();
}

async function recarregar() {
    await carregarRemetentes();
    await carregarLista();
    if (estado.selecionada != null) await selecionar(estado.selecionada);
}

// ---------------------------------------------------------------------------
// Remetentes nao vinculados
// ---------------------------------------------------------------------------

async function carregarRemetentes() {
    const caixa = $("#remetentes");
    const lista = await api("/remetentes");
    if (!lista.length) { caixa.classList.add("oculto"); return; }
    caixa.classList.remove("oculto");
    const buscar = el("button", { type: "button", class: "secondary", title: "Pergunta ao WhatsApp o telefone de cada número e procura no cadastro de pessoas",
        onclick: () => executar(async () => {
            const r = await api("/remetentes/identificar", {});
            await recarregar();
            const nomes = r.vinculados.map((item) => `${item.pessoa} (${item.notas} nota(s))`).join(", ");
            avisar(r.vinculados.length ? `Reconhecidos: ${nomes}.`
                : `Nenhum reconhecido: ${r.sem_telefone} sem telefone disponível no WhatsApp, ${r.fora_do_cadastro} com telefone fora do cadastro de pessoas.`, r.vinculados.length ? "ok" : "erro");
        }) }, "Buscar nos contatos do WhatsApp");
    caixa.replaceChildren(el("b", {}, "Remetentes ainda não reconhecidos."), " Diga quem é cada um, ou ", buscar,
        ". As prévias deles são refeitas e as próximas fotos já chegam com o nome certo.",
        ...lista.map((remetente) => {
            const escolha = el("select", {}, el("option", { value: "" }, "Quem é?"), estado.opcoes.pessoas.map((pessoa) => el("option", { value: pessoa.id }, pessoa.nome)));
            return el("div", { class: "linha" },
                el("code", {}, remetente.conta_conectada ? "Você (número conectado ao programa)" : remetente.nome || remetente.remetente_id), `${remetente.despesas} despesa(s)`, escolha,
                el("button", { type: "button", class: "secondary", onclick: () => executar(async () => {
                    if (!escolha.value) throw new Error("Escolha a pessoa.");
                    const { regeradas } = await api("/remetentes", { whatsapp_id: remetente.remetente_id, pessoa_id: escolha.value });
                    await recarregar();
                    avisar(`Vinculado. ${regeradas} prévia(s) refeita(s).`, "ok");
                }) }, "Vincular"),
                el("button", { type: "button", class: "secondary", title: "Some deste aviso; as notas dele continuam na Central",
                    onclick: () => executar(async () => {
                        if (!confirm(`${remetente.nome || remetente.remetente_id} não trabalha mais aqui? Ele some deste aviso (as notas continuam).`)) return;
                        await api("/remetentes/ignorar", { whatsapp_id: remetente.remetente_id, nome: remetente.nome || null });
                        await recarregar();
                    }) }, "Não trabalha mais aqui"));
        }));
}

// ---------------------------------------------------------------------------
// Treino
// ---------------------------------------------------------------------------

function mostrarContagem(contagem) {
    for (const [aba, total] of Object.entries(contagem)) {
        const alvo = document.querySelector(`[data-n="${aba}"]`);
        if (!alvo) continue;
        alvo.textContent = total;
        // Envio com problema fica vermelho enquanto tiver alguma nota la.
        if (aba === "problema") alvo.classList.toggle("alerta", total > 0);
    }
}

async function carregarTreino() {
    const [m, { contagem }, comentarios] = await Promise.all([api("/metricas"), api("/despesas?aba=revisar"), api("/comentarios-ia")]);
    mostrarContagem(contagem);
    const pct = (valor) => (valor == null ? "—" : `${Math.round(valor * 100)}%`);
    const linhas = Object.values(m.por_campo).sort((a, b) => (a.acuracia ?? 1) - (b.acuracia ?? 1));
    const blocoComentarios = el("div", { class: "bloco" }, el("h3", {}, `Comentários para a IA (${comentarios.length})`),
        comentarios.length ? el("ul", { class: "historico" }, comentarios.map((c) => el("li", {},
            el("a", { href: "#", onclick: (e) => { e.preventDefault(); estado.selecionada = c.id; trocarAba(c.estado === "APROVADO" ? "aprovadas" : "revisar").then(() => selecionar(c.id)); } }, `#${c.id}`),
            ` · ${c.tipo || "—"} · ${c.por}, ${dataHora(c.em)}: `, c.comentario,
            c.comentario_ia_anexos?.length ? ` 📎${c.comentario_ia_anexos.length}` : "")))
            : el("p", { class: "origem" }, "Nenhum ainda. Use o campo \"Comentário para a IA aprender\" em qualquer nota para explicar um caso especial."));
    $("#areaTreino").replaceChildren(
        blocoMaturidade(m.maturidade, pct),
        blocoComentarios,
        el("h3", { class: "titulo-historico" }, "Histórico das revisões (prévias como a IA gerou na época)"),
        el("div", { class: "cartoes-metricas" },
            el("article", {}, el("span", {}, "Exemplos validados"), el("strong", {}, m.exemplos_treino)),
            el("article", {}, el("span", {}, "Aprovadas sem nenhuma correção"), el("strong", {}, m.aprovadas ? pct(m.aprovadas_sem_correcao / m.aprovadas) : "—")),
            el("article", {}, el("span", {}, "Correções de leitura"), el("strong", {}, m.correcoes_por_tipo.LEITURA || 0)),
            el("article", {}, el("span", {}, "Correções de classificação"), el("strong", {}, m.correcoes_por_tipo.CLASSIFICACAO || 0)),
            el("article", {}, el("span", {}, "Faltou informação (não é erro da IA)"), el("strong", {}, m.correcoes_por_tipo.NAO_INFORMADO || 0)),
            m.azure ? el("article", {}, el("span", {}, `Azure em ${m.azure.mes} (plano gratuito)`),
                el("strong", {}, m.azure.limite ? `${m.azure.paginas} / ${m.azure.limite}` : m.azure.paginas),
                el("span", {}, m.azure.disponivel ? "páginas lidas no mês" : "limite atingido: fotos esperando o próximo mês")) : null),
        m.aprovadas
            ? el("div", { class: "rolagem" }, el("table", { class: "tabela-metricas" },
                el("thead", {}, el("tr", {}, ["Campo", "Avaliados", "IA acertou", "Acerto", "Erro de leitura", "Erro de classificação", "Não informado", "Outro", "IA deixou vazio"].map((t) => el("th", {}, t)))),
                el("tbody", {}, linhas.map((item) => el("tr", {},
                    el("td", {}, item.rotulo), el("td", {}, item.avaliados), el("td", {}, item.acertos),
                    el("td", {}, pct(item.acuracia), el("span", { class: "barra" }, el("i", { style: `width:${Math.round((item.acuracia || 0) * 100)}%` }))),
                    el("td", {}, item.erros_leitura), el("td", {}, item.erros_classificacao), el("td", {}, item.nao_informado ?? 0), el("td", {}, item.outros ?? 0), el("td", {}, item.ia_vazia))))))
            : el("div", { class: "vazio" }, "Ainda não há despesas aprovadas. As métricas aparecem conforme você aprova as prévias."),
        el("p", { class: "origem" }, "Esta parte compara a prévia que a IA gerou NA ÉPOCA com o que foi aprovado; erros já corrigidos nas versões novas continuam contando aqui. A maturidade (acima) mede a versão atual. Só entram despesas aprovadas; reaberta ou descartada sai do treino."),
        blocoPorOperador(m.por_operador, pct),
        blocoPlanilha(m.planilha, pct));
}

/**
 * Uma linha por operador: notas enviadas, onde estao, acerto da IA nas
 * aprovadas e o que FALTOU informar (para orientar quem precisa).
 */
const STATUS_CAMPO = { MADURO: ["maduro", "okk"], QUASE: ["quase", "pend"], APRENDENDO: ["aprendendo", "mau"], POUCOS_DADOS: ["poucos dados", ""] };

/**
 * Maturidade da IA: estagio atual, notas inteiras certas com o minimo
 * garantido (intervalo de confianca) e a situacao de cada campo.
 */
function blocoMaturidade(mat, pct) {
    if (!mat) return el("div", { class: "vazio" }, "Maturidade ainda não medida (rode o treino: atalho 14 ou npm run central:medir).");
    const ni = mat.notas_inteiras;
    return el("div", { class: "bloco maturidade" },
        el("h3", {}, "Maturidade da IA"),
        el("div", { class: "cartoes-metricas" },
            el("article", {}, el("span", {}, "Estágio"), el("strong", {}, mat.rotulo), el("span", {}, mat.explicacao)),
            el("article", {}, el("span", {}, mat.base || "Notas inteiras certas"), el("strong", {}, `${ni.certas} / ${ni.de}`), el("span", {}, `${pct(ni.taxa)} · mínimo garantido ${pct(ni.minimo_garantido)}`)),
            mat.proximo ? el("article", {}, el("span", {}, `Para chegar em ${mat.proximo.rotulo}`),
                el("strong", {}, mat.proximo.notas_aprovadas_que_faltam == null ? "melhorar a IA" : `+${mat.proximo.notas_aprovadas_que_faltam} notas`),
                el("span", {}, mat.proximo.precisa)) : null),
        el("div", { class: "rolagem" }, el("table", { class: "tabela-metricas" },
            el("thead", {}, el("tr", {}, ["Campo", "Certos", "Acerto", "Mínimo garantido", "Situação"].map((t) => el("th", {}, t)))),
            el("tbody", {}, mat.campos.map((c) => {
                const [nome, classe] = STATUS_CAMPO[c.status] || [c.status, ""];
                return el("tr", {}, el("td", {}, c.rotulo, c.critico ? " *" : ""), el("td", {}, `${c.acertos}/${c.total}`), el("td", {}, pct(c.taxa)),
                    el("td", {}, pct(c.minimo_garantido)), el("td", {}, el("span", { class: `etiqueta ${classe}` }, nome)));
            })))),
        el("p", { class: "origem" }, `Medido em ${dataHora(mat.gerado_em)} com a versão atual da IA reprocessando as ${mat.aprovadas} notas aprovadas (sem gastar o Azure). `
            + "\"Mínimo garantido\" é o pior acerto plausível com 95% de confiança: com poucas notas ele fica baixo mesmo acertando tudo. * = campo que vai para o Conta Azul. "
            + "Campos marcados como \"Não informado\" ficam fora da conta."));
}

function blocoPorOperador(linhas, pct) {
    if (!linhas?.length) return null;
    const faltou = (item) => {
        const partes = [["pagamento", "cartão"], ["centro_custo", "projeto"], ["pessoas", "pessoas"]]
            .filter(([chave]) => item.faltou?.[chave]).map(([chave, nome]) => `${nome} (${item.faltou[chave]})`);
        return partes.length ? partes.join(", ") : "—";
    };
    return el("div", { class: "bloco" },
        el("h3", {}, "Por operador"),
        el("div", { class: "rolagem" }, el("table", { class: "tabela-metricas" },
            el("thead", {}, el("tr", {}, ["Operador", "Notas", "Para revisar", "Aprovadas", "Descartadas", "Acerto da IA", "Faltou informar"].map((t) => el("th", {}, t)))),
            el("tbody", {}, linhas.map((item) => el("tr", {},
                el("td", {}, el("a", { href: "#revisar", onclick: (e) => {
                    e.preventDefault();
                    estado.operador = item.operador;
                    try { localStorage.setItem("vmac-operador", item.operador); } catch (_) { /* sem armazenamento */ }
                    trocarAba("revisar");
                } }, item.nome)),
                el("td", {}, item.notas), el("td", {}, item.para_revisar), el("td", {}, item.aprovadas), el("td", {}, item.descartadas),
                el("td", {}, item.acuracia == null ? "—" : pct(item.acuracia)), el("td", {}, faltou(item))))))),
        el("p", { class: "origem" }, "\"Faltou informar\" conta as correções marcadas como \"Não informado\": mostra quem precisa ser orientado sobre a mensagem padrão. Clique no nome para ver as notas daquele operador."));
}

function blocoPlanilha(planilha, pct) {
    if (!planilha) return el("div", { class: "vazio" }, "Modelo da planilha ainda não treinado (ferramentas/treinar-central.js).");
    const d = planilha.divisao;
    return el("div", { class: "bloco" },
        el("h3", {}, "Categoria: teste com a planilha do Conta Azul"),
        el("p", { class: "origem" }, `Treinado em ${dataHora(planilha.gerado_em)}. Teste com ${d.despesas_de_campo_no_teste} despesas de campo de ${dataBr(d.teste_de)} a ${dataBr(d.teste_ate)}, que o modelo não viu no treino. `,
            `${d.abastecimentos_sem_placa_na_descricao} abastecimentos ficaram de fora: o veículo deles vem da placa lida na nota.`),
        el("div", { class: "rolagem" }, el("table", { class: "tabela-metricas" },
            el("thead", {}, el("tr", {}, ["Abordagem", "Acerto geral", "Quando decide, acerta", "Decide em"].map((t) => el("th", {}, t)))),
            el("tbody", {}, planilha.resultados.map((r) => el("tr", {}, el("td", {}, r.abordagem), el("td", {}, pct(r.acerto_geral)),
                el("td", {}, pct(r.precisao), el("span", { class: "barra" }, el("i", { style: `width:${Math.round(r.precisao * 100)}%` }))), el("td", {}, pct(r.cobertura))))))),
        el("p", { class: "origem" }, "Diferenças entre o cadastro e a prática recente: ",
            planilha.recomendacoes.filter((r) => r.divergente).map((r) => `${r.tipo}: cadastro "${r.cadastro_atual}" × prática "${r.pratica_atual}" (${pct(r.participacao)})`).join(" · ") || "nenhuma."));
}

// ---------------------------------------------------------------------------
// Inicio
// ---------------------------------------------------------------------------

async function trocarAba(aba) {
    estado.aba = aba;
    estado.selecionada = null;
    // Clicar numa etapa sai da busca.
    if (estado.busca) { estado.busca = ""; $("#buscaNotas").value = ""; modoBusca(false); }
    history.replaceState(null, "", `#${aba}`);
    for (const botao of document.querySelectorAll(".abas button")) botao.setAttribute("aria-selected", botao.dataset.aba === aba ? "true" : "false");
    const area = { treino: "#areaTreino", centros: "#areaCentros" }[aba] || "#areaRevisao";
    for (const id of ["#areaRevisao", "#areaTreino", "#areaCentros"]) $(id).classList.toggle("oculto", id !== area);
    $("#filtroOperador").classList.toggle("oculto", area !== "#areaRevisao");
    $("#filtroPeriodo").classList.toggle("oculto", area !== "#areaRevisao");
    $("#acoesAba").classList.toggle("oculto", area !== "#areaRevisao");
    await executar({ treino: carregarTreino, centros: carregarCentros }[aba] || carregarLista);
}

// ---------------------------------------------------------------------------
// Centros de custo (cadastro de projetos)
// ---------------------------------------------------------------------------

const SITUACOES = [["true", "Ativo"], ["false", "Inativo"], ["null", "Não confirmado"]];
const situacaoTexto = (ativo) => (ativo === true ? "Ativo" : ativo === false ? "Inativo" : "Não confirmado");
const situacaoClasse = (ativo) => (ativo === true ? "okk" : ativo === false ? "" : "pend");
estado.filtroCentros = "ativos";

/** Formulario usado para criar e para editar. `projeto` vazio = novo. */
function formularioProjeto(projeto, servicos, aoSalvar, aoCancelar) {
    const campo = (rotulo, entrada, ajuda) => el("label", { class: "campo-centro" }, el("span", {}, rotulo), entrada, ajuda ? el("small", { class: "origem" }, ajuda) : null);
    const nome = el("input", { value: projeto?.nome_oficial || "", maxlength: 160, placeholder: "Ex.: CTVM-IRI-ATR-IGG HOUER MT - ROTA DO PEQUI", required: true });
    const idSistema = el("input", { value: projeto?.id_sistema_projetos ?? "", inputmode: "numeric", maxlength: 6, placeholder: "Ex.: 43" });
    const centro = el("input", { value: projeto?.centro_conta_azul || "", maxlength: 160, placeholder: "Nome exato no Conta Azul" });
    const busca = el("input", { value: projeto?.busca_centro_conta_azul || "", maxlength: 160, placeholder: "Ex.: rota do pequi" });
    const situacao = el("select", {}, SITUACOES.map(([valor, rotulo]) => el("option", { value: valor, selected: String(projeto?.ativo ?? (projeto ? null : true)) === valor }, rotulo)));
    const servico = el("input", { value: projeto?.servico || "", list: "listaServicos", maxlength: 40, placeholder: "FWD, VDROD, IRI…" });
    const cartao = el("select", {}, el("option", { value: "" }, "— não definido"),
        (estado.opcoes?.cartoes || []).map((item) => el("option", { value: item.codigo, selected: item.codigo === (projeto?.cartao || "") }, item.rotulo)));
    const apelidos = el("textarea", { rows: 3, placeholder: "Um por linha. Ex.: Goinfra FWD" });
    apelidos.value = (projeto?.apelidos || []).join("\n");
    const formulario = el("form", { class: "form-centro" },
        el("datalist", { id: "listaServicos" }, servicos.map((s) => el("option", { value: s }))),
        el("div", { class: "grade-centro" },
            campo("Nome do projeto *", nome, "Como está no sistema de projetos."),
            campo("ID no sistema de projetos", idSistema),
            campo("Situação", situacao, "Só projetos ativos são escolhidos automaticamente."),
            campo("Serviço", servico),
            campo("Cartão usado no projeto", cartao, "As notas deste centro já saem com este cartão quando o operador não informar outro."),
            campo("Centro de custo no Conta Azul", centro, "Nome exato. Deixe vazio se for igual ao nome do projeto."),
            campo("…ou trecho do nome para achar", busca, "Usado só enquanto o nome exato estiver vazio; precisa achar um único centro."),
            campo("Como os operadores escrevem", apelidos, "Só um texto IGUAL a um destes resolve o projeto.")),
        el("div", { class: "acoes" },
            el("button", { type: "submit", class: "primary" }, projeto ? "Salvar alterações" : "Cadastrar"),
            aoCancelar ? el("button", { type: "button", class: "ghost", onclick: aoCancelar }, "Cancelar") : null));
    formulario.addEventListener("submit", (evento) => {
        evento.preventDefault();
        const dados = {
            nome_oficial: nome.value, id_sistema_projetos: idSistema.value, centro_conta_azul: centro.value,
            busca_centro_conta_azul: busca.value, ativo: JSON.parse(situacao.value), servico: servico.value, cartao: cartao.value,
            apelidos: apelidos.value.split("\n"),
        };
        executar(() => aoSalvar(dados));
    });
    return formulario;
}

async function depoisDeMudarCadastro(mensagem) {
    estado.opcoes = await api("/opcoes");
    const lista = document.getElementById("listaCentros");
    if (lista) lista.replaceChildren(...estado.opcoes.centros.map((centro) => el("option", { value: centro.nome }, centro.projeto || "")));
    await carregarCentros();
    avisar(`${mensagem} Use "Refazer prévias pendentes" para aplicar às despesas em revisão.`, "ok");
}

async function carregarCentros() {
    const dados = await api("/projetos");
    const { contagem } = await api("/despesas?aba=revisar");
    mostrarContagem(contagem);
    const area = $("#areaCentros");
    const visiveis = dados.projetos.filter((p) => estado.filtroCentros === "todos" || p.ativo !== false);

    const novo = el("details", { class: "bloco-centro" }, el("summary", {}, "+ Cadastrar novo projeto / centro de custo"),
        formularioProjeto(null, dados.servicos, async (projeto) => {
            await api("/projetos", { projeto, autor: revisor() });
            await depoisDeMudarCadastro("Projeto cadastrado.");
        }));

    const linhas = visiveis.map((projeto) => {
        const linha = el("tr", {},
            el("td", {}, el("strong", {}, projeto.nome_oficial), projeto.id_sistema_projetos != null ? el("small", { class: "origem" }, ` · nº ${projeto.id_sistema_projetos}`) : null,
                projeto.no_cadastro ? null : el("div", { class: "origem" }, projeto.origem === "planilha_conta_azul"
                    ? `existe no Conta Azul (planilha)${projeto.ultimo_uso ? ` · último uso ${dataBr(projeto.ultimo_uso)}` : ""}${projeto.usos ? ` · ${projeto.usos} lançamentos` : ""}`
                    : "veio da sincronização com o Conta Azul")),
            el("td", {}, el("span", { class: `etiqueta ${situacaoClasse(projeto.ativo)}` }, situacaoTexto(projeto.ativo)),
                projeto.cartao ? el("div", { class: "origem" }, `cartão: ${projeto.cartao}`) : null),
            el("td", {}, !projeto.centro_conta_azul && projeto.busca_centro_conta_azul && !projeto.id_conta_azul
                ? `procurando "${projeto.busca_centro_conta_azul}"` : projeto.centro_usado || "—",
            el("div", { class: "origem" }, projeto.id_conta_azul ? "ID do Conta Azul encontrado" : "sem ID (sincronize os centros)")),
            el("td", {}, projeto.servico || "—"),
            el("td", {}, projeto.apelidos.length ? projeto.apelidos.join(" · ") : "—"),
            el("td", {}, el("button", { type: "button", class: "secondary", onclick: () => abrirEdicao(linha, projeto, dados.servicos) }, projeto.no_cadastro ? "Editar" : "Confirmar")));
        return linha;
    });

    area.replaceChildren(
        el("p", { class: "origem" }, "Este cadastro diz ao sistema quais projetos estão ativos, qual centro do Conta Azul corresponde a cada um e como os operadores os escrevem. ",
            "Ele não cria nada no Conta Azul. Centro criado lá entra aqui sozinho uma vez por dia (ou na hora, pelo botão abaixo) e aparece como \"não confirmado\" para você confirmar."),
        novo,
        el("div", { class: "acoes" },
            el("button", { type: "button", class: "secondary", title: "Lê agora os centros de custo ativos da conta OFICIAL do Conta Azul e inclui os que ainda não estão no programa (o programa também faz sozinho uma vez por dia). Não apaga nem renomeia nada.",
                onclick: (evento) => executar(async () => {
                    evento.target.disabled = true;
                    try {
                        const r = await api("/centros/sincronizar", {});
                        avisar(r.novos.length ? `${r.novos.length} centro(s) novo(s) incluído(s): ${r.novos.join(", ")}.` : `Nenhum centro novo: os ${r.no_conta_azul} centros ativos do Conta Azul já estão no programa.`, "ok");
                        if (r.novos.length) await carregarCentros();
                    } finally { evento.target.disabled = false; }
                }) }, "🔄 Buscar centros novos no Conta Azul"),
            el("button", { type: "button", class: estado.filtroCentros === "ativos" ? "primary" : "secondary", onclick: () => { estado.filtroCentros = "ativos"; executar(carregarCentros); } }, "Ativos e não confirmados"),
            el("button", { type: "button", class: estado.filtroCentros === "todos" ? "primary" : "secondary", onclick: () => { estado.filtroCentros = "todos"; executar(carregarCentros); } }, `Todos (${dados.projetos.length})`),
            el("button", { type: "button", class: "ghost", title: "Gera de novo as prévias em revisão que ninguém corrigiu, com o cadastro atual", onclick: () => executar(async () => {
                const { regeradas, falhas } = await api("/regerar-pendentes", {});
                avisar(`${regeradas} prévia(s) refeita(s)${falhas.length ? `; ${falhas.length} não puderam ser refeitas` : ""}.`, "ok");
            }) }, "Refazer prévias pendentes")),
        el("div", { class: "rolagem" }, el("table", { class: "tabela-metricas tabela-centros" },
            el("thead", {}, el("tr", {}, ["Projeto", "Situação", "Centro no Conta Azul", "Serviço", "Apelidos", ""].map((t) => el("th", {}, t)))),
            el("tbody", {}, linhas))),
        dados.historico.length ? el("details", { class: "leitura" }, el("summary", {}, `Últimas alterações (${dados.historico.length})`),
            el("ul", { class: "historico" }, dados.historico.map((h) => el("li", {}, `${dataHora(h.em)} · ${h.autor} · ${h.acao.toLowerCase().replaceAll("_", " ")} · ${h.chave}`)))) : null);
}

function abrirEdicao(linha, projeto, servicos) {
    const proxima = linha.nextElementSibling;
    if (proxima?.classList.contains("linha-edicao")) { proxima.remove(); return; }
    const edicao = el("tr", { class: "linha-edicao" }, el("td", { colspan: 6 },
        formularioProjeto(projeto, servicos, async (alteracoes) => {
            await api("/projetos/editar", { nome_atual: projeto.nome_oficial, alteracoes, autor: revisor() });
            await depoisDeMudarCadastro("Projeto atualizado.");
        }, () => edicao.remove())));
    linha.after(edicao);
}

async function carregarPerfilBadge() {
    const botao = $("#perfilBadge");
    try {
        const resposta = await fetch("/api/conta-azul/perfil");
        const s = await resposta.json();
        const oficial = s.perfil === "oficial";
        botao.textContent = oficial ? "Conta OFICIAL" : "Conta de teste";
        botao.classList.toggle("oficial", oficial);
        botao.title = oficial
            ? "Consultando a conta oficial do Conta Azul. Clique para voltar para a conta de teste."
            : "Modo treino: consultando a conta de teste do Conta Azul. Clique para trocar para a conta oficial.";
    } catch (_) { /* nao bloqueia a Central se a API do perfil falhar */ }
}
async function trocarPerfilBadge() {
    const resposta = await fetch("/api/conta-azul/perfil");
    const atual = (await resposta.json()).perfil;
    const perfil = atual === "oficial" ? "teste" : "oficial";
    let confirmacao;
    if (perfil === "oficial") {
        confirmacao = prompt("Você vai usar a conta OFICIAL da VMac.\nNada é lançado por esta troca, mas as consultas passam a ser na empresa real.\n\nDigite OFICIAL para confirmar:");
        if (confirmacao === null) return;
    }
    try {
        const resp = await fetch("/api/conta-azul/perfil", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ perfil, confirmacao }) });
        const dados = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(dados.erro || `Erro ${resp.status}`);
        avisar(perfil === "oficial" ? "Conta oficial selecionada." : "Conta de teste selecionada.", "ok");
        await carregarPerfilBadge();
    } catch (erro) { avisar(erro.message); }
}
async function iniciar() {
    try { $("#revisor").value = localStorage.getItem("vmac-revisor") || ""; } catch (_) { /* sem armazenamento */ }
    $("#perfilBadge").addEventListener("click", trocarPerfilBadge);
    carregarPerfilBadge();
    $("#temaToggle").addEventListener("click", () => {
        const novo = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
        document.documentElement.dataset.theme = novo;
        try { localStorage.setItem("vmac-tema", novo); } catch (_) { /* sem armazenamento */ }
    });
    for (const botao of document.querySelectorAll(".abas button")) botao.addEventListener("click", () => trocarAba(botao.dataset.aba));
    // Busca: espera a pessoa parar de digitar (0,3 s); 2+ letras busca em todas as
    // etapas, campo vazio volta para a etapa que estava aberta. Esc limpa.
    let buscaTimer = null;
    const campoBusca = $("#buscaNotas");
    const aplicarBusca = async () => {
        const termo = campoBusca.value.trim();
        const novo = termo.length >= 2 ? termo : "";
        if (novo === estado.busca) return;
        if (novo && ["treino", "centros"].includes(estado.aba)) await trocarAba("revisar");
        estado.busca = novo;
        estado.selecionada = null;
        modoBusca(Boolean(novo));
        await executar(carregarLista);
    };
    campoBusca.addEventListener("input", () => { clearTimeout(buscaTimer); buscaTimer = setTimeout(aplicarBusca, 300); });
    campoBusca.addEventListener("keydown", (evento) => { if (evento.key === "Escape") { campoBusca.value = ""; clearTimeout(buscaTimer); aplicarBusca(); } });
    vigiarColeta();
    carregarAvisosGerencia();
    carregarAvisoAzure();
    setInterval(carregarAvisoAzure, 120000);
    setInterval(carregarAvisosGerencia, 60000);
    // A lista so carregava uma vez, ao abrir a pagina: uma nota ja processada
    // so aparecia depois de um F5 manual. Atualiza sozinha, sem mexer no
    // detalhe aberto (carregarLista so troca a selecao se o item sumiu da lista).
    // Mas carregarLista tambem REDESENHA os filtros (desenharFiltroPeriodo/
    // desenharFiltroOperador trocam os elementos do zero) — se isso acontecesse
    // enquanto a pessoa esta com um campo de data aberto ou o dropdown de
    // ano/tipo focado, o controle era substituido debaixo da mao dela (parecia
    // "travar": o clique nao fazia nada, ou o campo perdia o foco no meio da
    // digitacao). Por isso pula o ciclo quando o foco esta dentro do filtro.
    const mexendoNoFiltro = () => {
        const ativo = document.activeElement;
        return Boolean(ativo && (["#filtroPeriodo", "#filtroOperador"].some((seletor) => $(seletor)?.contains(ativo))));
    };
    setInterval(() => { if (!["treino", "centros"].includes(estado.aba) && !mexendoNoFiltro() && document.activeElement !== campoBusca) executar(carregarLista); }, 15000);
    try {
        estado.opcoes = await api("/opcoes");
        const rotuloCentro = (centro) => `${centro.projeto && centro.projeto !== centro.nome ? `${centro.projeto} · ` : ""}${centro.ativo === true ? "ativo" : centro.ativo === false ? "inativo" : "não confirmado"}${centro.id ? "" : " · sem ID"}`;
        document.body.append(el("datalist", { id: "listaCentros" }, [...estado.opcoes.centros].sort((a, b) => Number(b.ativo === true) - Number(a.ativo === true))
            .map((centro) => el("option", { value: centro.nome }, rotuloCentro(centro)))));
        document.body.append(el("datalist", { id: "listaCategorias" }, estado.opcoes.categorias.map((categoria) =>
            el("option", { value: categoria.nome }, `${categoria.grupo}${categoria.id ? "" : " · sem ID"}`))));
        document.body.append(el("datalist", { id: "listaFornecedores" }, (estado.opcoes.fornecedores || []).map((nome) => el("option", { value: nome }))));
        await carregarRemetentes();
        const abaDaUrl = location.hash.slice(1);
        if (document.querySelector(`.abas [data-aba="${CSS.escape(abaDaUrl)}"]`)) await trocarAba(abaDaUrl);
        else await carregarLista();
    } catch (erro) { avisar(`Não consegui carregar a Central: ${erro.message}`); }
}

iniciar();
