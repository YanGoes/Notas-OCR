"use strict";

// =============================================================================
// Mede a versao ATUAL da leitura+regras contra o que uma pessoa APROVOU
// =============================================================================
//
// Uso: node ferramentas/medir-contra-aprovadas.js   (npm run central:medir)
//      node ferramentas/medir-contra-aprovadas.js --reprocessar   (jeito antigo: banco vazio)
//      node ferramentas/medir-contra-aprovadas.js --operadores=almir,lorran
//
// Com --operadores, so entram as notas de quem manda no padrao combinado (a
// IA nao e cobrada pelo que o operador nao informou). Alem da nota inteira,
// mede a nota certa nos CAMPOS PRINCIPAIS (os que pesam no lancamento).
//
// Reprocessa as mesmas fotos (com a resposta do Azure ja guardada, sem custo)
// num banco temporario em memoria e compara cada campo com a versao aprovada
// na Central. Mostra tambem o acerto da previa ORIGINAL (o que a IA tinha
// gerado na epoca), para ver o ganho.
//
// Ficam fora da conta:
//   - campos marcados "nao usar no treino" (ex.: centro e pagamento de notas antigas);
//   - campos corrigidos com o motivo "Nao informado" (a IA nao tinha como saber).
//
// Grava o resultado em dados/aprendizado/medicao-aprovadas.json, que a aba
// Treino usa para mostrar a MATURIDADE da IA (src/central/maturidade.js).
// =============================================================================

const crypto = require("crypto");
const os = require("os");
const fs = require("fs");
const path = require("path");
const banco = require("../src/central/banco");
const cadastros = require("../src/central/cadastros");
const { processarFoto, processarMensagemTexto, lerDespesa, regenerarPrevia } = require("../src/central/orquestrador");
const { dividirDocumentos } = require("../src/central/documentos");
const { CAMPOS, valorDoCampo } = require("../src/central/revisao");
const { normalizar } = require("../src/central/texto");
const maturidade = require("../src/central/maturidade");
const { habitosDoOperador } = require("../src/central/habitos");

const RAIZ = path.resolve(__dirname, "..");
// Respostas do Azure: as desta instalacao e, se existir, as da pasta antiga.
const PASTAS_BRUTO = [
    path.join(RAIZ, "dados", "ocr-bruto"),
    path.resolve(RAIZ, "..", "..", "PROGRAMA OCR", "01-COLETOR-WHATSAPP", "dados", "ocr-bruto"),
];
const SAIDA = path.join(RAIZ, "dados", "aprendizado", "medicao-aprovadas.json");

// Os que pesam no lancamento; pessoas e descricao sao conferencia.
const PRINCIPAIS = ["data_competencia", "valor", "fornecedor", "tipo", "categoria", "centro_custo", "pagamento", "litros", "placa", "odometro"];
const REPROCESSAR = process.argv.includes("--reprocessar");
const OPERADORES = (process.argv.find((a) => a.startsWith("--operadores=")) || "").slice(13).split(",").map((o) => o.trim().toLowerCase()).filter(Boolean);

const comparavel = (valor) => (valor == null ? null : typeof valor === "string" ? normalizar(valor) : JSON.stringify(valor));

// Igual para a medicao: litros com diferenca de arredondamento (66,269 x 66,27)
// e descricao que so ganhou o complemento "- REEMBOLSO X" (regra de 25/10,
// que a nota aprovada antes nao tinha).
// Centro de custo pelo CENTRO, nao pelo texto: "DESPESAS ADMINISTRATIVAS" e
// "VMAC - LP - DESPESAS ADMINISTRATIVAS" sao o mesmo (renomeado no cadastro em 07/12).
let cadastrosDaMedicao = null;
function mesmoCentro(a, b) {
    if (!a || !b) return false;
    cadastrosDaMedicao ||= cadastros.carregar();
    const projetoDe = (nome) => {
        const r = cadastros.resolverProjeto(cadastrosDaMedicao, nome);
        return r.status === "RESOLVIDO" ? normalizar(r.projeto.nome_oficial) : normalizar(nome);
    };
    return projetoDe(a) === projetoDe(b);
}

function igual(chave, nova, certo, camposNovos) {
    if (comparavel(nova) === comparavel(certo)) return true;
    if (chave === "centro_custo" && mesmoCentro(nova, certo)) return true;
    if (chave === "litros" && Number.isFinite(Number(nova)) && Math.abs(Number(nova) - Number(certo)) <= 0.011) return true;
    const complemento = camposNovos?.descricao?.complemento;
    if (chave === "descricao" && complemento && typeof nova === "string" && !String(certo).includes(complemento)) {
        return comparavel(nova.replace(` - ${complemento}`, "")) === comparavel(certo);
    }
    return false;
}

function respostaAzure(arquivo) {
    const base = arquivo.replace(/\.[^.]+$/, "");
    for (const pasta of PASTAS_BRUTO) {
        const caminho = path.join(pasta, `${base}.json`);
        if (fs.existsSync(caminho)) {
            const bruto = JSON.parse(fs.readFileSync(caminho, "utf8"));
            return bruto?.analyzeResult ? bruto : null;
        }
    }
    return null;
}

function executar() {
    const real = banco.abrir();
    const cad = cadastros.carregar();
    const regras = JSON.parse(fs.readFileSync(path.join(RAIZ, "configuracao", "regras.json"), "utf8"));
    const aprovadas = real.prepare(`
        SELECT d.id, d.campos, d.campos_originais, m.arquivo, e.rotulos,
            COALESCE(msg.pessoa_id, json_extract(d.campos, '$.remetente.pessoa_id')) AS operador
        FROM despesas d JOIN midias m ON m.id = d.midia_id LEFT JOIN exemplos_treino e ON e.despesa_id = d.id
        LEFT JOIN mensagens msg ON msg.id = d.mensagem_ref
        WHERE d.estado = 'APROVADO' ORDER BY m.recebida_em`).all()
        .filter((a) => !OPERADORES.length || OPERADORES.includes(a.operador));
    // Ultimo motivo de correcao de cada campo, por despesa.
    const motivos = new Map();
    for (const linha of real.prepare("SELECT despesa_id, campo, tipo_erro FROM correcoes ORDER BY id").all()) {
        if (!motivos.has(linha.despesa_id)) motivos.set(linha.despesa_id, new Map());
        motivos.get(linha.despesa_id).set(linha.campo, linha.tipo_erro);
    }

    const refeitas = REPROCESSAR ? reprocessarDoZero(real, cad, regras) : regerarNaCopia(real, cad, regras, aprovadas);
    return comparar({ aprovadas, motivos, ...refeitas });
}

/**
 * Jeito NOVO (padrao, 14/12/2026): copia o banco real e refaz a previa de cada nota
 * aprovada com a versao atual do programa, usando as MESMAS mensagens, cabecalhos,
 * atribuicoes ("notas no nome do Everson", atribuir na Central) e uploads manuais
 * que a nota teve de verdade. A leitura da foto e refeita com o normalizador atual
 * (resposta do Azure guardada, sem custo). Uma nota por vez, desfeita em seguida:
 * as outras notas do dia continuam como foram aprovadas. A propria nota nao entra
 * no costume do operador.
 */
function regerarNaCopia(real, cad, regras, aprovadas) {
    const copia = path.join(os.tmpdir(), `vmac-medicao-${process.pid}-${Date.now()}.db`);
    real.exec(`VACUUM INTO '${copia.replace(/'/g, "''")}'`);
    const db = banco.abrir(copia);
    const novasPorId = new Map();
    let semLeitura = 0; let semRegerar = 0;
    const desfazer = new Error("desfazer");
    const atualizarLeitura = db.prepare("UPDATE documentos SET ocr = ? WHERE id = ?");
    try {
        for (const aprovada of aprovadas) {
            const doc = db.prepare(`SELECT doc.id, doc.indice FROM despesas d JOIN documentos doc ON doc.id = d.documento_id WHERE d.id = ?`).get(aprovada.id);
            const bruto = respostaAzure(aprovada.arquivo);
            if (!bruto) semLeitura += 1;
            try {
                banco.transacao(db, () => {
                    // Leitura com o normalizador ATUAL (melhorias de OCR entram na medicao).
                    if (doc && bruto) {
                        const lido = dividirDocumentos(bruto).find((d) => d.indice === doc.indice);
                        if (lido) atualizarLeitura.run(JSON.stringify(lido.ocr), doc.id);
                    }
                    db.prepare("DELETE FROM correcoes WHERE despesa_id = ?").run(aprovada.id);
                    db.prepare("UPDATE despesas SET estado = 'AGUARDANDO_REVISAO' WHERE id = ?").run(aprovada.id);
                    novasPorId.set(aprovada.id, [regenerarPrevia(db, cad, aprovada.id, { regras, hoje: new Date() })]);
                    throw desfazer;
                });
            } catch (erro) { if (erro !== desfazer) semRegerar += 1; }
        }
    } finally {
        db.close();
        for (const sufixo of ["", "-wal", "-shm"]) { try { fs.unlinkSync(copia + sufixo); } catch (_) { /* ja apagado */ } }
    }
    return { novasPorId, semLeitura, semRegerar };
}

/**
 * Jeito ANTIGO (--reprocessar): recria tudo num banco vazio, foto por foto e texto
 * por texto. Perde atribuicoes feitas na Central, uploads manuais etc. (o centro de
 * custo saia vazio: 24% em 14/12 contra 68% medido do jeito novo).
 */
function reprocessarDoZero(real, cad, regras) {
    // Reprocessa as fotos com a versao atual, em memoria (as mensagens de
    // contexto vem na ordem em que chegaram).
    const temporario = banco.abrir(":memory:");
    // Quem e quem (codigo do WhatsApp -> pessoa), igual ao banco real.
    const copiarVinculo = temporario.prepare("INSERT INTO remetentes_vinculados (whatsapp_id, pessoa_id, origem, vinculado_em) VALUES (?, ?, ?, ?)");
    for (const v of real.prepare("SELECT * FROM remetentes_vinculados").all()) copiarVinculo.run(v.whatsapp_id, v.pessoa_id, v.origem, v.vinculado_em);
    const novasPorArquivo = new Map();
    let semLeitura = 0;
    // Fotos e mensagens de texto (resumo do dia, orientacao da gerencia,
    // correcoes) intercaladas pela hora: sem os textos, centro e cartao que
    // vieram do resumo apareciam como erro na medicao.
    const fotos = real.prepare("SELECT * FROM midias").all().map((linha) => ({ quando: linha.recebida_em, foto: linha }));
    const textos = real.prepare("SELECT * FROM mensagens WHERE tem_midia = 0 AND texto IS NOT NULL").all().map((linha) => ({ quando: linha.enviada_em, texto: linha }));
    const eventos = [...fotos, ...textos].sort((a, b) => String(a.quando).localeCompare(String(b.quando)) || (a.texto ? -1 : 1));
    for (const evento of eventos) {
        if (evento.texto) {
            const msg = evento.texto;
            processarMensagemTexto(temporario, cad, {
                grupoId: msg.grupo_id, mensagemId: msg.mensagem_id, remetenteId: msg.remetente_id, remetenteNome: msg.remetente_nome,
                enviadaEm: msg.enviada_em, texto: msg.texto, citadoId: msg.citado_id,
            }, { regras, hoje: new Date() });
            continue;
        }
        const linha = evento.foto;
        const bruto = respostaAzure(linha.arquivo);
        if (!bruto) { semLeitura += 1; continue; }
        // Habitos do operador vem do banco REAL, sem as despesas desta foto
        // (senao a nota "cola" a propria resposta e a maturidade sai inflada).
        const daFoto = real.prepare("SELECT id FROM despesas WHERE midia_id = ?").all(linha.id).map((d) => d.id);
        const resultado = processarFoto(temporario, cad, {
            arquivo: linha.arquivo, sha256: linha.sha256 || crypto.randomUUID(), regras, hoje: new Date(), brutoAzure: bruto,
            obterHabitos: (pessoaId) => habitosDoOperador(real, pessoaId, { excluirDespesas: daFoto }),
            meta: { id_mensagem: linha.mensagem_id, id_grupo: linha.grupo_id, remetente: linha.remetente_id, legenda: linha.legenda || "", recebido_em_ms: Date.parse(linha.recebida_em) },
        });
        novasPorArquivo.set(linha.arquivo, resultado.despesas.map((id) => lerDespesa(temporario, id)));
    }
    return { novasPorArquivo, semLeitura };
}

/** Compara cada nota aprovada com a previa refeita e grava a medicao. */
function comparar({ aprovadas, motivos, novasPorId = null, novasPorArquivo = null, semLeitura = 0, semRegerar = 0 }) {
    const placar = {};
    const detalhes = [];
    let comparadas = 0; let perfeitas = 0; let perfeitasAntes = 0; let perfeitasPrincipais = 0;
    for (const aprovada of aprovadas) {
        const candidatas = (novasPorId ? novasPorId.get(aprovada.id) : novasPorArquivo?.get(aprovada.arquivo)) || [];
        if (!candidatas.length) continue;
        const final = JSON.parse(aprovada.campos);
        const original = JSON.parse(aprovada.campos_originais || aprovada.campos);
        const ignorar = new Set(JSON.parse(aprovada.rotulos || "{}")._nao_usar_no_treino || []);
        const motivosDaDespesa = motivos.get(aprovada.id) || new Map();
        // Foto com mais de uma despesa nova: compara com a que mais se parece com a aprovada.
        const nova = candidatas.map((despesa) => ({
            despesa, iguais: Object.keys(CAMPOS).filter((chave) => comparavel(valorDoCampo(despesa.campos, chave)) === comparavel(valorDoCampo(final, chave))).length,
        })).sort((a, b) => b.iguais - a.iguais)[0].despesa;
        comparadas += 1;
        let todosCertos = true; let todosCertosAntes = true; let principaisCertos = true;
        for (const chave of Object.keys(CAMPOS)) {
            if (ignorar.has(chave) || motivosDaDespesa.get(chave) === "NAO_INFORMADO") continue;
            const certo = valorDoCampo(final, chave);
            if (certo == null) continue;
            const p = placar[chave] ||= { rotulo: CAMPOS[chave].rotulo, total: 0, antes: 0, depois: 0 };
            p.total += 1;
            const antes = comparavel(valorDoCampo(original, chave)) === comparavel(certo);
            const depois = igual(chave, valorDoCampo(nova.campos, chave), certo, nova.campos);
            if (antes) p.antes += 1; else todosCertosAntes = false;
            if (depois) p.depois += 1;
            else {
                todosCertos = false;
                if (PRINCIPAIS.includes(chave)) principaisCertos = false;
                detalhes.push(`#${aprovada.id} ${chave}: aprovado ${JSON.stringify(certo)} | agora ${JSON.stringify(valorDoCampo(nova.campos, chave))}`);
            }
        }
        if (todosCertos) perfeitas += 1;
        if (principaisCertos) perfeitasPrincipais += 1;
        if (todosCertosAntes) perfeitasAntes += 1;
    }

    const resultado = {
        gerado_em: new Date().toISOString(), operadores: OPERADORES.length ? OPERADORES : "todos", aprovadas: aprovadas.length, comparadas, fotos_sem_leitura_guardada: semLeitura,
        metodo: novasPorId ? "regerada_na_copia_do_banco" : "reprocessada_do_zero", nao_regeradas: semRegerar,
        notas_inteiras_certas: { atual: perfeitas, antes: perfeitasAntes, de: comparadas },
        notas_certas_nos_principais: { atual: perfeitasPrincipais, de: comparadas, campos: PRINCIPAIS },
        por_campo: Object.fromEntries(Object.entries(placar).map(([chave, p]) => [chave, { rotulo: p.rotulo, total: p.total, acertos: p.depois, acertos_antes: p.antes }])),
        diferencas: detalhes,
    };
    resultado.maturidade = maturidade.avaliar(resultado);
    fs.mkdirSync(path.dirname(SAIDA), { recursive: true });
    fs.writeFileSync(SAIDA, JSON.stringify(resultado, null, 2), "utf8");

    console.log(`Metodo: ${resultado.metodo}${semRegerar ? ` (${semRegerar} nota(s) sem como refazer: sem mensagem de origem)` : ""}.`);
    if (OPERADORES.length) console.log(`So as notas de: ${OPERADORES.join(", ")}`);
    console.log(`Notas certas nos campos principais: ${perfeitasPrincipais} de ${comparadas}.`);
    console.log(`Aprovadas: ${aprovadas.length} | comparadas com a versao atual: ${comparadas} | notas inteiras certas: ${perfeitas} de ${comparadas} (antes: ${perfeitasAntes}).\n`);
    console.log("Campo              | antes | agora | de");
    let somaAntes = 0; let somaDepois = 0; let somaTotal = 0;
    for (const p of Object.values(placar)) {
        somaAntes += p.antes; somaDepois += p.depois; somaTotal += p.total;
        console.log(`${p.rotulo.padEnd(18)} | ${String(p.antes).padStart(5)} | ${String(p.depois).padStart(5)} | ${p.total}`);
    }
    if (somaTotal) console.log(`${"TOTAL".padEnd(18)} | ${String(somaAntes).padStart(5)} | ${String(somaDepois).padStart(5)} | ${somaTotal}  (${Math.round(somaAntes / somaTotal * 100)}% -> ${Math.round(somaDepois / somaTotal * 100)}%)`);
    console.log(`\n${maturidade.texto(resultado.maturidade)}`);
    console.log(`\nAinda diferente do aprovado:\n${detalhes.join("\n") || "(nada)"}`);
    console.log(`\nResultado gravado em ${SAIDA}`);
}

executar();
