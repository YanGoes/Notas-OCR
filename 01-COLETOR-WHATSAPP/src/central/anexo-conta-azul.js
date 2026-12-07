"use strict";

// =============================================================================
// ROBO DE TELA: ANEXO DA FOTO NO LANCAMENTO DO CONTA AZUL
// =============================================================================
//
// A API publica nao grava anexo. O site grava com os servicos internos dele
// (observados em 11/11/2026, conta de teste):
//
//   1. POST https://services.contaazul.com/attachment-service/v1/files
//        multipart, campo "file" -> { id, name, tenantId, size, type }
//   2. PATCH https://services.contaazul.com/finance-pro/v1/financial-events/{evento}
//        { "version": N, "attachments": [ ...os que ja existem,
//          { name, reference: <id do arquivo>, url: null, description, type: "OTHERS", contentType: "FILE" } ] }
//      (anexo por link: { name: null, reference: null, url, ..., contentType: "URL" })
//   3. GET  https://services.contaazul.com/app/user -> { idEmpresa } (quem esta logado)
//
// Essas chamadas so valem com a sessao de quem esta logado no site (cookies),
// por isso rodam DENTRO da pagina do navegador do robo (navegador-conta-azul.js).
// Regras aprendidas no teste:
//   - a lista enviada SUBSTITUI a anterior: quem fica de fora e excluido. Por
//     isso sempre se manda os anexos vivos que ja existem + o novo;
//   - `version` e a versao atual do evento (lida antes de gravar).
// Cada conta (teste, oficial) tem a sua janela e o seu perfil de navegador, e o
// robo confere a empresa logada antes de qualquer coisa.
// Como sao servicos internos, podem mudar sem aviso: tudo e relido e conferido,
// e a falha nunca derruba o envio (o lancamento ja foi criado pela API).
// =============================================================================

const fs = require("fs");
const path = require("path");
const navegador = require("./navegador-conta-azul");

const SITE = "https://pro.contaazul.com/";
const SERVICO = "https://services.contaazul.com/finance-pro/v1/financial-events";
const ARQUIVOS = "https://services.contaazul.com/attachment-service/v1/files";
const USUARIO = "https://services.contaazul.com/app/user";
const ID_EVENTO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAMANHO_MAXIMO = 10 * 1024 * 1024;
const TIPOS = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".bmp": "image/bmp", ".webp": "image/webp", ".pdf": "application/pdf" };

const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const RAIZ = path.resolve(__dirname, "..", "..");

// -----------------------------------------------------------------------------
// LOGIN AUTOMATICO (pedido do Yan, 27/11/2026: "nao quero ter que ficar logando")
// O login de 24 h (x-ca-auth) o site renova sozinho, mas a sessao de fundo
// (x-ca-session-id) tem prazo FIXO de ~84 h desde o login (medido 23-27/11/2026):
// vence e exige e-mail e senha de novo. Com as credenciais no .env, o robo entra
// sozinho (tela login.contaazul.com: e-mail, senha, "Entrar") e renova antes de
// vencer. Credenciais so no .env (fora do git), nunca em log nem em mensagem.
// Senha recusada: para de tentar (evita bloquear a conta) ate o .env mudar.
// -----------------------------------------------------------------------------
const LOGIN = "login.contaazul.com";

function credenciaisDoRobo(conta = "teste") {
    const { carregarEnv } = require("../env");
    const env = carregarEnv(RAIZ);
    const prefixo = conta === "oficial" ? "CONTA_AZUL_ROBO_OFICIAL" : "CONTA_AZUL_ROBO_TESTE";
    const email = String(env[`${prefixo}_EMAIL`] || "").trim();
    const senha = String(env[`${prefixo}_SENHA`] || "");
    return email && senha ? { email, senha, assinatura: require("crypto").createHash("sha256").update(`${email}\n${senha}`).digest("hex") } : null;
}

/** Pasta do perfil do navegador de cada conta (a de teste e a pasta original). */
function perfilDaConta(conta = "teste") {
    return conta === "oficial" ? `${navegador.PERFIL_PADRAO}-oficial` : navegador.PERFIL_PADRAO;
}

/** Anexo no formato que o site envia para "Forma do anexo: Link" + "Tipo: Outros". */
function anexoPorLink(url, descricao = "Foto da nota") {
    return { name: null, reference: null, url: String(url), description: String(descricao || "Foto da nota").slice(0, 255), type: "OTHERS", contentType: "URL" };
}

/** Anexo no formato que o site envia para "Forma do anexo: Arquivo" + "Tipo: Outros". */
function anexoPorArquivo(nome, idArquivo, descricao = null) {
    return { name: String(nome), reference: String(idArquivo), url: null, description: descricao ? String(descricao).slice(0, 255) : null, type: "OTHERS", contentType: "FILE" };
}

/** So os campos que o site reenvia de um anexo que ja existe. */
function anexoExistente(anexo) {
    return { name: anexo.name ?? null, id: anexo.id, reference: anexo.reference ?? null, url: anexo.url ?? null, description: anexo.description ?? null, type: anexo.type, contentType: anexo.contentType };
}

const mesmoAnexo = (a, novo) => (novo.contentType === "URL" ? a.contentType === "URL" && a.url === novo.url : a.contentType === "FILE" && a.name === novo.name);

/**
 * Lista a enviar: os anexos vivos que ja existem + o novo. Devolve null quando
 * o mesmo link (ou um arquivo com o mesmo nome) ja esta anexado.
 */
function listaComNovo(existentes, novo) {
    const vivos = (existentes || []).filter((anexo) => !anexo.deletedAt);
    if (vivos.some((anexo) => mesmoAnexo(anexo, novo))) return null;
    return [...vivos.map(anexoExistente), novo];
}

/**
 * JavaScript que roda dentro da pagina logada. `novo` e o anexo por link, ou o
 * anexo por arquivo sem `reference` (o arquivo vai em `arquivo`: { base64, tipo }
 * e so e enviado ao site depois de conferido o lancamento). `valor` confere
 * que o lancamento aberto e o que foi criado. Devolve { ok, ... }.
 */
function scriptDeAnexar(eventoId, novo, { valor = null, arquivo = null } = {}) {
    return `(async () => {
        const base = ${JSON.stringify(`${SERVICO}/${eventoId}`)};
        const novo = ${JSON.stringify(novo)};
        const valor = ${JSON.stringify(valor == null ? null : Math.round(Number(valor) * 100))};
        const arquivo = ${JSON.stringify(arquivo)};
        const cab = { Accept: 'application/json' };
        const existente = ${anexoExistente.toString()};
        const mesmo = ${mesmoAnexo.toString()};
        const ler = async () => {
            const r = await fetch(base, { credentials: 'include', headers: cab });
            const texto = await r.text();
            let corpo = null; try { corpo = JSON.parse(texto); } catch (_) { /* nao e JSON */ }
            return { http: r.status, corpo, texto: texto.slice(0, 300) };
        };
        for (let tentativa = 0; tentativa < 2; tentativa += 1) {
            const atual = await ler();
            if (atual.http !== 200 || !atual.corpo) return { ok: false, http: atual.http, erro: atual.http === 404 ? 'lançamento não encontrado na empresa logada no site' : atual.texto };
            if (valor != null && Math.round(Number(atual.corpo.value) * 100) !== valor) return { ok: false, erro: 'o lançamento aberto no site não é o que foi criado (valor diferente)' };
            const vivos = (atual.corpo.attachments || []).filter((a) => !a.deletedAt);
            const igual = vivos.find((a) => mesmo(a, novo));
            if (igual) return { ok: true, ja_tinha: true, anexo_id: igual.id };
            if (arquivo && !novo.reference) {
                const bytes = Uint8Array.from(atob(arquivo.base64), (c) => c.charCodeAt(0));
                const form = new FormData();
                form.append('file', new Blob([bytes], { type: arquivo.tipo }), novo.name);
                const envio = await fetch(${JSON.stringify(ARQUIVOS)}, { method: 'POST', credentials: 'include', body: form });
                const texto = await envio.text();
                let dados = null; try { dados = JSON.parse(texto); } catch (_) { /* nao e JSON */ }
                if (!envio.ok || !dados || !dados.id) return { ok: false, http: envio.status, erro: 'o site não aceitou o arquivo: ' + texto.slice(0, 200) };
                if (dados.size !== bytes.length) return { ok: false, erro: 'o arquivo chegou ao site com tamanho diferente' };
                novo.reference = dados.id;
            }
            const r = await fetch(base, { method: 'PATCH', credentials: 'include', headers: { ...cab, 'Content-Type': 'application/json' },
                body: JSON.stringify({ version: atual.corpo.version, attachments: [...vivos.map(existente), novo] }) });
            if ((r.status === 409 || r.status === 412) && tentativa === 0) continue;
            if (!r.ok) return { ok: false, http: r.status, erro: (await r.text()).slice(0, 300) };
            const depois = await ler();
            const gravado = ((depois.corpo && depois.corpo.attachments) || []).find((a) => !a.deletedAt && mesmo(a, novo));
            return gravado ? { ok: true, anexo_id: gravado.id, versao: depois.corpo.version, outros_anexos: vivos.length }
                : { ok: false, erro: 'o site respondeu que salvou, mas o anexo não apareceu na releitura' };
        }
        return { ok: false, erro: 'o lançamento foi alterado por outra pessoa durante a gravação' };
    })()`;
}

/**
 * Robo ligado ao navegador proprio de uma conta. `verificar` confere a sessao e
 * a empresa logada (abre a janela se estiver fechada); `anexarArquivo` e
 * `anexarLink` gravam o anexo no lancamento.
 */
function criarRobo({ conta = "teste", perfil = perfilDaConta(conta), navegadorExe = null, esconderJanela = true,
    credenciais = () => credenciaisDoRobo(conta) } = {}) {
    let sessao = null;
    let emUso = 0;
    let ultimoUso = 0;
    let ultimaRecarga = Date.now();
    let vigiaAtual = null;
    let loginRecusado = null; // assinatura das credenciais que o site recusou
    let ultimaTentativaLogin = 0;
    let ultimoLoginAuto = null; // { ok, motivo, em }

    const noPainel = (abas) => abas.find((a) => a.url.startsWith(SITE) && a.url.length > SITE.length) || null;

    /**
     * Entra sozinho com o e-mail e a senha do .env (CONTA_AZUL_ROBO_<CONTA>_EMAIL/_SENHA).
     * Leva uma aba do Conta Azul para a tela de login se precisar, digita, clica em
     * "Entrar" e espera o painel. Devolve { ok, motivo }. Nunca mostra a janela.
     */
    async function entrarSozinho(porta) {
        const cred = credenciais();
        const registrar = (r) => { ultimoLoginAuto = { ...r, em: new Date().toISOString() }; return r; };
        if (!cred) return registrar({ ok: false, motivo: `login automático desligado: falta CONTA_AZUL_ROBO_${conta.toUpperCase()}_EMAIL e _SENHA no .env` });
        if (loginRecusado === cred.assinatura) return registrar({ ok: false, motivo: "o Conta Azul recusou o e-mail ou a senha do .env; corrija o .env" });
        if (Date.now() - ultimaTentativaLogin < 3 * 60000) return registrar({ ok: false, motivo: "login automático tentado há menos de 3 minutos" });
        ultimaTentativaLogin = Date.now();
        try {
            let abas = await navegador.listarAbas(porta);
            if (!abas.some((a) => a.url.includes(LOGIN))) {
                const qualquer = abas.find((a) => /contaazul\.com/.test(a.url)) || abas.find((a) => a.type === "page") || abas[0];
                if (!qualquer) return registrar({ ok: false, motivo: "janela do robô sem aba" });
                const s = await navegador.conectar(porta, { aba: qualquer });
                try { await s.navegar(SITE, { esperaMs: 20000 }); } finally { s.fechar(); }
                const ate = Date.now() + 20000;
                while (Date.now() < ate) {
                    abas = await navegador.listarAbas(porta);
                    if (abas.some((a) => a.url.includes(LOGIN))) break;
                    if (noPainel(abas)) return registrar({ ok: true, motivo: "já estava logado" });
                    await esperar(1000);
                }
            }
            const aba = abas.find((a) => a.url.includes(LOGIN));
            if (!aba) return registrar({ ok: false, motivo: "a tela de login não abriu" });
            const s = await navegador.conectar(porta, { aba });
            try {
                const pronta = await s.avaliar(`(async () => { for (let i = 0; i < 80; i += 1) {
                    if (document.querySelector('input[type=email]') && document.querySelector('input[type=password]')) return true;
                    await new Promise((r) => setTimeout(r, 250)); } return false; })()`);
                if (!pronta) return registrar({ ok: false, motivo: "a tela de login mudou (não achei e-mail e senha)" });
                // Digita como teclado (Input.insertText): a senha nunca vai num script da pagina.
                const digitar = async (seletor, texto) => {
                    await s.avaliar(`(() => { const el = document.querySelector(${JSON.stringify(seletor)});
                        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                        el.focus(); set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                    await s.enviar("Input.insertText", { text: texto });
                    await s.avaliar(`(() => { const el = document.querySelector(${JSON.stringify(seletor)});
                        el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('blur', { bubbles: true })); return true; })()`);
                };
                await digitar("input[type=email]", cred.email);
                await digitar("input[type=password]", cred.senha);
                const clicou = await s.avaliar(`(() => { const b = [...document.querySelectorAll('button[type=submit], button')].find((x) => /^\\s*entrar\\s*$/i.test(x.innerText || ''))
                    || document.querySelector('button[type=submit]'); if (!b) return false; b.click(); return true; })()`);
                if (!clicou) return registrar({ ok: false, motivo: "não achei o botão Entrar" });
                const limite = Date.now() + 45000;
                while (Date.now() < limite) {
                    await esperar(1000);
                    if (noPainel(await navegador.listarAbas(porta))) return registrar({ ok: true, motivo: "entrou sozinho" });
                }
                const texto = String(await s.avaliar("document.body ? document.body.innerText.slice(0, 800) : ''").catch(() => ""));
                if (/inv[aá]lid|incorret|n[aã]o confere|errad|n[aã]o encontrad/i.test(texto)) {
                    loginRecusado = cred.assinatura;
                    return registrar({ ok: false, motivo: "o Conta Azul recusou o e-mail ou a senha do .env; corrija o .env" });
                }
                if (/c[oó]digo|verifica[cç][aã]o|autentica[cç][aã]o|duas etapas/i.test(texto)) return registrar({ ok: false, motivo: "o Conta Azul pediu um código de verificação (precisa de uma pessoa)" });
                return registrar({ ok: false, motivo: "cliquei em Entrar mas o painel não abriu em 45 s" });
            } finally { s.fechar(); }
        } catch (erro) {
            return registrar({ ok: false, motivo: `erro no login automático: ${erro.message}` });
        }
    }

    /** Frase curta do ultimo login automatico (para as mensagens de erro). */
    const motivoLogin = () => (ultimoLoginAuto && !ultimoLoginAuto.ok ? ` (login automático: ${ultimoLoginAuto.motivo})` : "");

    /**
     * Sessao caiu (token de 24 h venceu): antes de pedir login, leva a aba de
     * volta ao site e espera ~30 s. Com a sessao de fundo (x-ca-session-id)
     * ainda valida, o proprio site entra de novo sozinho. true = voltou ao site.
     */
    async function renovar(porta) {
        try {
            const abas = await navegador.listarAbas(porta);
            const aba = abas.find((a) => /contaazul\.com/.test(a.url)) || abas.find((a) => a.type === "page") || abas[0];
            if (!aba) return false;
            const s = await navegador.conectar(porta, { aba });
            try { await s.navegar(SITE, { esperaMs: 20000 }); } finally { s.fechar(); }
            const limite = Date.now() + 30000;
            while (Date.now() < limite) {
                const agora = await navegador.listarAbas(porta);
                if (agora.some((a) => a.url.startsWith(SITE) && a.url.length > SITE.length)) return true;
                // Caiu na tela de login: a sessao de fundo venceu, nao adianta esperar.
                if (agora.some((a) => a.url.includes(LOGIN))) break;
                await esperar(1000);
            }
        } catch (_) { /* segue: precisa de login */ }
        // Sessao de fundo vencida: entra sozinho com o e-mail e a senha do .env.
        return (await entrarSozinho(porta)).ok;
    }

    async function pagina({ mostrar = true } = {}) {
        // Janela fechada ou aba que saiu do site (ex.: caiu no login): liga de novo.
        if (sessao && !sessao.fechada()) {
            const url = await sessao.avaliar("location.href").catch(() => "");
            if (String(url).startsWith(SITE)) return sessao;
        }
        if (sessao) { sessao.fechar(); sessao = null; }
        const { porta, reaproveitado } = await navegador.abrir({ perfil, navegador: navegadorExe, url: SITE, escondida: esconderJanela });
        // Some da barra de tarefas ja na abertura (antes so sumia depois do site carregar).
        if (esconderJanela && !reaproveitado) await navegador.esconderJanela(perfil);
        let abas = await navegador.listarAbas(porta);
        if (!abas.some((aba) => /contaazul\.com/.test(aba.url))) { await navegador.novaAba(porta, SITE); }
        // O site redireciona sozinho: para o painel (logado) ou para o login.
        const limite = Date.now() + (reaproveitado ? 4000 : 20000);
        let alvo = null;
        while (Date.now() < limite) {
            abas = await navegador.listarAbas(porta);
            alvo = abas.find((aba) => aba.url.startsWith(SITE) && aba.url.length > SITE.length);
            if (alvo) break;
            await esperar(500);
        }
        // Caiu no login: tenta renovar sozinho antes de incomodar a pessoa.
        if (!alvo && await renovar(porta)) {
            abas = await navegador.listarAbas(porta);
            alvo = abas.find((aba) => aba.url.startsWith(SITE) && aba.url.length > SITE.length) || null;
        }
        if (!alvo) {
            const noLogin = abas.some((aba) => aba.url.includes("login.contaazul.com"));
            // Precisa da pessoa (login): a janela, que fica escondida, aparece na tela
            // (so no envio; o vigia de fundo nunca mostra — avisa pela Central).
            if (esconderJanela && mostrar) await navegador.mostrarJanela(perfil);
            throw new Error(noLogin ? `Robô sem login no Conta Azul (conta ${conta})${motivoLogin()}: a janela do robô apareceu na tela — entre com o usuário nela e envie de novo.`
                : `A janela do robô (conta ${conta}) não abriu o Conta Azul. Abra-a pelo ícone verde perto do relógio (Robô do Conta Azul) e entre com o usuário.`);
        }
        sessao = await navegador.conectar(porta, { aba: alvo });
        // Janela/aba recem-aberta: espera o site terminar de carregar antes de usar
        // (chamada feita no meio do carregamento e abortada pelo proprio site).
        const pronta = Date.now() + 15000;
        while (Date.now() < pronta) {
            const estado = await sessao.avaliar("document.readyState").catch(() => null);
            if (estado === "complete") break;
            await esperar(500);
        }
        // Logado e pronto: some da tela e da barra de tarefas (continua funcionando).
        if (esconderJanela) await navegador.esconderJanela(perfil);
        return sessao;
    }

    /** Confere a sessao e, se informada, a empresa logada na janela. Nao grava nada. */
    async function verificar({ empresaId = null, mostrar = true } = {}) {
        // Logo depois de abrir a janela, o site ainda redireciona (painel, troca de
        // empresa...) e a conferencia podia cair no meio: dava "nao conseguiu falar
        // com o Conta Azul" mesmo com tudo certo (13/11/2026). Tenta por ~15 s antes
        // de desistir. Falta de login continua saindo na hora (vem de pagina()).
        let r = { http: 0 };
        for (let tentativa = 0; tentativa < 6; tentativa += 1) {
            const s = await pagina({ mostrar });
            // Sessao vencida: o servidor redireciona para login.contaazul.com, e o fetch
            // comum falhava como se fosse falta de internet (19/11/2026). Com redirect
            // 'manual' o redirecionamento aparece e vira "sessao expirou".
            r = await s.avaliar(`fetch(${JSON.stringify(USUARIO)}, { credentials: 'include', redirect: 'manual', headers: { Accept: 'application/json' } })
                .then(async (resp) => resp.type === 'opaqueredirect' ? { http: 401, login: true }
                    : ({ http: resp.status, dados: resp.ok ? await resp.json().catch(() => null) : null })).catch(() => ({ http: 0 }))`)
                .catch(() => ({ http: 0 })); // pagina recarregou no meio: tenta de novo
            if (r.http !== 0) break;
            await esperar(2500);
        }
        if (r.http === 0) throw new Error(`A janela do robô (conta ${conta}) não conseguiu falar com o Conta Azul (sem internet ou página fora do site).`);
        if (r.http !== 200 || !r.dados?.idEmpresa) {
            // Token vencido: recarrega o site (ele renova com a sessao de fundo) e confere de novo.
            const porta = await navegador.portaAberta(perfil);
            if (porta && await renovar(porta)) {
                if (sessao) { sessao.fechar(); sessao = null; }
                const s = await pagina({ mostrar });
                r = await s.avaliar(`fetch(${JSON.stringify(USUARIO)}, { credentials: 'include', redirect: 'manual', headers: { Accept: 'application/json' } })
                    .then(async (resp) => resp.type === 'opaqueredirect' ? { http: 401 } : ({ http: resp.status, dados: resp.ok ? await resp.json().catch(() => null) : null })).catch(() => ({ http: 0 }))`)
                    .catch(() => ({ http: 0 }));
            }
        }
        if (r.http !== 200 || !r.dados?.idEmpresa) {
            // Precisa da pessoa: leva a janela para o login e mostra na tela.
            try { await sessao?.navegar(SITE, { esperaMs: 15000 }); } catch (_) { /* segue para mostrar */ }
            if (esconderJanela && mostrar) await navegador.mostrarJanela(perfil);
            throw new Error(`A sessão do robô no Conta Azul expirou (conta ${conta})${motivoLogin()}: a janela do robô apareceu na tela — entre com o usuário nela e envie de novo.`);
        }
        const logada = String(r.dados.idEmpresa);
        if (empresaId && logada !== String(empresaId)) {
            throw new Error(`A janela do robô (conta ${conta}) está logada na empresa ${logada}, e o envio é para a empresa ${empresaId}. Entre com o usuário da empresa certa nessa janela.`);
        }
        return { ok: true, empresa_id: logada, usuario: r.dados.nome || null };
    }

    async function anexar(eventoId, novo, opcoes) {
        if (!ID_EVENTO.test(String(eventoId || ""))) return { ok: false, erro: "id do lançamento inválido" };
        try {
            const s = await pagina();
            return await s.avaliar(scriptDeAnexar(eventoId, novo, opcoes));
        } catch (erro) {
            return { ok: false, erro: erro.message };
        }
    }

    async function anexarLink(eventoId, { url, descricao = "Foto da nota", valor = null } = {}) {
        if (!/^https:\/\//.test(String(url || ""))) return { ok: false, erro: "link da foto inválido" };
        return { tipo: "link", ...await anexar(eventoId, anexoPorLink(url, descricao), { valor }) };
    }

    /** Envia a imagem ao site e grava como anexo (Forma: Arquivo, Tipo: Outros). */
    async function anexarArquivo(eventoId, { arquivo, nome = null, descricao = null, valor = null } = {}) {
        let bytes;
        try { bytes = fs.readFileSync(arquivo); } catch (_) { return { tipo: "arquivo", ok: false, erro: "foto não encontrada no programa" }; }
        const tipo = TIPOS[path.extname(nome || arquivo).toLowerCase()];
        if (!tipo) return { tipo: "arquivo", ok: false, erro: "formato de foto não aceito" };
        if (!bytes.length || bytes.length > TAMANHO_MAXIMO) return { tipo: "arquivo", ok: false, erro: "foto vazia ou maior que 10 MB" };
        const novo = anexoPorArquivo(nome || path.basename(arquivo), "", descricao);
        novo.reference = null;
        return { tipo: "arquivo", nome: novo.name, ...await anexar(eventoId, novo, { valor, arquivo: { base64: bytes.toString("base64"), tipo } }) };
    }

    /** Roda um script de cadastro dentro da pagina. Nunca lanca erro: devolve { ok, ... }. */
    async function cadastrar(script) {
        try { return await (await pagina()).avaliar(script); } catch (erro) { return { ok: false, erro: erro.message }; }
    }

    /**
     * Cadastra uma categoria de despesa pelo site (a API publica nao cria
     * categoria). Usado so para a conta de teste ficar com os mesmos nomes da
     * oficial. Se ja existir uma com o mesmo nome, devolve a existente.
     */
    function criarCategoriaDespesa(nome) {
        return cadastrar(scriptDeCategoria(String(nome || "").trim()));
    }

    /** Cadastra uma conta financeira ("Outras contas") pelo site, com o nome dado. So para a conta de teste. */
    function criarContaFinanceira(nome) {
        return cadastrar(scriptDeContaFinanceira(String(nome || "").trim()));
    }

    function fechar() { if (sessao) { sessao.fechar(); sessao = null; } }

    /** Validade (horas) dos cookies de login — so nome e prazo, nunca o valor. */
    async function validade() {
        try {
            const { cookies } = await sessao.enviar("Network.getAllCookies");
            const horas = (nome) => {
                const c = cookies.find((x) => x.name === nome && /contaazul\.com$/.test(x.domain));
                return c && c.expires > 0 ? Math.round(((c.expires * 1000 - Date.now()) / 3600000) * 10) / 10 : null;
            };
            return { token_h: horas("x-ca-auth"), sessao_h: horas("x-ca-session-id") };
        } catch (_) { return {}; }
    }

    /**
     * Vigia de fundo (vigia-robo.js): mantem a janela aberta, ESCONDIDA e logada.
     * Recarrega o site de tempos em tempos (o site renova o login sozinho) e, se
     * a sessao cair, tenta renovar sem mostrar nada. Nunca mostra a janela.
     * Nao mexe enquanto um envio usa o robo.
     */
    /**
     * Sai e entra de novo (apaga os cookies de login e usa e-mail/senha do .env):
     * a sessao de fundo nao se renova sozinha, entao o robo renova antes de ela vencer.
     */
    async function relogar() {
        const porta = await navegador.portaAberta(perfil);
        if (!porta || !sessao || sessao.fechada()) return { ok: false, motivo: "janela do robô fechada" };
        const { cookies } = await sessao.enviar("Network.getAllCookies");
        for (const c of cookies.filter((x) => /contaazul\.com$/.test(x.domain) && ["x-ca-auth", "x-ca-session-id"].includes(x.name))) {
            await sessao.enviar("Network.deleteCookies", { name: c.name, domain: c.domain, path: c.path });
        }
        sessao.fechar(); sessao = null;
        ultimaTentativaLogin = 0; // renovacao planejada: pode tentar ja
        return entrarSozinho(porta);
    }

    async function manterViva({ recarregarMs = 2 * 60 * 60 * 1000, renovarAntesH = 3 } = {}) {
        if (emUso > 0 || vigiaAtual || Date.now() - ultimoUso < 60000) return { ok: true, pulou: "robô em uso" };
        let terminar;
        vigiaAtual = new Promise((resolve) => { terminar = resolve; });
        try {
            if (Date.now() - ultimaRecarga > recarregarMs && sessao && !sessao.fechada()) {
                try { await sessao.navegar(SITE, { esperaMs: 20000 }); } catch (_) { /* confere abaixo */ }
                ultimaRecarga = Date.now();
            }
            const r = await verificar({ mostrar: false });
            let prazo = await validade();
            // Token perto de vencer: recarrega o site para ele renovar antes de cair.
            if (prazo.token_h !== null && prazo.token_h !== undefined && prazo.token_h < 2 && sessao && !sessao.fechada()) {
                try { await sessao.navegar(SITE, { esperaMs: 20000 }); ultimaRecarga = Date.now(); } catch (_) { /* proxima rodada tenta */ }
                prazo = { ...await validade(), recarregou: true };
            }
            // Sessao de fundo (prazo fixo desde o login) perto do fim: renova o login antes de cair.
            if (prazo.sessao_h !== null && prazo.sessao_h !== undefined && prazo.sessao_h < renovarAntesH && credenciais()) {
                const antes = prazo.sessao_h;
                const relogin = await relogar();
                if (relogin.ok) await pagina({ mostrar: false });
                prazo = { ...await validade(), relogou: relogin.ok, relogin_motivo: relogin.motivo, sessao_antes_h: antes };
                if (!relogin.ok) return { ok: false, erro: `Não consegui renovar o login do robô sozinho (conta ${conta}): ${relogin.motivo}`, ...prazo };
            }
            if (esconderJanela) await navegador.esconderJanela(perfil);
            const venceEm = prazo.sessao_h ? new Date(Date.now() + prazo.sessao_h * 3600000).toISOString() : null;
            return { ...r, ...prazo, sessao_vence_em: venceEm, login_automatico: Boolean(credenciais()), ultimo_login_auto: ultimoLoginAuto };
        } catch (erro) {
            return { ok: false, erro: erro.message };
        } finally {
            vigiaAtual = null;
            terminar();
        }
    }

    /** Marca o robo em uso (o vigia espera) enquanto a funcao roda. */
    const emUsoDe = (fn) => async (...args) => {
        emUso += 1;
        if (vigiaAtual) await vigiaAtual; // o vigia termina a conferencia antes do envio usar a janela
        try { return await fn(...args); } finally { emUso -= 1; ultimoUso = Date.now(); }
    };

    return {
        conta, verificar: emUsoDe(verificar), anexarLink: emUsoDe(anexarLink), anexarArquivo: emUsoDe(anexarArquivo),
        criarCategoriaDespesa: emUsoDe(criarCategoriaDespesa), criarContaFinanceira: emUsoDe(criarContaFinanceira), manterViva, fechar,
    };
}

// -----------------------------------------------------------------------------
// Cadastros pelo site (observados em 11/11/2026, conta de teste):
//   categoria: POST services.contaazul.com/app/finance/v2/categories { name, parentId, type: "EXPENSE" }
//              (grupos em GET search-engine-core/v1/financial/categories/view?type=EXPENSE)
//   conta:     POST services.contaazul.com/app/financial-accounts
//              { bankInstitutionCode: -20, name, initialBalance: 0, initialBalanceDate, type: "OTHERACCOUNT", active: true }
// -----------------------------------------------------------------------------
const GRUPOS_CATEGORIA = "https://services.contaazul.com/search-engine-core/v1/financial/categories/view?page=1&page_size=200&type=EXPENSE&searchTerm=";
const CATEGORIAS = "https://services.contaazul.com/app/finance/v2/categories";
const CONTAS = "https://services.contaazul.com/app/financial-accounts";
const CONTAS_LISTA = "https://services.contaazul.com/finance-pro/v1/financial-accounts?page_size=1000&active_only=false&page=1";

/** Grupo onde a categoria nova entra: as de veiculo (com placa, manutencao, gerador) em "Veículos"; o resto em "Vendas e Serviços". */
function grupoDaCategoria(nome) {
    return /[A-Z]{3}-?\d[A-Z0-9]\d{2}\b|ve[ií]culo|manuten|gerador|combust/i.test(String(nome || "")) ? "veiculos" : "servicos";
}

function scriptDeCategoria(nome) {
    return `(async () => {
        const nome = ${JSON.stringify(nome)};
        if (!nome) return { ok: false, erro: 'categoria sem nome' };
        const igual = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
        const cab = { Accept: 'application/json', 'Content-Type': 'application/json' };
        const lista = await fetch(${JSON.stringify(GRUPOS_CATEGORIA)}, { credentials: 'include', headers: cab });
        if (!lista.ok) return { ok: false, http: lista.status, erro: 'o site não listou as categorias' };
        const grupos = (await lista.json()).items || [];
        const todas = []; const andar = (itens) => { for (const i of itens || []) { todas.push(i); andar(i.children); } }; andar(grupos);
        const existente = todas.find((c) => igual(c.name, nome));
        if (existente) return { ok: true, ja_existia: true, id: existente.uuid, nome: existente.name };
        const alvo = ${JSON.stringify(grupoDaCategoria(nome))} === 'veiculos' ? /ve[ií]culos/i : /vendas e servi[cç]os/i;
        const grupo = grupos.find((g) => /^Despesas/i.test(String(g.name).replace(/^[\\d. ]+/, '')) && alvo.test(g.name)) || grupos.find((g) => alvo.test(g.name)) || grupos[0];
        if (!grupo) return { ok: false, erro: 'a conta não tem grupo de despesa para receber a categoria' };
        const r = await fetch(${JSON.stringify(CATEGORIAS)}, { method: 'POST', credentials: 'include', headers: cab, body: JSON.stringify({ name: nome, parentId: grupo.uuid, type: 'EXPENSE' }) });
        const texto = await r.text();
        let dados = null; try { dados = JSON.parse(texto); } catch (_) { /* nao e JSON */ }
        return r.ok && dados && dados.id ? { ok: true, id: dados.id, nome: dados.name, grupo: grupo.name } : { ok: false, http: r.status, erro: texto.slice(0, 200) };
    })()`;
}

function scriptDeContaFinanceira(nome) {
    return `(async () => {
        const nome = ${JSON.stringify(nome)};
        if (!nome) return { ok: false, erro: 'conta financeira sem nome' };
        const igual = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
        const cab = { Accept: 'application/json', 'Content-Type': 'application/json' };
        const lista = await fetch(${JSON.stringify(CONTAS_LISTA)}, { credentials: 'include', headers: cab });
        if (!lista.ok) return { ok: false, http: lista.status, erro: 'o site não listou as contas financeiras' };
        const existente = ((await lista.json()).items || []).find((c) => igual(c.name, nome));
        if (existente) return { ok: true, ja_existia: true, id: existente.id, nome: existente.name };
        const r = await fetch(${JSON.stringify(CONTAS)}, { method: 'POST', credentials: 'include', headers: cab,
            body: JSON.stringify({ bankInstitutionCode: -20, name: nome, initialBalance: 0, initialBalanceDate: '2025-01-01', type: 'OTHERACCOUNT', active: true }) });
        const texto = await r.text();
        let dados = null; try { dados = JSON.parse(texto); } catch (_) { /* nao e JSON */ }
        return r.ok && dados && dados.id ? { ok: true, id: dados.id, nome: dados.name } : { ok: false, http: r.status, erro: texto.slice(0, 200) };
    })()`;
}

module.exports = { criarRobo, credenciaisDoRobo, perfilDaConta, anexoPorLink, anexoPorArquivo, anexoExistente, listaComNovo, scriptDeAnexar, scriptDeCategoria, scriptDeContaFinanceira, grupoDaCategoria, SITE, SERVICO, ARQUIVOS };
