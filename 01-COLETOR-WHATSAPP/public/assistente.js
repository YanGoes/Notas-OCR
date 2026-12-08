"use strict";

// =============================================================================
// Assistente da Central: painel lateral (como o chat do VS Code), aberto por um
// botao fixo no canto da tela ou por Ctrl+Shift+A, sem sair da aba atual.
// Independente: funciona na Central e no painel principal.
// =============================================================================

(() => {
    const API = "/api/central/assistente";
    const MODELOS = [
        ["", "Padrão (recomendado)", "o que a assinatura escolher"],
        ["opus", "Opus", "o melhor para o dia a dia, tarefas complexas"],
        ["sonnet", "Sonnet", "rápido para tarefas de rotina"],
        ["haiku", "Haiku", "o mais rápido, respostas curtas"],
    ];
    const ESFORCOS = [["low", "Baixo"], ["medium", "Médio"], ["high", "Alto"], ["xhigh", "Muito alto"], ["max", "Máximo"]];
    const chat = { conversa: null, pessoa: null, ocupado: false, estado: null, aberto: false, montado: false, anexos: [] };
    // Mesmos limites do servidor (src/assistente/anexos.js).
    const LIMITE_MB = { imagem: 20, pdf: 30, video: 80, outro: 10 };
    const MAX_ANEXOS = 10;
    const ACEITOS = "image/*,video/*,.pdf,.xlsx,.docx,.txt,.csv,.tsv,.json,.md,.log,.xml,.html,.sql,.yaml,.yml";

    const guardar = (chave, valor) => { try { if (valor === undefined) return localStorage.getItem(chave); localStorage.setItem(chave, valor); } catch (_) { return null; } return null; };
    const quando = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }); };

    function el(tag, atributos = {}, ...filhos) {
        const no = document.createElement(tag);
        for (const [chave, valor] of Object.entries(atributos)) {
            if (valor === null || valor === undefined || valor === false) continue;
            if (chave === "class") no.className = valor;
            else if (chave.startsWith("on")) no.addEventListener(chave.slice(2), valor);
            else no.setAttribute(chave, valor === true ? "" : valor);
        }
        for (const filho of filhos.flat()) if (filho !== null && filho !== undefined && filho !== false) no.append(filho instanceof Node ? filho : String(filho));
        return no;
    }

    async function api(caminho, corpo) {
        const resposta = await fetch(`${API}${caminho}`, corpo === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
        const dados = await resposta.json().catch(() => ({}));
        if (!resposta.ok) throw new Error(dados.erro || `Erro ${resposta.status}`);
        return dados;
    }

    function status(texto, erro = false) {
        const caixa = document.getElementById("assStatus");
        if (!caixa) return;
        caixa.textContent = texto || "";
        caixa.classList.toggle("erro", erro);
    }

    /** Barra de andamento (ex.: envio ao Conta Azul): "12 de 44", porcentagem, subiram/falharam e a ultima nota. */
    function progresso(ev) {
        const caixa = document.getElementById("assStatus");
        if (!caixa) return;
        const total = Math.max(1, Number(ev.total) || 1);
        const feito = Math.min(total, Number(ev.feito) || 0);
        const pct = Math.round((feito / total) * 100);
        const titulo = ev.etapa === "lancamento" ? "Subindo para o Conta Azul" : "Andamento";
        caixa.classList.remove("erro");
        caixa.replaceChildren(el("div", { class: "ass-progresso" },
            el("div", { class: "ass-progresso-topo" },
                el("b", {}, `${titulo}: ${feito} de ${total}`),
                el("span", {}, `${pct}%`)),
            el("div", { class: "ass-progresso-barra", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(feito) },
                el("i", { style: `width:${pct}%` })),
            el("div", { class: "ass-progresso-rodape" },
                el("span", { class: "ok" }, `✔ ${ev.ok || 0} subiram`),
                ev.falhas ? el("span", { class: "falha" }, `✖ ${ev.falhas} não subiram`) : null,
                ev.ultima ? el("span", { class: "ultima" }, ev.ultima) : null)));
    }

    /** Markdown simples e seguro: escapa tudo e so entao aplica negrito, codigo, listas e tabelas. */
    function markdown(texto) {
        const escapar = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
        // Links so para o proprio programa (/api/...) ou http(s); imagem so do programa.
        const urlSegura = (url) => (/^\/api\/central\//.test(url) || /^https?:\/\//i.test(url) ? url.replace(/&amp;/g, "&").replace(/"/g, "%22") : null);
        const inline = (s) => escapar(s)
            .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (todo, alt, url) => {
                const u = urlSegura(url);
                return u && u.startsWith("/api/") ? `<a href="${u}" target="_blank" rel="noopener"><img class="ass-img" src="${u}" alt="${alt}"></a>` : todo;
            })
            .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (todo, texto, url) => {
                const u = urlSegura(url);
                return u ? `<a href="${u}" target="_blank" rel="noopener">${u.startsWith("/api/") ? "📎 " : ""}${texto}</a>` : todo;
            })
            .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
        const linhas = String(texto || "").split(/\r?\n/);
        const saida = [];
        for (let i = 0; i < linhas.length; i += 1) {
            const linha = linhas[i];
            if (/^\s*\|.*\|\s*$/.test(linha)) {
                const tabela = [];
                while (i < linhas.length && /^\s*\|.*\|\s*$/.test(linhas[i])) tabela.push(linhas[i++]);
                i -= 1;
                const celulas = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
                // Linha separadora tem de ter traco ("|---|"): sem isso, um cabecalho que comeca
                // com celula vazia ("| | Rodrigo |"), chegando aos pedacos, sumia e quebrava a tela.
                const [cabeca, ...resto] = tabela.filter((l) => !/^\s*\|[\s:|-]*-[\s:|-]*\|\s*$/.test(l));
                if (!cabeca) continue;
                saida.push(`<div class="ass-tabela"><table><thead><tr>${celulas(cabeca).map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${
                    resto.map((l) => `<tr>${celulas(l).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
            } else if (/^\s*[-*]\s+/.test(linha)) {
                const itens = [];
                while (i < linhas.length && /^\s*[-*]\s+/.test(linhas[i])) itens.push(linhas[i++].replace(/^\s*[-*]\s+/, ""));
                i -= 1;
                saida.push(`<ul>${itens.map((it) => `<li>${inline(it)}</li>`).join("")}</ul>`);
            } else if (/^#{1,4}\s+/.test(linha)) saida.push(`<p><b>${inline(linha.replace(/^#{1,4}\s+/, ""))}</b></p>`);
            else if (linha.trim()) saida.push(`<p>${inline(linha)}</p>`);
        }
        const div = document.createElement("div");
        div.className = "ass-md";
        div.innerHTML = saida.join("");
        return div;
    }

    const tamanho = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
    const classeDe = (nome, tipo = "") => {
        if (/^image\//.test(tipo) || /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test(nome)) return "imagem";
        if (/^video\//.test(tipo) || /\.(mp4|mov|avi|mkv|webm|3gp|m4v|wmv)$/i.test(nome)) return "video";
        if (/\.pdf$/i.test(nome) || tipo === "application/pdf") return "pdf";
        return "outro";
    };
    const ICONES = { pdf: "📄", video: "🎬", imagem: "🖼", outro: "📎" };

    /** Anexos ja enviados, dentro da mensagem (imagem e video aparecem; o resto vira link). */
    function anexosDaMensagem(lista) {
        if (!lista?.length) return null;
        return el("div", { class: "ass-anexos-msg" }, lista.map((a) => {
            const url = a.url || `${API}/anexos/${encodeURIComponent(a.conversa)}/${encodeURIComponent(a.arquivo)}`;
            const classe = a.classe || classeDe(a.nome);
            if (classe === "imagem") return el("a", { href: url, target: "_blank", rel: "noopener", class: "ass-miniatura", title: a.nome }, el("img", { src: url, alt: a.nome, loading: "lazy" }));
            if (classe === "video") return el("video", { src: url, controls: true, preload: "metadata", class: "ass-video", title: a.nome });
            return el("a", { href: url, target: "_blank", rel: "noopener", class: "ass-chip" }, `${ICONES[classe] || "📎"} ${a.nome}`, a.tamanho ? el("small", {}, tamanho(a.tamanho)) : null);
        }));
    }

    function bolha(papel, texto, extra = null) {
        const quem = papel === "pessoa" ? (extra?.pessoa || "Você") : papel === "assistente" ? "Assistente" : "Programa";
        const avatar = el("span", { class: `ass-avatar ass-avatar-${papel}`, "aria-hidden": "true" }, papel === "assistente" ? "✦" : (quem[0] || "?").toUpperCase());
        return el("div", { class: `ass-msg ass-${papel}` },
            el("div", { class: "ass-quem" }, avatar, el("span", {}, quem)),
            papel === "pessoa" ? anexosDaMensagem(extra?.anexos) : null,
            papel === "assistente" ? markdown(texto) : el("div", { class: "ass-texto" }, texto));
    }

    // ---- Anexos pendentes (antes de enviar) ----
    function lerArquivo(arquivo) {
        return new Promise((resolver, rejeitar) => {
            const leitor = new FileReader();
            leitor.onload = () => resolver(String(leitor.result));
            leitor.onerror = () => rejeitar(new Error(`Não consegui ler "${arquivo.name}".`));
            leitor.readAsDataURL(arquivo);
        });
    }

    async function adicionarArquivos(arquivos) {
        for (const arquivo of [...arquivos]) {
            if (chat.anexos.length >= MAX_ANEXOS) { status(`No máximo ${MAX_ANEXOS} arquivos por mensagem.`, true); break; }
            const nome = arquivo.name || `colado-${Date.now()}.png`;
            const classe = classeDe(nome, arquivo.type);
            const limite = LIMITE_MB[classe] || LIMITE_MB.outro;
            if (arquivo.size > limite * 1048576) { status(`"${nome}" passa de ${limite} MB.`, true); continue; }
            try {
                const dados = await lerArquivo(arquivo);
                chat.anexos.push({ nome, tipo: arquivo.type || "", tamanho: arquivo.size, classe, dados, url: URL.createObjectURL(arquivo) });
            } catch (erro) { status(erro.message, true); }
        }
        desenharAnexos();
    }

    function desenharAnexos() {
        const caixa = document.getElementById("assAnexos");
        caixa.hidden = chat.anexos.length === 0;
        caixa.replaceChildren(...chat.anexos.map((a, i) => el("span", { class: "ass-chip", title: `${a.nome} · ${tamanho(a.tamanho)}` },
            a.classe === "imagem" ? el("img", { src: a.url, alt: "" }) : el("span", { "aria-hidden": "true" }, ICONES[a.classe] || "📎"),
            el("span", { class: "ass-chip-nome" }, a.nome),
            el("button", { type: "button", class: "ass-chip-x", title: "Remover", "aria-label": `Remover ${a.nome}`,
                onclick: () => { URL.revokeObjectURL(a.url); chat.anexos.splice(i, 1); desenharAnexos(); } }, "×"))));
    }

    function ajustarAltura() {
        const caixa = document.getElementById("assTexto");
        caixa.style.height = "auto";
        caixa.style.height = `${Math.min(caixa.scrollHeight, 220)}px`;
    }

    function cartaoProposta(proposta) {
        if (proposta.status && proposta.status !== "PENDENTE") {
            return el("div", { class: "ass-proposta decidida" }, `${proposta.resumo} — ${proposta.status.toLowerCase()}${proposta.decidida_por ? ` por ${proposta.decidida_por}` : ""}`);
        }
        const decidir = async (aceito) => {
            try {
                if (aceito) status(proposta.ferramenta === "treinar_ia"
                    ? "Treinando a IA e medindo… leva alguns minutos. O relatório aparece aqui no fim."
                    : "Executando… a resposta aparece aqui em seguida.");
                const r = await api(`/propostas/${proposta.id}`, { pessoa: chat.pessoa, aceito });
                await abrirConversa(chat.conversa);
                status(aceito ? (r.status === "EXECUTADA" ? "Confirmado." : `Não executado: ${r.erro || ""}`) : "Cancelado.", r.status === "FALHOU");
            } catch (erro) { status(erro.message, true); }
        };
        return el("div", { class: "ass-proposta" },
            el("div", {}, el("b", {}, "Ação proposta: "), proposta.resumo),
            el("small", {}, `Só executa com o clique de ${(chat.estado?.podem_confirmar || []).join(", ")}.`),
            el("div", { class: "ass-acoes" },
                el("button", { type: "button", class: "primary", onclick: () => decidir(true) }, "Confirmar"),
                el("button", { type: "button", class: "ghost", onclick: () => decidir(false) }, "Cancelar")));
    }

    async function abrirConversa(id) {
        chat.conversa = id || null;
        const area = document.getElementById("assMensagens");
        area.replaceChildren();
        if (!id) {
            area.append(el("div", { class: "ass-vazio" },
                el("p", {}, el("b", {}, "Pergunte o que precisar, sem sair da tela.")),
                el("ul", {}, ["Quanto cada operador gastou em outubro?", "Quem está há mais de 3 dias sem mandar nota?", "Por que a nota #81 está pendente?", "O WhatsApp está conectado?"]
                    .map((exemplo) => el("li", {}, el("button", { type: "button", class: "ass-exemplo", onclick: () => { document.getElementById("assTexto").value = exemplo; enviar(); } }, exemplo))))));
        } else {
            const conversa = await api(`/conversas/${id}`);
            // Avisos do programa ("Feito: …", "Não deu certo: …") e cartões de ações ja decididas
            // nao aparecem (pedido do Yan, 23/11/2026): o assistente conta o resultado na resposta.
            // Continuam gravados: e por eles que o assistente sabe o que deu certo.
            for (const m of conversa.mensagens) if (m.papel !== "sistema") area.append(bolha(m.papel, m.texto, m.dados));
            for (const p of conversa.propostas) if (!p.status || p.status === "PENDENTE") area.append(cartaoProposta(p));
            area.scrollTop = area.scrollHeight;
        }
        await listarConversas();
    }

    async function listarConversas() {
        const lista = await api("/conversas");
        const painel = document.getElementById("assConversasPainel");
        const rotulo = document.getElementById("assConversasRotulo");
        if (!painel || !rotulo) return;
        const atual = lista.find((c) => c.id === chat.conversa);
        rotulo.textContent = atual ? (atual.titulo || `Conversa ${atual.id}`) : "Nova conversa";
        const fecharEAbrir = (id) => { painel.hidden = true; document.getElementById("assConversasBotao")?.setAttribute("aria-expanded", "false"); abrirConversa(id).catch((erro) => status(erro.message, true)); };
        const item = (texto, ativo, onclick) => el("button", { type: "button", class: `ass-conv-item${ativo ? " ativa" : ""}`, role: "option", "aria-selected": ativo, onclick }, texto);
        painel.replaceChildren(
            item("＋ Nova conversa", !chat.conversa, () => fecharEAbrir(null)),
            ...lista.map((c) => item(`${c.titulo || `Conversa ${c.id}`} · ${quando(c.atualizada_em)}`, c.id === chat.conversa, () => fecharEAbrir(c.id))));
    }

    /** Lista de conversas em painel suspenso (em vez de <select> nativo). */
    function construirConversas() {
        const botao = el("button", { type: "button", id: "assConversasBotao", class: "ass-conv-botao", "aria-haspopup": "listbox", "aria-expanded": "false" },
            el("span", { id: "assConversasRotulo" }, "Nova conversa"), el("span", { class: "ass-conv-seta", "aria-hidden": "true" }, "⌄"));
        const painel = el("div", { id: "assConversasPainel", class: "ass-conv-painel", role: "listbox", hidden: true });
        const alternar = (abrir) => { painel.hidden = !abrir; botao.setAttribute("aria-expanded", abrir ? "true" : "false"); };
        botao.addEventListener("click", () => alternar(painel.hidden));
        document.addEventListener("click", (e) => { if (!painel.hidden && !e.target.closest(".ass-conv")) alternar(false); });
        return el("div", { class: "ass-conv" }, botao, painel);
    }

    /** Modelo e esforço: botão de engrenagem que abre um painel com as opções (igual escolha de conversa). */
    function construirConfig() {
        const modeloAtual = () => guardar("vmac-chat-modelo") || "";
        const esforcoAtual = () => guardar("vmac-chat-esforco") || "medium";
        const botao = el("button", { type: "button", id: "assConfigBotao", class: "ass-icone", title: "Modelo e esforço", "aria-label": "Modelo e esforço", "aria-haspopup": "true", "aria-expanded": "false" }, "⚙");
        const painel = el("div", { id: "assConfigPainel", class: "ass-config-painel", hidden: true });
        const alternar = (abrir) => { painel.hidden = !abrir; botao.setAttribute("aria-expanded", abrir ? "true" : "false"); if (abrir) desenharConfig(); };
        botao.addEventListener("click", () => alternar(painel.hidden));
        document.addEventListener("click", (e) => { if (!painel.hidden && !e.target.closest(".ass-config")) alternar(false); });

        function desenharConfig() {
            const modelo = modeloAtual();
            const esforco = esforcoAtual();
            const nivel = Math.max(0, ESFORCOS.findIndex(([v]) => v === esforco));
            const itemModelo = ([v, titulo, desc]) => el("button", { type: "button", class: `ass-config-item${v === modelo ? " ativa" : ""}`,
                onclick: () => { guardar("vmac-chat-modelo", v); desenharConfig(); } },
                el("span", { class: "ass-config-item-texto" }, el("b", {}, titulo), el("small", {}, desc)),
                v === modelo ? el("span", { class: "ass-config-check", "aria-hidden": "true" }, "✓") : null);
            const slider = el("input", { type: "range", min: 0, max: ESFORCOS.length - 1, step: 1, value: nivel, class: "ass-esforco-slider", "aria-label": "Esforço",
                oninput: (e) => { guardar("vmac-chat-esforco", ESFORCOS[Number(e.target.value)][0]); document.getElementById("assEsforcoRotulo").textContent = `Esforço (${ESFORCOS[Number(e.target.value)][1]})`; } });
            painel.replaceChildren(
                el("div", { class: "ass-config-titulo" }, "Escolha o modelo"),
                ...MODELOS.map(itemModelo),
                el("div", { class: "ass-config-divisor" }),
                el("div", { id: "assEsforcoRotulo", class: "ass-config-titulo" }, `Esforço (${ESFORCOS[nivel][1]})`),
                slider,
                el("div", { class: "ass-esforco-pontos" }, ESFORCOS.map(() => el("span", {}))));
        }
        return el("div", { class: "ass-config" }, botao, painel);
    }

    /** Quem está usando o assistente: reaproveita o nome do campo Revisor (Central) ou o
     * ultimo escolhido aqui, sem perguntar — sem campo visivel no painel. */
    function detectarPessoa(usuarios) {
        const salvo = guardar("vmac-chat-pessoa");
        if (salvo && usuarios.includes(salvo)) return salvo;
        let revisor = null;
        try { revisor = localStorage.getItem("vmac-revisor"); } catch (_) { /* sem armazenamento */ }
        if (revisor) {
            const achado = usuarios.find((u) => u.toLowerCase() === revisor.trim().toLowerCase());
            if (achado) return achado;
        }
        return usuarios[0] || null;
    }

    async function enviar() {
        const caixa = document.getElementById("assTexto");
        const texto = caixa.value.trim();
        if ((!texto && !chat.anexos.length) || chat.ocupado) return;
        if (!chat.pessoa) { status("Não consegui identificar quem está usando o assistente.", true); return; }
        chat.ocupado = true;
        document.getElementById("assEnviar").disabled = true;
        document.getElementById("assParar").hidden = false;
        const enviados = chat.anexos;
        chat.anexos = [];
        desenharAnexos();
        caixa.value = "";
        ajustarAltura();
        const area = document.getElementById("assMensagens");
        if (!chat.conversa) area.replaceChildren();
        area.append(bolha("pessoa", texto || "(anexos)", { pessoa: chat.pessoa, anexos: enviados }));
        if (enviados.length) status(`Enviando ${enviados.length} anexo(s)…`);
        const resposta = el("div", { class: "ass-msg ass-assistente" }, el("div", { class: "ass-quem" }, "Assistente"), el("div", { class: "ass-md" }, el("span", { class: "ass-pensando" }, "Pensando…")));
        area.append(resposta);
        area.scrollTop = area.scrollHeight;
        let parcial = "";
        let final = null;
        try {
            const http = await fetch(`${API}/enviar`, { method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ pessoa: chat.pessoa, texto, conversa_id: chat.conversa, modelo: guardar("vmac-chat-modelo") || "", esforco: guardar("vmac-chat-esforco") || "",
                    anexos: enviados.map((a) => ({ nome: a.nome, tipo: a.tipo, dados: a.dados })) }) });
            if (!http.ok || !http.body) throw new Error(http.status === 413 ? "Anexos grandes demais para enviar de uma vez." : `Erro ${http.status}`);
            const leitor = http.body.getReader();
            const decodificador = new TextDecoder();
            let resto = "";
            for (;;) {
                const { value, done } = await leitor.read();
                if (done) break;
                resto += decodificador.decode(value, { stream: true });
                const linhas = resto.split("\n");
                resto = linhas.pop();
                for (const linha of linhas.filter(Boolean)) {
                    const ev = JSON.parse(linha);
                    if (ev.tipo === "texto_parcial") { parcial += ev.texto; resposta.lastChild.replaceWith(markdown(parcial)); area.scrollTop = area.scrollHeight; }
                    else if (ev.tipo === "ferramenta") status(descreverFerramenta(ev));
                    else if (ev.tipo === "uso_plano") mostrarUso(ev);
                    else if (ev.tipo === "anexos" || ev.tipo === "acao") status(ev.texto);
                    else if (ev.tipo === "progresso") progresso(ev);
                    else if (ev.tipo === "inicio") status("");
                    else if (ev.tipo === "final" || ev.tipo === "falha") final = ev;
                }
            }
            if (final?.tipo === "falha") {
                // Nada foi enviado: devolve os anexos para a caixa para tentar de novo.
                chat.anexos = enviados;
                desenharAnexos();
                if (!caixa.value) caixa.value = texto;
                throw new Error(final.erro);
            }
            for (const a of enviados) URL.revokeObjectURL(a.url);
            await abrirConversa(final?.conversa_id || chat.conversa);
            status(final?.resultado === "indisponivel" || final?.resultado === "erro" ? final.texto : "", final?.resultado !== "resposta");
        } catch (erro) {
            status(erro.message, true);
        } finally {
            chat.ocupado = false;
            document.getElementById("assEnviar").disabled = false;
            document.getElementById("assParar").hidden = true;
            caixa.focus();
        }
    }

    /** "Lendo C:\...\nota.jpg…", "Rodando comando…": o que o assistente esta fazendo agora. */
    function descreverFerramenta(ev) {
        const e = ev.entrada || {};
        const curto = (t) => { const s = String(t || ""); return s.length > 70 ? `…${s.slice(-70)}` : s; };
        const rotulos = {
            Read: () => `Lendo ${curto(e.file_path)}`, Write: () => `Criando arquivo ${curto(e.file_path)}`, Edit: () => `Alterando ${curto(e.file_path)}`,
            Glob: () => `Procurando arquivos ${curto(e.pattern)}`, Grep: () => `Procurando "${curto(e.pattern)}" nos arquivos`,
            Bash: () => `Rodando comando${e.description ? `: ${curto(e.description)}` : ""}`, WebSearch: () => `Pesquisando na web: ${curto(e.query)}`,
            WebFetch: () => `Abrindo ${curto(e.url)}`,
        };
        return `${(rotulos[ev.nome] || (() => `Consultando: ${String(ev.nome).replaceAll("_", " ")}`))()}…`;
    }

    /** So mostra algo no subtitulo quando o assistente esta indisponivel (motivo do erro). */
    function mostrarModo() {
        if (!chat.estado) return;
        document.getElementById("assEstado").textContent = chat.estado.disponivel ? "" : chat.estado.mensagem;
    }

    function mostrarUso(ev) {
        const pct = (v) => (v == null ? null : `${Math.round(v * 100)}%`);
        const partes = [pct(ev.janela_5h) && `5 h ${pct(ev.janela_5h)}`, pct(ev.semana) && `semana ${pct(ev.semana)}`].filter(Boolean);
        document.getElementById("assUso").textContent = partes.length ? `Uso da assinatura: ${partes.join(" · ")}` : "";
    }

    async function mostrarSugestoes() {
        const caixa = document.getElementById("assSugestoes");
        const lista = await api("/sugestoes");
        const novas = lista.filter((s) => s.status === "NOVA");
        document.getElementById("assSugestoesBotao").textContent = `Sugestões${novas.length ? ` (${novas.length})` : ""}`;
        if (caixa.hidden) return;
        const mudar = async (id, situacao) => { await api(`/sugestoes/${id}`, { status: situacao }); await mostrarSugestoes(); };
        caixa.replaceChildren(el("b", {}, "Sugestões anotadas pelo assistente"),
            ...(lista.length ? lista.slice(0, 30).map((s) => el("div", { class: `ass-sugestao ${s.status.toLowerCase()}` },
                el("small", {}, `${s.tipo || "melhoria"} · ${s.pessoa} · ${quando(s.em)} · ${s.status.toLowerCase()}`), el("div", {}, s.texto),
                s.status === "NOVA" ? el("div", { class: "ass-acoes" },
                    el("button", { type: "button", class: "secondary", onclick: () => mudar(s.id, "FEITA") }, "Feita"),
                    el("button", { type: "button", class: "ghost", onclick: () => mudar(s.id, "DESCARTADA") }, "Descartar")) : null))
                : [el("small", {}, "Nenhuma ainda.")]));
    }

    function montar() {
        if (chat.montado) return;
        chat.montado = true;
        const painel = el("aside", { id: "assPainel", class: "ass-painel", "aria-label": "Assistente", hidden: true },
            el("header", { class: "ass-topo" },
                el("div", { class: "ass-titulo" }, el("b", {}, "Assistente VMac"), el("small", { id: "assEstado" }, "")),
                el("div", { class: "ass-acoes-topo" },
                    el("button", { type: "button", class: "ghost", title: "Nova conversa", onclick: () => abrirConversa(null) }, "＋"),
                    el("button", { type: "button", class: "ghost", title: "Fechar (Ctrl+Shift+A)", onclick: () => alternar(false) }, "✕"))),
            el("div", { class: "ass-opcoes" }, construirConversas()),
            el("div", { id: "assMensagens", class: "ass-mensagens" }),
            el("div", { id: "assSugestoes", class: "ass-sugestoes", hidden: true }),
            el("div", { id: "assStatus", class: "ass-status", role: "status" }),
            el("footer", { class: "ass-envio" },
                el("div", { class: "ass-composer" },
                    el("div", { id: "assAnexos", class: "ass-anexos", hidden: true }),
                    el("textarea", { id: "assTexto", rows: 1, placeholder: "Pergunte algo ou anexe arquivos… (Enter envia · Shift+Enter quebra linha)" }),
                    el("div", { class: "ass-barra" },
                        el("input", { id: "assArquivo", type: "file", multiple: true, accept: ACEITOS, hidden: true }),
                        el("button", { type: "button", class: "ass-icone", title: "Anexar imagens, vídeos, PDFs, planilhas… (ou arraste / cole com Ctrl+V)", "aria-label": "Anexar arquivos",
                            onclick: () => document.getElementById("assArquivo").click() }, "📎"),
                        construirConfig(),
                        el("span", { class: "ass-espaco" }),
                        el("button", { id: "assParar", type: "button", class: "ass-icone", hidden: true, title: "Parar", "aria-label": "Parar", onclick: () => api("/parar", {}) }, "■"),
                        el("button", { id: "assEnviar", type: "button", class: "ass-enviar", title: "Enviar (Enter)", "aria-label": "Enviar", onclick: enviar }, "➤"))),
                el("div", { class: "ass-rodape" },
                    el("button", { id: "assSugestoesBotao", type: "button", class: "ghost", onclick: () => { const c = document.getElementById("assSugestoes"); c.hidden = !c.hidden; mostrarSugestoes(); } }, "Sugestões"),
                    el("small", { id: "assUso" }, ""))),
            el("div", { id: "assSoltar", class: "ass-soltar", hidden: true }, "Solte os arquivos para anexar"));
        document.body.append(painel);
        document.getElementById("assArquivo").addEventListener("change", (e) => { adicionarArquivos(e.target.files); e.target.value = ""; });
        document.getElementById("assTexto").addEventListener("input", ajustarAltura);
        document.getElementById("assTexto").addEventListener("paste", (e) => {
            const arquivos = [...(e.clipboardData?.files || [])];
            if (arquivos.length) { e.preventDefault(); adicionarArquivos(arquivos); }
        });
        let arrastando = 0;
        const soltar = document.getElementById("assSoltar");
        const temArquivos = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
        painel.addEventListener("dragenter", (e) => { if (!temArquivos(e)) return; e.preventDefault(); arrastando += 1; soltar.hidden = false; });
        painel.addEventListener("dragover", (e) => { if (temArquivos(e)) e.preventDefault(); });
        painel.addEventListener("dragleave", () => { arrastando = Math.max(0, arrastando - 1); if (!arrastando) soltar.hidden = true; });
        painel.addEventListener("drop", (e) => { if (!temArquivos(e)) return; e.preventDefault(); arrastando = 0; soltar.hidden = true; adicionarArquivos(e.dataTransfer.files); });
        document.getElementById("assTexto").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); enviar(); } });
    }

    async function carregar() {
        chat.estado = await api("/estado");
        chat.pessoa = detectarPessoa(chat.estado.usuarios || []);
        if (chat.pessoa) guardar("vmac-chat-pessoa", chat.pessoa);
        mostrarModo();
        document.getElementById("assEnviar").disabled = !chat.estado.disponivel;
        await abrirConversa(chat.conversa);
        await mostrarSugestoes();
    }

    async function alternar(abrir = !chat.aberto) {
        montar();
        chat.aberto = abrir;
        document.getElementById("assPainel").hidden = !abrir;
        document.body.classList.toggle("ass-aberto", abrir);
        guardar("vmac-chat-aberto", abrir ? "1" : "0");
        if (abrir) {
            try { await carregar(); } catch (erro) { status(erro.message, true); }
            document.getElementById("assTexto").focus();
        }
    }

    const botao = el("button", { type: "button", class: "ass-botao", title: "Assistente (Ctrl+Shift+A)", "aria-label": "Abrir o assistente", onclick: () => alternar() },
        el("span", { "aria-hidden": "true" }, "✦"), el("span", {}, "Assistente"));
    document.body.append(botao);
    document.addEventListener("keydown", (e) => { if (e.ctrlKey && e.shiftKey && (e.key === "A" || e.key === "a")) { e.preventDefault(); alternar(); } });
    if (guardar("vmac-chat-aberto") === "1") alternar(true);
})();
