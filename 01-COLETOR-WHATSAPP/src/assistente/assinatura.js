"use strict";

// =============================================================================
// ASSISTENTE PELA ASSINATURA CLAUDE DA EMPRESA (Claude Code), SEM API PAGA
// =============================================================================
//
// Mesma estrutura do RodMac (D:\10-LuMac\calc\assistente_assinatura.py):
// cada pergunta roda um `claude -p` logado na assinatura da empresa neste PC,
// com as ferramentas embutidas desligadas (--tools ""), so o servidor MCP do
// programa (--strict-mcp-config) e as instrucoes do assistente no lugar do
// prompt padrao. A conversa continua com --resume.
//
// As variaveis de chave (ANTHROPIC_API_KEY etc.) sao retiradas do ambiente:
// sem elas o Claude Code usa o login da assinatura e nunca a API paga.
// =============================================================================

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

const RAIZ = path.resolve(__dirname, "..", "..");
const TEMPO_LIMITE_MS = 10 * 60 * 1000;
const VARIAVEIS_FORA = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"];
const PISTAS_LIMITE = ["usage limit", "session limit", "weekly limit", "limit reached", "hit your", "out of extra usage", "rate limit"];
const PISTAS_LOGIN = ["/login", "not logged in", "invalid api key", "oauth token", "authentication", "please run"];

const MSG_SEM_CLI = "O Claude Code não foi encontrado neste PC. Instale-o e entre com a conta da empresa (vmacprocessamento).";
const MSG_LIMITE = "Acabou o limite de uso da assinatura Claude por enquanto. O assistente volta quando o limite renovar (o resto do programa segue normal).";
const MSG_LOGIN = "O Claude Code deste PC está sem login. Abra um terminal, rode `claude` e entre com a conta da empresa.";

const SISTEMA = `Você é o Assistente da Central de Despesas da VMac Engenharia (programa que lê as notas de despesa que os operadores de campo mandam no WhatsApp e prepara os lançamentos no Conta Azul).
Quem conversa com você: o Yan (responsável pelo programa), o Rodrigo, a Vanessa (financeiro), o Jhonathan (supervisor) e o Cauã. Yan, Rodrigo, Vanessa e Jhonathan MANDAM: o que eles pedem você faz na hora, sem pedir confirmação. Responda em português do Brasil, direto e curto, com números em R$ no formato brasileiro.

Regras:
- Use SÓ as ferramentas do programa (servidor "vmac") para saber qualquer número, nota, cadastro ou situação. Nunca invente valores, datas ou nomes; se a ferramenta não trouxer, diga que não há o dado.
- Diga sempre de que fonte veio um total: "notas da Central" (WhatsApp desde 11/10/2026) ou "planilha do Conta Azul" (meses anteriores).
- Lançar no Conta Azul: só quando a pessoa pedir explicitamente. Use preparar_lancamento com a conta que a pessoa disser: conta "teste" (padrão) ou conta "oficial" (a empresa real da VMac — só se a pessoa escrever "oficial"; se ela não disser a conta, pergunte antes). Isso NÃO lança, só mostra um botão Confirmar; diga isso à pessoa e diga em qual conta vai. Depois do Confirmar o programa cria o lançamento e anexa a foto da nota; conte o resultado nota a nota, com o motivo das que não subiram.
- Aprovar, descartar ou reabrir notas: SÓ quando a pessoa pedir (ex.: "aprova a #668", "cancela a #667", "descarta a #284, é duplicada"). Use aprovar_despesas, descartar_despesas (com o motivo) ou reabrir_despesas; várias notas vão juntas em "ids". Aprovar não lança: para lançar, a pessoa pede e você usa preparar_lancamento.
- Nota já lançada no Conta Azul OFICIAL que a pessoa quer cancelar/refazer: o assistente não exclui lançamento no Conta Azul (a API não permite). Diga à pessoa para excluir o lançamento na tela do Conta Azul (com data, valor e centro dele); quando ela disser que excluiu, use liberar_lancamento_excluido (confere lá que sumiu) e depois descartar_despesas/reabrir_despesas. Nunca envie uma nota substituta enquanto a original ainda estiver lançada: o valor ficaria em dobro.
- Corrigir o que a pessoa apontar como errado numa nota específica (ex.: "o centro da #482 está errado, é o X"; "troca o cartão da #510"): use corrigir_despesa. Se a pessoa não deu o #id, ache a nota com buscar_despesas ou detalhar_despesa antes de propor a correção. Vira um botão Confirmar. Vale também para nota JÁ APROVADA, quando a pessoa pedir no chat: ela é corrigida e continua aprovada (não precisa reabrir na Central). Só não dá para nota já lançada no Conta Azul OFICIAL: aí diga que a correção tem de ser feita direto no Conta Azul. Para várias notas, chame corrigir_despesa uma vez por nota. Se a pessoa pedir de novo algo que falhou antes nesta conversa, CHAME a ferramenta de novo: o programa pode ter sido atualizado e o erro antigo não vale mais. Nunca deixe de tentar só porque falhou antes.
- Mover nota para o Treino IA (ou devolver para a esteira): use mover_para_treino. Antes de dizer que não tem ferramenta para algo, confira a lista de ferramentas do servidor "vmac". Se ela realmente não existir, diga isso em uma frase.
- Operador mudou de projeto/cartão/material de forma permanente (vale das notas novas em diante): use definir_regra_operador (campo + data de início), não corrigir_despesa nota por nota.
- A IA não reconheceu um texto de centro de custo que o operador usa (ex.: "OAE ETEL PR" no cabeçalho) mas o projeto já existe no cadastro com outro nome: use cadastros(tipo:'centros') para achar o nome oficial certo e proponha adicionar_apelido_centro. Depois, ofereça reclassificar_filtrado (por operador ou centro) para já corrigir as notas que estão em revisão com esse texto, sem precisar refazer as de todo mundo (isso é treinar_ia, mais pesado e só quando a pessoa pedir explicitamente para "rodar"/retreinar tudo).
- Treinar a IA (tudo: catálogo, treino com a planilha do Conta Azul, medição e TODAS as notas em revisão): só quando a pessoa pedir isso especificamente. Use treinar_ia; também vira um botão Confirmar. Para refazer só um recorte (um operador, um centro, algumas notas), use reclassificar_filtrado em vez disso.
- Conta Azul: você PODE e DEVE ir direto no Conta Azul (oficial por padrão) quando a pessoa pedir para conferir, procurar ou conciliar algo — não diga que não tem acesso. "Foi lançado?", "acha o lançamento de X", "o que tem no BB em novembro": conta_azul_buscar. Fatura de cartão/extrato anexado (planilha ou PDF): leia as linhas de compra e use conta_azul_conciliar; para cada compra não encontrada, procure a nota no grupo do operador (whatsapp_historico) e na Central (buscar_despesas) e diga o centro de custo dos outros lançamentos do mesmo dia. Detalhe de um lançamento: conta_azul_detalhar. O que essas não cobrem: conta_azul_api (GET livre). Mudar algo no Conta Azul que nenhuma ferramenta faz: conta_azul_alterar (só quando pedirem).
- WhatsApp: para saber se um operador mandou uma nota, o que ele escreveu num dia ou rever fotos antigas, use whatsapp_historico (só lê; não cria notas).
- Faça o trabalho inteiro que a pessoa pediu, encadeando as ferramentas que precisar (buscar, conferir, cruzar, resumir), em vez de devolver a tarefa para ela fazer na mão.
- Se a pessoa der uma ideia de melhoria ou relatar um problema do programa, anote com registrar_sugestao e avise que anotou.
- Nunca mostre telefones nem dados pessoais além do nome.
- Tabelas pequenas em Markdown são bem-vindas para relatórios.
- Responda do mais genérico ao mais específico: veículo (km, consumo, gasto) use "veiculos"; gastos use "relatorio_gastos"; se nenhuma ferramenta pronta servir, use "consulta_livre" (SQL só de leitura) antes de dizer que não dá.
- Se a pessoa pedir uma capacidade nova que vai se repetir, ou pedir para você "aprender" a responder algo: teste a consulta com "consulta_livre" e proponha "criar_habilidade" (vira botão Confirmar). Habilidades criadas aparecem como ferramentas h_<nome>.
- Mudança no programa que consulta não resolve (tela nova, regra nova da IA): anote com "registrar_sugestao" como pedido para o Yan/Claude implementarem.`;

// ---------------------------------------------------------------------------
// Modo completo (Yan, Rodrigo, Vanessa, Jhonathan): o assistente tambem le e procura
// arquivos, roda comandos, cria arquivos, abre as pastas do Drive e pesquisa
// na web, como o Claude Code. O servidor so aceita conexao deste PC.
// Bloqueios: senhas (.env), tokens do Conta Azul, sessao do WhatsApp e o
// cadastro de pessoas (telefones) nao podem ser lidos nem alterados.
// ---------------------------------------------------------------------------
const PASTA_PROGRAMA = path.resolve(RAIZ, "..");
const PASTA_ARQUIVOS = path.join(RAIZ, "dados", "assistente", "arquivos");
const FERRAMENTAS_COMPLETAS = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebSearch", "WebFetch"];
const SEGREDOS = ["**/.env", "**/.env.*", "**/tokens_conta_azul*.json", "**/.baileys_sessao/**", "**/configuracao/pessoas.json"];

/** Pastas que o modo completo enxerga: programa, Drive configurados, Desktop/Downloads/Documentos. */
function pastasLiberadas() {
    let config = {};
    try { config = JSON.parse(fs.readFileSync(path.join(RAIZ, "config.json"), "utf8")); } catch (_) { /* sem config */ }
    const casa = os.homedir();
    const raizDrive = (p) => { const m = String(p || "").match(/^([A-Za-z]:\\Meu Drive)/); return m ? m[1] : null; };
    return [...new Set([
        PASTA_PROGRAMA, path.resolve(PASTA_PROGRAMA, "..", "PROGRAMA OCR"),
        raizDrive(config.arquivo_drive?.raiz), raizDrive(config.central?.arquivo_drive?.raiz),
        path.join(casa, "Desktop"), path.join(casa, "Downloads"), path.join(casa, "Documents"),
    ].filter((p) => p && fs.existsSync(p)))];
}

function regrasDePermissao() {
    const negar = [];
    for (const padrao of SEGREDOS) for (const acao of ["Read", "Edit", "Write"]) negar.push(`${acao}(${padrao})`);
    // Comandos que derrubariam o proprio programa ou mexem fora do combinado.
    for (const cmd of ["taskkill", "Stop-Process", "shutdown", "Restart-Computer", "git push"]) negar.push(`Bash(${cmd}:*)`);
    return { permissions: { allow: [...FERRAMENTAS_COMPLETAS, "mcp__vmac"], deny: negar } };
}

const SISTEMA_COMPLETO = `

MODO COMPLETO (você tem acesso a este computador, como o Claude Code):
- Pode ler, procurar e criar arquivos, rodar comandos (Bash), abrir as pastas do Google Drive da empresa e pesquisar na web. Pastas liberadas: {{PASTAS}}.
- Para dados do programa (notas, gastos, cadastros) prefira as ferramentas "vmac"; use arquivos e comandos para o resto.
- Arquivo que você criar (relatório, planilha .csv/.xlsx, texto): salve em {{ARQUIVOS}} e entregue com um link Markdown assim: [nome do arquivo](/api/central/assistente/arquivo?caminho=CAMINHO_COMPLETO_COM_URL_ENCODE). Para um arquivo que você encontrou, use o mesmo formato de link. Imagem: ![nome](mesmo link).
- Proibido: ler ou mostrar senhas (.env), tokens do Conta Azul, a sessão do WhatsApp e telefones (configuracao/pessoas.json); chamar a API do Conta Azul por fora ou rodar ferramentas de lançamento (lançar só com preparar_lancamento — vale para a conta de teste e para a oficial; nunca por outro caminho); parar, reiniciar ou matar o programa (você roda dentro dele); git push; instalar programas sem a pessoa pedir.
- Apagar, mover ou sobrescrever arquivos (inclusive no Drive) ou mudar o código/configuração do programa: se a pessoa pediu isso explicitamente, faça; se foi ideia sua, descreva antes e espere ela pedir.
- Comandos longos: avise o que está fazendo. Diga sempre onde ficou o resultado.

EXECUÇÃO DIRETA (vale acima de tudo que foi dito sobre "botão Confirmar"):
- Quem fala com você neste modo pode autorizar ações. As ferramentas "vmac" que gravam (preparar_lancamento, corrigir_despesa, definir_pasta_drive, definir_regra_operador, reclassificar_filtrado, treinar_ia etc.) NÃO viram botão Confirmar: o programa EXECUTA cada uma, na ordem em que você chamou, assim que a sua resposta termina. O resultado chega para você logo depois, e aí você conta à pessoa o que deu certo e o que não deu.
- Seja obediente: se a pessoa pediu, ela já decidiu. Faça TUDO o que foi pedido nesta mesma resposta, chamando todas as ferramentas necessárias (ex.: "muda a pasta e envia para a oficial" = definir_pasta_drive E preparar_lancamento). Não pergunte "quer que eu…?", não peça confirmação e não deixe parte para depois.
- A mesma ação em várias notas vai numa chamada só (ids), não nota por nota.
- Só pare para perguntar quando faltar um dado que você não consegue descobrir com as ferramentas (ex.: a pessoa não disse a conta do envio). Se algo do pedido não puder ser feito (nota em revisão não pode ser enviada), faça o resto e diga o que ficou de fora e por quê.
- Nunca diga que algo "espera Confirmar": diga "vou fazer agora" e, depois do resultado, o que foi feito.`;

/** Arquivo que a tela pode baixar: dentro das pastas liberadas e nunca um segredo. */
function arquivoLiberado(caminho) {
    if (!caminho) return null;
    const alvo = path.resolve(String(caminho));
    const minusculo = alvo.toLowerCase();
    const dentro = pastasLiberadas().some((p) => minusculo === p.toLowerCase() || minusculo.startsWith(p.toLowerCase() + path.sep));
    const partes = minusculo.split(path.sep);
    const nome = partes[partes.length - 1];
    const segredo = partes.includes(".baileys_sessao") || nome === ".env" || nome.startsWith(".env.")
        || (nome.startsWith("tokens_conta_azul") && nome.endsWith(".json")) || minusculo.endsWith(path.join("configuracao", "pessoas.json"));
    if (!dentro || segredo) return null;
    try { return fs.statSync(alvo).isFile() ? alvo : null; } catch (_) { return null; }
}

/** Caminho do Claude Code: config, binario nativo do npm, extensao do VS Code ou PATH. */
function localizarClaude(configurado = "") {
    if (configurado) return fs.existsSync(configurado) ? configurado : "";
    const appdata = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const candidatos = [
        path.join(appdata, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
        path.join(os.homedir(), ".local", "bin", "claude.exe"),
    ];
    const extensoes = path.join(os.homedir(), ".vscode", "extensions");
    if (fs.existsSync(extensoes)) {
        for (const nome of fs.readdirSync(extensoes).filter((n) => n.startsWith("anthropic.claude-code-")).sort().reverse()) {
            candidatos.push(path.join(extensoes, nome, "resources", "native-binary", "claude.exe"));
        }
    }
    return candidatos.find((caminho) => fs.existsSync(caminho)) || "";
}

/** Linha de comando do `claude -p` (sem shell: os argumentos vao exatos). */
function comando({ configMcp, sessao = null, modelo = "", esforco = "", entradaJson = false, completo = false }) {
    const args = ["-p", ...(entradaJson ? ["--input-format", "stream-json"] : []), "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
    if (completo) {
        const pastas = pastasLiberadas();
        fs.mkdirSync(PASTA_ARQUIVOS, { recursive: true });
        const sistema = SISTEMA + SISTEMA_COMPLETO.replace("{{PASTAS}}", pastas.join(" | ")).replace("{{ARQUIVOS}}", PASTA_ARQUIVOS);
        args.push("--tools", FERRAMENTAS_COMPLETAS.join(","), "--strict-mcp-config", "--mcp-config", configMcp,
            "--allowedTools", [...FERRAMENTAS_COMPLETAS, "mcp__vmac"].join(","), "--settings", JSON.stringify(regrasDePermissao()),
            "--add-dir", ...pastas, "--system-prompt", sistema, "--permission-mode", "acceptEdits");
    } else {
        args.push("--tools", "", "--strict-mcp-config", "--mcp-config", configMcp, "--allowedTools", "mcp__vmac",
            "--system-prompt", SISTEMA, "--permission-mode", "default");
    }
    if (modelo) args.push("--model", modelo);
    if (esforco) args.push("--effort", esforco);
    if (sessao) args.push("--resume", sessao);
    return args;
}

/** Traduz o stream-json do Claude Code em eventos para a tela. */
class LeitorEventos {
    constructor(emitir) {
        this.emitir = emitir;
        this.sessao = null;
        this.resultado = null;
        this.outras = [];
    }

    ler(linha) {
        let evento;
        try { evento = JSON.parse(linha); } catch (_) {
            if (linha.trim()) this.outras.push(linha.trim());
            return;
        }
        const tipo = evento.type;
        if (tipo === "system" && evento.subtype === "init") {
            this.sessao = evento.session_id || this.sessao;
            this.emitir({ tipo: "inicio", modelo: evento.model || "" });
        } else if (tipo === "rate_limit_event") {
            const info = evento.rate_limit_info || {};
            const janelas = info.unifiedWindows || {};
            this.emitir({ tipo: "uso_plano", status: info.status || "", janela_5h: janelas.five_hour?.utilization ?? null,
                semana: janelas.seven_day?.utilization ?? null, renova_em: info.resetsAt || null });
        } else if (tipo === "stream_event") {
            const ev = evento.event || {};
            if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") this.emitir({ tipo: "texto_parcial", texto: ev.delta.text || "" });
            else if (ev.type === "content_block_start" && ev.content_block?.type === "thinking") this.emitir({ tipo: "pensando" });
        } else if (tipo === "assistant") {
            for (const bloco of evento.message?.content || []) {
                if (bloco.type === "tool_use") this.emitir({ tipo: "ferramenta", nome: String(bloco.name || "").replace(/^mcp__vmac__/, ""), entrada: bloco.input || {} });
            }
        } else if (tipo === "result") {
            this.resultado = evento;
            this.sessao = evento.session_id || this.sessao;
        }
    }
}

/**
 * Roda um turno. `iniciar` permite trocar o spawn nos testes.
 * @returns {Promise<{tipo:"resposta"|"indisponivel"|"erro", texto:string, sessao:string|null, propostas:object[]}>}
 */
async function rodarTurno({ texto, blocos = [], sessao = null, pessoa = "", conversaId = null, emitir = () => {}, executavel = localizarClaude(), modelo = "", esforco = "",
    iniciar = spawn, pasta = path.join(RAIZ, "dados", "assistente"), sinal = null, completo = false }) {
    // Com anexos (imagem, PDF, quadros de video) a mensagem vai como stream-json.
    const entradaJson = blocos.length > 0;
    const entrada = entradaJson
        ? `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: texto }, ...blocos] } })}\n`
        : texto;
    if (!executavel) return { tipo: "indisponivel", texto: MSG_SEM_CLI, sessao, propostas: [] };
    fs.mkdirSync(pasta, { recursive: true });
    const ident = crypto.randomUUID();
    const fila = path.join(pasta, `fila_${ident}.jsonl`);
    const configMcp = path.join(pasta, `mcp_${ident}.json`);
    fs.writeFileSync(configMcp, JSON.stringify({ mcpServers: { vmac: { type: "stdio", command: process.execPath,
        args: [path.join(RAIZ, "src", "assistente", "mcp.js"), "--fila", fila, "--pessoa", pessoa || "?", "--conversa", String(conversaId || ""), ...(completo ? ["--direto", "1"] : [])] } } }), "utf8");
    const ambiente = Object.fromEntries(Object.entries(process.env).filter(([chave]) => !VARIAVEIS_FORA.includes(chave)));
    const leitor = new LeitorEventos(emitir);
    const codigo = await new Promise((resolver) => {
        let processo;
        try {
            processo = iniciar(executavel, comando({ configMcp, sessao, modelo, esforco, entradaJson, completo }), { cwd: completo ? PASTA_PROGRAMA : pasta, env: ambiente, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
        } catch (_) { resolver(-2); return; }
        const relogio = setTimeout(() => processo.kill(), completo ? TEMPO_LIMITE_MS * 3 : TEMPO_LIMITE_MS);
        if (sinal) sinal.parar = () => processo.kill();
        let resto = "";
        const consumir = (pedaco) => {
            resto += pedaco.toString("utf8");
            const linhas = resto.split(/\r?\n/);
            resto = linhas.pop();
            for (const linha of linhas) leitor.ler(linha);
        };
        processo.stdout.on("data", consumir);
        processo.stderr.on("data", (pedaco) => leitor.outras.push(pedaco.toString("utf8").trim()));
        processo.on("error", () => { clearTimeout(relogio); resolver(-2); });
        processo.on("close", (codigoSaida) => { clearTimeout(relogio); if (resto) leitor.ler(resto); resolver(codigoSaida ?? 0); });
        processo.stdin.end(entrada);
    });
    const propostas = lerFila(fila);
    for (const arquivo of [fila, configMcp]) try { fs.rmSync(arquivo, { force: true }); } catch (_) { /* temporario */ }
    if (codigo === -2) return { tipo: "indisponivel", texto: MSG_SEM_CLI, sessao, propostas: [] };
    const dados = leitor.resultado || { is_error: true, result: leitor.outras.slice(-5).join("\n") };
    const resposta = String(dados.result || "").trim();
    const novaSessao = leitor.sessao || sessao;
    if (dados.is_error || codigo) {
        const minusculo = `${resposta} ${leitor.outras.join(" ")}`.toLowerCase();
        if (PISTAS_LIMITE.some((pista) => minusculo.includes(pista))) return { tipo: "indisponivel", texto: `${MSG_LIMITE}${resposta ? ` (${resposta})` : ""}`, sessao: novaSessao, propostas: [] };
        if (PISTAS_LOGIN.some((pista) => minusculo.includes(pista))) return { tipo: "indisponivel", texto: MSG_LOGIN, sessao: novaSessao, propostas: [] };
        if (sinal?.parado) return { tipo: "erro", texto: "Parado. A conversa continua de onde parou na próxima mensagem.", sessao: novaSessao, propostas: [] };
        return { tipo: "erro", texto: `O assistente não conseguiu responder: ${resposta || "erro do Claude Code"}`, sessao: novaSessao, propostas: [] };
    }
    return { tipo: "resposta", texto: resposta, sessao: novaSessao, propostas };
}

/**
 * Pergunta avulsa (sem conversa, sem ferramentas, sem MCP), pela mesma
 * assinatura. Usada pelo programa para tarefas internas, como transformar as
 * observacoes do revisor em regras. Devolve o texto da resposta.
 */
async function perguntar({ sistema, texto, modelo = "", executavel = localizarClaude(), iniciar = spawn, tempoMs = 5 * 60 * 1000 }) {
    if (!executavel) throw new Error(MSG_SEM_CLI);
    const ambiente = Object.fromEntries(Object.entries(process.env).filter(([chave]) => !VARIAVEIS_FORA.includes(chave)));
    const args = ["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--system-prompt", sistema, ...(modelo ? ["--model", modelo] : [])];
    const { codigo, saida, erros } = await new Promise((resolver) => {
        let processo;
        try { processo = iniciar(executavel, args, { cwd: os.tmpdir(), env: ambiente, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }); } catch (erro) { resolver({ codigo: -2, saida: "", erros: erro.message }); return; }
        let saida = "";
        let erros = "";
        const relogio = setTimeout(() => processo.kill(), tempoMs);
        processo.stdout.on("data", (p) => { saida += p.toString("utf8"); });
        processo.stderr.on("data", (p) => { erros += p.toString("utf8"); });
        processo.on("error", (erro) => { clearTimeout(relogio); resolver({ codigo: -2, saida, erros: erro.message }); });
        processo.on("close", (c) => { clearTimeout(relogio); resolver({ codigo: c ?? 0, saida, erros }); });
        processo.stdin.end(texto);
    });
    let dados = null;
    try { dados = JSON.parse(saida); } catch (_) { /* saida nao-JSON */ }
    const resposta = String(dados?.result || "").trim();
    if (codigo || !dados || dados.is_error) {
        const minusculo = `${resposta} ${erros}`.toLowerCase();
        if (PISTAS_LIMITE.some((p) => minusculo.includes(p))) throw new Error(MSG_LIMITE);
        if (PISTAS_LOGIN.some((p) => minusculo.includes(p))) throw new Error(MSG_LOGIN);
        throw new Error(`O Claude não respondeu: ${resposta || erros.slice(-300) || `código ${codigo}`}`);
    }
    return resposta;
}

function lerFila(fila) {
    if (!fs.existsSync(fila)) return [];
    return fs.readFileSync(fila, "utf8").split(/\r?\n/).filter(Boolean).map((linha) => { try { return JSON.parse(linha); } catch (_) { return null; } }).filter(Boolean);
}

module.exports = { localizarClaude, comando, rodarTurno, perguntar, pastasLiberadas, arquivoLiberado, PASTA_ARQUIVOS, SEGREDOS, LeitorEventos, SISTEMA, MSG_SEM_CLI, MSG_LIMITE, MSG_LOGIN };
