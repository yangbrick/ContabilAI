import type { FastifyPluginAsync } from "fastify";
import { eid, usuarioId } from "../app.ts";
import { transacao } from "../db.ts";
import { gerarEcd } from "../lib/ecd.ts";
import { calendarioObrigacoes } from "../lib/servicos.ts";

const hoje = () => new Date().toISOString().slice(0, 10);
const inicioAno = () => `${new Date().getFullYear()}-01-01`;

const rotas: FastifyPluginAsync = async (app) => {
  const q = (sql: string, p: unknown[]) => app.db.query(sql, p).then((r) => r.rows);

  // ---------------- Plano de contas ----------------
  app.get("/plano-contas", async (req) =>
    q("SELECT * FROM plano_contas WHERE empresa_id = $1 ORDER BY string_to_array(classificacao,'.')::int[]", [eid(req)]));

  app.post("/plano-contas", async (req) => {
    const b = req.body as any;
    return transacao(app.db, async (c) => {
      const cls = b.classificacao || (await c.query("SELECT fn_proxima_classificacao($1,$2) AS c", [eid(req), b.conta_superior])).rows[0].c;
      const id = (await c.query("SELECT fn_add_conta($1,$2,$3,$4,$5,$6) AS id",
        [eid(req), cls, b.descricao, b.tipo ?? null, b.natureza ?? null, b.codigo_referencial ?? null])).rows[0].id;
      return (await c.query("SELECT * FROM plano_contas WHERE id = $1", [id])).rows[0];
    });
  });

  app.patch("/plano-contas/:id", async (req) => {
    const b = req.body as any;
    return (await app.db.query(
      `UPDATE plano_contas SET descricao = coalesce(upper($3), descricao), ativa = coalesce($4, ativa),
              codigo_referencial = coalesce($5, codigo_referencial) WHERE id = $2 AND empresa_id = $1 RETURNING *`,
      [eid(req), (req.params as any).id, b.descricao ?? null, b.ativa ?? null, b.codigo_referencial ?? null])).rows[0];
  });

  app.get("/historicos", async (req) => q("SELECT * FROM historicos_padrao WHERE empresa_id IS NULL OR empresa_id = $1 ORDER BY codigo", [eid(req)]));

  // ---------------- Lançamentos ----------------
  app.get("/lancamentos", async (req) => {
    const f = req.query as any;
    return q(
      `SELECT l.*, (SELECT sum(valor) FROM partidas WHERE lancamento_id = l.id AND tipo = 'D') AS valor,
              (SELECT json_agg(json_build_object('id', p.id, 'conta_id', p.conta_id, 'classificacao', c.classificacao, 'descricao', c.descricao,
                       'tipo', p.tipo, 'valor', p.valor, 'historico', p.historico_compl) ORDER BY p.tipo DESC, p.id)
                 FROM partidas p JOIN plano_contas c ON c.id = p.conta_id WHERE p.lancamento_id = l.id) AS partidas
         FROM lancamentos l
        WHERE l.empresa_id = $1 AND l.data BETWEEN $2 AND $3
          AND ($4::text IS NULL OR l.historico ILIKE '%' || $4 || '%')
          AND ($5::text IS NULL OR l.origem = $5)
          AND ($6::text IS NULL OR EXISTS (SELECT 1 FROM partidas p WHERE p.lancamento_id = l.id AND p.conta_id = fn_conta($1, $6)))
        ORDER BY l.data DESC, l.numero DESC LIMIT $7`,
      [eid(req), f.inicio ?? inicioAno(), f.fim ?? `${new Date().getFullYear()}-12-31`, f.busca || null, f.origem || null, f.conta || null, Math.min(Number(f.limite ?? 300), 2000)]);
  });

  app.post("/lancamentos", async (req) => {
    const b = req.body as any;
    return transacao(app.db, async (c) => {
      const id = (await c.query("SELECT fn_lancar($1,$2,$3,$4::jsonb,'manual',NULL,$5) AS id",
        [eid(req), b.data, b.historico, JSON.stringify(b.partidas ?? []), usuarioId(req) ?? null])).rows[0].id;
      return (await c.query("SELECT * FROM lancamentos WHERE id = $1", [id])).rows[0];
    });
  });

  app.post("/lancamentos/:id/estornar", async (req) => {
    const id = (req.params as any).id;
    const own = await app.db.query("SELECT 1 FROM lancamentos WHERE id = $1 AND empresa_id = $2", [id, eid(req)]);
    if (!own.rowCount) throw Object.assign(new Error("Lançamento não encontrado"), { statusCode: 404 });
    return { estorno_id: (await app.db.query("SELECT fn_estornar_lancamento($1,$2,$3) AS id", [id, (req.body as any)?.data ?? null, usuarioId(req) ?? null])).rows[0].id };
  });

  // ---------------- Relatórios ----------------
  app.get("/relatorios/balancete", async (req) => {
    const f = req.query as any;
    return q("SELECT * FROM fn_balancete($1,$2,$3,$4)", [eid(req), f.inicio ?? inicioAno(), f.fim ?? hoje(), f.todas !== "1"]);
  });
  app.get("/relatorios/dre", async (req) => {
    const f = req.query as any;
    return q("SELECT * FROM fn_dre($1,$2,$3) ORDER BY ordem", [eid(req), f.inicio ?? inicioAno(), f.fim ?? hoje()]);
  });
  app.get("/relatorios/balanco", async (req) => q("SELECT * FROM fn_balanco($1,$2)", [eid(req), (req.query as any).data ?? hoje()]));
  app.get("/relatorios/razao", async (req) => {
    const f = req.query as any;
    return q("SELECT * FROM fn_razao($1, fn_conta($1,$2), $3, $4)", [eid(req), f.conta, f.inicio ?? inicioAno(), f.fim ?? hoje()]);
  });

  // ---------------- Períodos e encerramento ----------------
  app.get("/periodos-fechados", async (req) => q("SELECT * FROM periodos_fechados WHERE empresa_id = $1 ORDER BY competencia DESC", [eid(req)]));
  app.post("/periodos-fechados", async (req) =>
    (await app.db.query("INSERT INTO periodos_fechados (empresa_id, competencia) VALUES ($1, date_trunc('month',$2::date)) ON CONFLICT DO NOTHING RETURNING *",
      [eid(req), (req.body as any).competencia])).rows[0] ?? { ok: true });
  app.delete("/periodos-fechados/:competencia", async (req) => {
    await app.db.query("DELETE FROM periodos_fechados WHERE empresa_id = $1 AND competencia = date_trunc('month',$2::date)", [eid(req), (req.params as any).competencia]);
    return { ok: true };
  });
  app.post("/encerramento", async (req) =>
    ({ lancamento_id: (await app.db.query("SELECT fn_encerrar_exercicio($1,$2,$3) AS id", [eid(req), (req.body as any).ano, usuarioId(req) ?? null])).rows[0].id }));

  // ---------------- Obrigações ----------------
  app.get("/obrigacoes", async (req) => {
    const ano = Number((req.query as any).ano ?? new Date().getFullYear());
    const e = (await app.db.query("SELECT regime_tributario FROM empresas WHERE id = $1", [eid(req)])).rows[0];
    const func = (await app.db.query("SELECT count(*)::int AS n FROM funcionarios WHERE empresa_id = $1 AND ativo", [eid(req)])).rows[0].n;
    return calendarioObrigacoes(e.regime_tributario, ano, func > 0);
  });

  app.get("/sped/ecd", async (req, rep) => {
    const ano = Number((req.query as any).ano ?? new Date().getFullYear() - 1);
    const txt = await gerarEcd(app.db, eid(req), ano);
    rep.header("content-type", "text/plain; charset=utf-8").header("content-disposition", `attachment; filename="ECD_${eid(req)}_${ano}.txt"`);
    return txt;
  });
};
export default rotas;
