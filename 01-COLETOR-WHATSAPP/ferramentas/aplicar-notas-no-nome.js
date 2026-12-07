"use strict";
// Uso unico (03/12/2026): grava a instrucao "Notas a seguir no nome do Everson" (msg #711) e refaz as
// previas das notas seguintes que ainda estao em revisao. node ferramentas/aplicar-notas-no-nome.js
const fs = require("fs");
const path = require("path");
const banco = require("../src/central/banco");
const cadastros = require("../src/central/cadastros");
const orq = require("../src/central/orquestrador");

const db = banco.banco();
const cad = cadastros.carregar();
const msg = db.prepare("SELECT * FROM mensagens WHERE id = 711").get();
if (!msg || !/no nome do Everson/i.test(msg.texto || "")) throw new Error("mensagem 711 nao e a esperada");
const everson = cad.pessoas.find((p) => p.nome === "Everson");
if (!everson) throw new Error("Everson nao esta no cadastro");

if (!db.prepare("SELECT 1 FROM eventos_contexto WHERE tipo='NOTAS_NO_NOME_DE' AND mensagem_ref = 711").get()) {
    db.prepare(`INSERT INTO eventos_contexto (tipo, grupo_id, remetente_id, autor_pessoa_id, valido_desde, mensagem_ref, status, dados, criado_em)
        VALUES ('NOTAS_NO_NOME_DE', ?, ?, ?, ?, 711, 'VALIDO', ?, ?)`).run(
        msg.grupo_id, msg.remetente_id, msg.pessoa_id, msg.enviada_em, JSON.stringify({ pessoa_id: everson.id, nome_dito: "Everson", voltar: false }), new Date().toISOString());
}
db.prepare("UPDATE mensagens SET intencao = 'NOTAS_NO_NOME_DE' WHERE id = 711").run();

const regras = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "configuracao", "regras.json"), "utf8"));
const ids = db.prepare("SELECT id FROM despesas WHERE id BETWEEN 488 AND 523 AND estado IN ('AGUARDANDO_REVISAO','CLASSIFICADO') ORDER BY id").all().map((r) => r.id);
const ok = [], falha = [];
for (const id of ids) { try { orq.regenerarPrevia(db, cad, id, { regras }); ok.push(id); } catch (e) { falha.push(`${id}: ${e.message}`); } }
console.log("refeitas:", ok.length, "falhas:", falha);
