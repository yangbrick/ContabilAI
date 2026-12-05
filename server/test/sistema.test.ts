/**
 * Teste de ponta a ponta contra um PostgreSQL real.
 * Use DATABASE_URL_TEST (padrão: postgres://contabil:contabil@localhost:5432/contabilai_test). O esquema public é recriado.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { criarPool } from "../src/db.ts";
import { migrar } from "../src/migrate.ts";
import { criarApp } from "../src/app.ts";
import { consultaSomenteLeitura } from "../src/ai/ferramentas.ts";
import { conversar } from "../src/ai/agente.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (f: string) => fs.readFileSync(path.join(here, "fixtures", f));

let pool: pg.Pool;
let app: FastifyInstance;
let token = "";
let E = 0; // empresa
let banco = 0; // conta bancária
let contaBanco = ""; // classificação contábil do banco

const api = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await app.inject({
    method: method as any, url: url.startsWith("/api") ? url : `/api/empresas/${E}${url}`,
    headers: { authorization: `Bearer ${token}`, ...headers },
    ...(body !== undefined ? (Buffer.isBuffer(body) || typeof body === "string" ? { payload: body } : { payload: body as object }) : {}),
  });
  const ct = String(r.headers["content-type"] ?? "");
  return { status: r.statusCode, body: ct.includes("json") ? r.json() : r.body };
};
const ok = async (method: string, url: string, body?: unknown, headers?: Record<string, string>) => {
  const r = await api(method, url, body, headers);
  assert.ok(r.status < 300, `${method} ${url} -> ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body as any;
};

before(async () => {
  pool = criarPool(process.env.DATABASE_URL_TEST ?? "postgres://contabil:contabil@localhost:5432/contabilai_test");
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrar(pool, () => {});
  app = await criarApp(pool);
});
after(async () => {
  await app?.close();
  await pool?.end();
});

test("autenticação: primeiro usuário vira admin; rotas exigem token", async () => {
  const r = await app.inject({ method: "POST", url: "/api/auth/registrar", payload: { nome: "Yan", email: "yan@exemplo.com", senha: "segredo123" } });
  assert.equal(r.statusCode, 200);
  token = r.json().token;
  const r2 = await app.inject({ method: "POST", url: "/api/auth/registrar", payload: { nome: "X", email: "x@x.com", senha: "segredo123" } });
  assert.equal(r2.statusCode, 403);
  const r3 = await app.inject({ method: "GET", url: "/api/empresas" });
  assert.equal(r3.statusCode, 401);
  const r4 = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "YAN@exemplo.com", senha: "segredo123" } });
  assert.equal(r4.statusCode, 200);
});

test("empresa nasce com plano de contas padrão e conta bancária vira conta analítica", async () => {
  const e = await ok("POST", "/api/empresas", { razao_social: "Empresa Teste Ltda", cnpj: "11.222.333/0001-81", regime_tributario: "presumido", atividade: "comercio", uf: "SP" });
  E = e.id;
  const plano = await ok("GET", "/plano-contas");
  assert.ok(plano.length > 100);
  const b = await ok("POST", "/bancos", { banco: "077", agencia: "0001", conta: "1234567-8", descricao: "Banco Inter" });
  banco = b.id;
  const c = (await pool.query("SELECT classificacao FROM plano_contas WHERE id = $1", [b.conta_contabil_id])).rows[0];
  contaBanco = c.classificacao;
  assert.equal(contaBanco, "1.1.01.003");
});

test("lançamentos: partidas dobradas e contas analíticas são obrigatórias", async () => {
  const l = await ok("POST", "/lancamentos", { data: "2026-01-02", historico: "Integralização de capital",
    partidas: [{ conta: contaBanco, tipo: "D", valor: 100000 }, { conta: "2.3.01.001", tipo: "C", valor: 100000 }] });
  assert.equal(l.numero, 1);
  const r = await api("POST", "/lancamentos", { data: "2026-01-02", historico: "Errado",
    partidas: [{ conta: contaBanco, tipo: "D", valor: 100 }, { conta: "2.3.01.001", tipo: "C", valor: 90 }] });
  assert.equal(r.status, 400);
  assert.match(r.body.erro, /não fecha/);
  const r2 = await api("POST", "/lancamentos", { data: "2026-01-02", historico: "Sintética",
    partidas: [{ conta: "1.1.01", tipo: "D", valor: 100 }, { conta: "2.3.01.001", tipo: "C", valor: 100 }] });
  assert.equal(r2.status, 400);
  assert.match(r2.body.erro, /sintética/);
});

test("escrita fiscal: importa XML de entrada e saída, contabiliza e gera parcelas", async () => {
  const [ent] = await ok("POST", "/notas/importar-xml", { xmls: [fixture("nfe_entrada.xml").toString()] });
  assert.equal(ent.tipo, "entrada");
  assert.ok(ent.lancamento_id);
  const partidas = (await pool.query(
    "SELECT c.classificacao, p.tipo, p.valor FROM partidas p JOIN plano_contas c ON c.id = p.conta_id WHERE lancamento_id = $1 ORDER BY c.classificacao", [ent.lancamento_id])).rows;
  assert.deepEqual(partidas, [
    { classificacao: "1.1.03.001", tipo: "D", valor: 1800 },
    { classificacao: "1.1.04.001", tipo: "D", valor: 8200 },
    { classificacao: "2.1.01.001", tipo: "C", valor: 10000 },
  ]);
  const [dup] = await ok("POST", "/notas/importar-xml", { xmls: [fixture("nfe_entrada.xml").toString()] });
  assert.equal(dup.duplicada, true);
  const [sai] = await ok("POST", "/notas/importar-xml", fixture("nfe_saida.xml").toString(), { "content-type": "application/xml" });
  assert.equal(sai.tipo, "saida");
  const parcelas = await ok("GET", "/parcelas?situacao=aberta");
  assert.equal(parcelas.length, 3);
  const nota = await ok("GET", `/notas/${ent.nota_id}`);
  assert.equal(nota.itens.length, 2);
});

test("apuração Lucro Presumido: ICMS não cumulativo e PIS/COFINS cumulativos", async () => {
  const r = await ok("POST", "/apuracao", { competencia: "2026-01" });
  const t = Object.fromEntries(r.tributos.map((x: any) => [x.tributo, x]));
  assert.equal(t.ICMS.devido, 1800);
  assert.equal(t.PIS.devido, 130);
  assert.equal(t.COFINS.devido, 600);
  const guias = await ok("GET", "/guias?situacao=aberta");
  const icms = guias.find((g: any) => g.tributo === "ICMS");
  assert.equal(icms.vencimento, "2026-02-10");
  // reapurar não duplica
  await ok("POST", "/apuracao", { competencia: "2026-01" });
  assert.equal((await ok("GET", "/guias?situacao=aberta")).filter((g: any) => g.tributo === "ICMS").length, 1);
});

test("folha 2026: INSS progressivo, IRRF com redutor da Lei 15.270, FGTS e encargos", async () => {
  await ok("POST", "/funcionarios", { nome: "Ana", cpf: "123.456.789-01", admissao: "2025-03-01", salario: 3000 });
  const bruno = await ok("POST", "/funcionarios", { nome: "Bruno", cpf: "12345678902", admissao: "2025-03-01", salario: 6000 });
  await ok("POST", "/folha/eventos", { funcionario_id: bruno.id, competencia: "2026-01", descricao: "Horas extras", tipo: "provento", valor: 500 });
  const r = await ok("POST", "/folha/calcular", { competencia: "2026-01" });
  assert.equal(r.funcionarios, 2);
  const folha = await ok("GET", "/folha?competencia=2026-01");
  const ana = folha.itens.find((i: any) => i.nome === "Ana");
  assert.equal(ana.inss, 248.6);
  assert.equal(ana.irrf, 0);
  assert.equal(ana.fgts, 240);
  const b = folha.itens.find((i: any) => i.nome === "Bruno");
  // base 6.500: INSS 711,51; IRRF tabela 27,5% com redução (978,62 - 0,133145 x 6.500)
  assert.equal(b.inss, 711.51);
  assert.equal(b.irrf, 569.92);
  const sim = await ok("GET", "/folha/simular?salario=5000&data=2026-06-01");
  assert.equal(sim.irrf.irrf, 0);
});

test("conciliação bancária: OFX, parcelas, guias, regras e pendências", async () => {
  await ok("POST", "/regras-extrato", { padrao: "tarifa", sentido: "saida", conta_contrapartida: "4.2.04.002" });
  await ok("POST", "/regras-extrato", { padrao: "CPFL", conta_contrapartida: "4.2.02.002", historico: "Energia elétrica" });
  const imp = await ok("POST", `/bancos/${banco}/ofx`, fixture("extrato.ofx"), { "content-type": "application/octet-stream" });
  assert.equal(imp.lidas, 6);
  assert.equal(imp.novas, 6);
  const imp2 = await ok("POST", `/bancos/${banco}/ofx`, fixture("extrato.ofx"), { "content-type": "application/octet-stream" });
  assert.equal(imp2.novas, 0);
  const tarifa = (await pool.query("SELECT descricao FROM extrato_transacoes WHERE fitid = 'T3'")).rows[0];
  assert.equal(tarifa.descricao, "TARIFA PACOTE SERVIÇOS"); // acento preservado (Windows-1252)
  const r = await ok("POST", `/bancos/${banco}/conciliar`, {});
  assert.deepEqual(r, { parcelas: 2, guias: 1, regras: 2, pendentes: 1 });
  const pend = await ok("GET", `/bancos/${banco}/transacoes?situacao=pendente`);
  assert.equal(pend.length, 1);
  await ok("POST", `/transacoes/${pend[0].id}/classificar`, { conta_contrapartida: "4.2.02.012" });
  const icms = (await pool.query("SELECT situacao, data_pagamento FROM guias WHERE empresa_id = $1 AND tributo = 'ICMS'", [E])).rows[0];
  assert.deepEqual(icms, { situacao: "paga", data_pagamento: "2026-02-10" });
});

test("relatórios: balancete fecha, balanço bate ativo = passivo + PL, DRE e razão", async () => {
  const bal = await ok("GET", "/relatorios/balancete?inicio=2026-01-01&fim=2026-02-28");
  const raiz = bal.filter((b: any) => b.nivel === 1);
  const soma = raiz.reduce((s: number, b: any) => s + b.saldo_atual, 0);
  assert.ok(Math.abs(soma) < 0.005, `balancete não fecha: ${soma}`);
  const bp = await ok("GET", "/relatorios/balanco?data=2026-02-28");
  const ativo = bp.find((b: any) => b.classificacao === "1").valor;
  const passivo = bp.find((b: any) => b.classificacao === "2").valor;
  assert.ok(Math.abs(ativo - passivo) < 0.005, `ativo ${ativo} ≠ passivo+PL ${passivo}`);
  const dre = await ok("GET", "/relatorios/dre?inicio=2026-01-01&fim=2026-01-31");
  assert.equal(dre.find((d: any) => d.ordem === 10).valor, 20000);
  assert.equal(dre.find((d: any) => d.ordem === 20).valor, -(3600 + 130 + 600));
  const razao = await ok("GET", `/relatorios/razao?conta=${contaBanco}&inicio=2026-01-01&fim=2026-02-28`);
  const saldoFinal = razao[razao.length - 1].saldo;
  assert.equal(saldoFinal, 112192.43);
});

test("período fechado bloqueia lançamentos; encerramento e ECD", async () => {
  await ok("POST", "/periodos-fechados", { competencia: "2026-01-15" });
  const r = await api("POST", "/lancamentos", { data: "2026-01-20", historico: "Tarde demais",
    partidas: [{ conta: contaBanco, tipo: "D", valor: 1 }, { conta: "2.3.01.001", tipo: "C", valor: 1 }] });
  assert.equal(r.status, 400);
  assert.match(r.body.erro, /fechado/);
  await ok("DELETE", "/periodos-fechados/2026-01-01");
  const enc = await ok("POST", "/encerramento", { ano: 2026 });
  assert.ok(enc.lancamento_id);
  const bp = await ok("GET", "/relatorios/balanco?data=2026-12-31");
  assert.ok(!bp.some((b: any) => b.classificacao === "2.3.99"), "resultado deveria estar encerrado");
  const ecd = await api("GET", "/sped/ecd?ano=2026");
  assert.equal(ecd.status, 200);
  const linhas = String(ecd.body).trim().split("\r\n");
  assert.match(linhas[0], /^\|0000\|LECD\|01012026\|31122026\|Empresa Teste Ltda\|11222333000181\|/);
  assert.match(linhas.at(-1)!, /^\|9999\|\d+\|$/);
  assert.equal(Number(linhas.at(-1)!.split("|")[2]), linhas.length);
  assert.ok(linhas.some((l) => l.startsWith("|I355|")));
});

test("IA: consulta SQL é somente leitura, um comando por vez e sem acesso a senhas", async () => {
  const r = await consultaSomenteLeitura(pool, `SELECT count(*)::int AS n FROM lancamentos WHERE empresa_id = ${E}`);
  assert.ok(r.linhas[0].n > 5);
  await assert.rejects(consultaSomenteLeitura(pool, "DELETE FROM lancamentos"), /Apenas consultas/);
  await assert.rejects(consultaSomenteLeitura(pool, "SELECT 1; DROP TABLE lancamentos"), /único comando/);
  await assert.rejects(consultaSomenteLeitura(pool, "WITH x AS (DELETE FROM partidas RETURNING 1) SELECT * FROM x"), /read-only|somente leitura|permission/i);
  await assert.rejects(consultaSomenteLeitura(pool, "SELECT senha_hash FROM usuarios"), /permission|permissão/i);
  assert.ok((await pool.query("SELECT count(*)::int AS n FROM partidas")).rows[0].n > 0);
});

test("IA: o agente usa ferramentas que leem e escrevem no banco (cliente da API simulado)", async () => {
  const respostas: any[] = [
    { stop_reason: "tool_use", content: [
      { type: "text", text: "Vou conferir o saldo do banco." },
      { type: "tool_use", id: "t1", name: "consultar_sql", input: { sql: `SELECT fn_saldo_conta(fn_conta(${E}, '${contaBanco}'), '2026-12-31') AS saldo` } },
    ] },
    { stop_reason: "tool_use", content: [
      { type: "tool_use", id: "t2", name: "lancar", input: { data: "2026-02-27", historico: "Aplicação financeira", partidas: [
        { conta: "1.1.01.050", tipo: "D", valor: 10000 }, { conta: contaBanco, tipo: "C", valor: 10000 }] } },
    ] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "Pronto: apliquei R$ 10.000,00." }] },
  ];
  const pedidos: any[] = [];
  const falso = { beta: { messages: { create: async (p: any) => {
    pedidos.push(structuredClone(p));
    return { model: "claude-opus-5-5", ...respostas.shift() };
  } } } } as any;
  const r = await conversar(pool, { empresaId: E, mensagem: "Aplique 10 mil do banco", clienteApi: falso });
  assert.equal(r.resposta, "Pronto: apliquei R$ 10.000,00.");
  assert.deepEqual(r.acoes.map((a) => [a.ferramenta, a.ok]), [["consultar_sql", true], ["lancar", true]]);
  assert.equal(pedidos[0].model, "claude-opus-5-5");
  assert.equal(pedidos[2].messages.length, 5); // user, assistant, tool_result, assistant, tool_result
  const l = (await pool.query("SELECT origem FROM lancamentos WHERE empresa_id = $1 AND historico = 'Aplicação financeira'", [E])).rows[0];
  assert.equal(l.origem, "ia");
  const audit = (await pool.query("SELECT count(*)::int AS n FROM ia_acoes WHERE conversa_id = $1", [r.conversa_id])).rows[0].n;
  assert.equal(audit, 2);
  const conv = await ok("GET", `/ia/conversas/${r.conversa_id}`);
  assert.equal(conv.itens[0].texto, "Aplique 10 mil do banco");
});

test("Simples Nacional: DAS pela alíquota efetiva do Anexo I", async () => {
  const e = await ok("POST", "/api/empresas", { razao_social: "Loja Simples ME", cnpj: "22333444000190", regime_tributario: "simples", anexo_simples: "I" });
  await ok("POST", `/api/empresas/${e.id}/notas`, { tipo: "saida", numero: 1, data_emissao: "2026-01-15", valor_produtos: 20000, valor_total: 20000,
    participante: { cpf_cnpj: "44555666000177", nome: "Cliente" } });
  const r = await ok("POST", `/api/empresas/${e.id}/apuracao`, { competencia: "2026-01" });
  // RBT12 proporcionalizado = 240.000 -> 2ª faixa: (240.000 x 7,3% - 5.940) / 240.000 = 4,825%
  assert.equal(r.rbt12, 240000);
  assert.equal(r.das, 965);
  const g = (await pool.query("SELECT valor, vencimento FROM guias WHERE empresa_id = $1 AND tributo = 'DAS'", [e.id])).rows[0];
  assert.deepEqual(g, { valor: 965, vencimento: "2026-02-20" });
});
