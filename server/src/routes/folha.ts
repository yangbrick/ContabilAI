import type { FastifyPluginAsync } from "fastify";
import { eid, usuarioId } from "../app.ts";

const rotas: FastifyPluginAsync = async (app) => {
  const q = (sql: string, p: unknown[]) => app.db.query(sql, p).then((r) => r.rows);
  const comp = (v: string) => `${String(v).slice(0, 7)}-01`;

  app.get("/funcionarios", async (req) => q("SELECT * FROM funcionarios WHERE empresa_id = $1 ORDER BY ativo DESC, nome", [eid(req)]));
  app.post("/funcionarios", async (req) => {
    const b = req.body as any;
    return (await app.db.query(
      `INSERT INTO funcionarios (empresa_id, nome, cpf, pis, vinculo, cargo, cbo, admissao, salario, dependentes_irrf)
       VALUES ($1,$2,regexp_replace($3,'[^0-9]','','g'),$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [eid(req), b.nome, b.cpf, b.pis ?? null, b.vinculo ?? "empregado", b.cargo ?? null, b.cbo ?? null, b.admissao, b.salario, b.dependentes_irrf ?? 0])).rows[0];
  });
  app.patch("/funcionarios/:id", async (req) => {
    const b = req.body as any;
    return (await app.db.query(
      `UPDATE funcionarios SET salario = coalesce($3, salario), cargo = coalesce($4, cargo), dependentes_irrf = coalesce($5, dependentes_irrf),
              demissao = coalesce($6, demissao), ativo = coalesce($7, ativo) WHERE id = $2 AND empresa_id = $1 RETURNING *`,
      [eid(req), (req.params as any).id, b.salario ?? null, b.cargo ?? null, b.dependentes_irrf ?? null, b.demissao ?? null, b.ativo ?? null])).rows[0];
  });

  app.get("/folha/eventos", async (req) => q(
    `SELECT ev.*, f.nome FROM folha_eventos ev JOIN funcionarios f ON f.id = ev.funcionario_id
      WHERE f.empresa_id = $1 AND ev.competencia = $2 ORDER BY f.nome`, [eid(req), comp((req.query as any).competencia)]));
  app.post("/folha/eventos", async (req) => {
    const b = req.body as any;
    const ok = await app.db.query("SELECT 1 FROM funcionarios WHERE id = $1 AND empresa_id = $2", [b.funcionario_id, eid(req)]);
    if (!ok.rowCount) throw Object.assign(new Error("Funcionário não encontrado"), { statusCode: 404 });
    const inc = b.incide_encargos !== false;
    return (await app.db.query(
      `INSERT INTO folha_eventos (funcionario_id, competencia, descricao, tipo, valor, incide_inss, incide_irrf, incide_fgts)
       VALUES ($1,$2,$3,$4,$5,$6,$6,$6) RETURNING *`, [b.funcionario_id, comp(b.competencia), b.descricao, b.tipo, b.valor, inc])).rows[0];
  });
  app.delete("/folha/eventos/:id", async (req) => {
    await app.db.query("DELETE FROM folha_eventos ev USING funcionarios f WHERE ev.id = $1 AND f.id = ev.funcionario_id AND f.empresa_id = $2", [(req.params as any).id, eid(req)]);
    return { ok: true };
  });

  app.post("/folha/calcular", async (req) =>
    (await app.db.query("SELECT fn_calcular_folha($1,$2,$3) AS r", [eid(req), comp((req.body as any).competencia), usuarioId(req) ?? null])).rows[0].r);

  app.get("/folha", async (req) => {
    const folha = (await app.db.query("SELECT * FROM folhas WHERE empresa_id = $1 AND competencia = $2", [eid(req), comp((req.query as any).competencia)])).rows[0];
    if (!folha) return null;
    folha.itens = (await app.db.query(
      `SELECT i.*, f.nome, f.cpf, f.cargo, f.vinculo FROM folha_itens i JOIN funcionarios f ON f.id = i.funcionario_id WHERE i.folha_id = $1 ORDER BY f.nome`, [folha.id])).rows;
    return folha;
  });

  app.post("/folha/fechar", async (req) => {
    await app.db.query("UPDATE folhas SET situacao = 'fechada' WHERE empresa_id = $1 AND competencia = $2", [eid(req), comp((req.body as any).competencia)]);
    return { ok: true };
  });

  app.get("/folha/simular", async (req) => {
    const f = req.query as any;
    const data = f.data ?? new Date().toISOString().slice(0, 10);
    const inss = (await app.db.query("SELECT fn_inss($1,$2) AS v", [f.salario, data])).rows[0].v;
    const irrf = (await app.db.query("SELECT fn_irrf($1,$2,$3,$4) AS v", [f.salario, inss, f.dependentes ?? 0, data])).rows[0].v;
    return { salario: Number(f.salario), inss, irrf, fgts: Math.round(Number(f.salario) * 8) / 100, liquido: Number(f.salario) - inss - irrf.irrf };
  });
};
export default rotas;
