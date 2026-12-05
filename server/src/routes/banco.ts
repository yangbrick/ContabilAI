import type { FastifyPluginAsync } from "fastify";
import { eid, usuarioId } from "../app.ts";
import { importarOfx } from "../lib/servicos.ts";
import { decodificarOfx } from "../lib/ofx.ts";

const rotas: FastifyPluginAsync = async (app) => {
  const q = (sql: string, p: unknown[]) => app.db.query(sql, p).then((r) => r.rows);
  const conta = async (id: unknown, empresa: number) => {
    const r = await app.db.query("SELECT * FROM contas_bancarias WHERE id = $1 AND empresa_id = $2", [id, empresa]);
    if (!r.rowCount) throw Object.assign(new Error("Conta bancária não encontrada"), { statusCode: 404 });
    return r.rows[0];
  };

  app.get("/bancos", async (req) => q(
    `SELECT cb.*, c.classificacao, fn_saldo_conta(cb.conta_contabil_id, current_date) AS saldo_contabil,
            (SELECT count(*)::int FROM extrato_transacoes t WHERE t.conta_bancaria_id = cb.id AND t.situacao = 'pendente') AS pendentes
       FROM contas_bancarias cb JOIN plano_contas c ON c.id = cb.conta_contabil_id WHERE cb.empresa_id = $1 ORDER BY cb.descricao`, [eid(req)]));

  app.post("/bancos", async (req) => {
    const b = req.body as any;
    const id = (await app.db.query("SELECT fn_criar_conta_bancaria($1,$2,$3,$4,$5) AS id",
      [eid(req), b.banco, b.agencia ?? null, b.conta ?? null, b.descricao ?? `Banco ${b.banco} ag ${b.agencia ?? ""} cc ${b.conta ?? ""}`])).rows[0].id;
    return (await app.db.query("SELECT * FROM contas_bancarias WHERE id = $1", [id])).rows[0];
  });

  /** Recebe o arquivo OFX bruto (application/octet-stream, respeita o CHARSET), como texto ou {ofx: "..."} */
  app.post("/bancos/:id/ofx", async (req) => {
    const cb = await conta((req.params as any).id, eid(req));
    const corpo = req.body as any;
    const texto = Buffer.isBuffer(corpo) ? decodificarOfx(corpo) : typeof corpo === "string" ? corpo : corpo.ofx;
    return importarOfx(app.db, cb.id, texto);
  });

  app.get("/bancos/:id/transacoes", async (req) => {
    const cb = await conta((req.params as any).id, eid(req));
    const f = req.query as any;
    return q(
      `SELECT t.*, l.numero AS lancamento_numero,
              (SELECT string_agg(c.classificacao || ' ' || c.descricao, '; ') FROM partidas p JOIN plano_contas c ON c.id = p.conta_id
                WHERE p.lancamento_id = t.lancamento_id AND p.conta_id <> $2) AS contrapartida
         FROM extrato_transacoes t LEFT JOIN lancamentos l ON l.id = t.lancamento_id
        WHERE t.conta_bancaria_id = $1 AND ($3::text IS NULL OR t.situacao = $3) ORDER BY t.data DESC, t.id DESC`,
      [cb.id, cb.conta_contabil_id, f.situacao || null]);
  });

  app.post("/bancos/:id/conciliar", async (req) => {
    const cb = await conta((req.params as any).id, eid(req));
    return (await app.db.query("SELECT fn_conciliar_extrato($1,$2,$3) AS r", [cb.id, (req.body as any)?.tolerancia_dias ?? 5, usuarioId(req) ?? null])).rows[0].r;
  });

  app.post("/transacoes/:id/classificar", async (req) => {
    const b = req.body as any;
    const t = (await app.db.query("SELECT t.id FROM extrato_transacoes t JOIN contas_bancarias cb ON cb.id = t.conta_bancaria_id WHERE t.id = $1 AND cb.empresa_id = $2",
      [(req.params as any).id, eid(req)])).rows[0];
    if (!t) throw Object.assign(new Error("Transação não encontrada"), { statusCode: 404 });
    const lid = (await app.db.query("SELECT fn_contabilizar_transacao($1,$2,$3,'banco',NULL,$4) AS id", [t.id, b.conta_contrapartida, b.historico ?? null, usuarioId(req) ?? null])).rows[0].id;
    if (b.criar_regra && b.padrao) {
      await app.db.query("INSERT INTO regras_extrato (empresa_id, padrao, sentido, conta_contrapartida_id, historico) VALUES ($1,$2,$3,fn_conta($1,$4),$5)",
        [eid(req), b.padrao, b.sentido ?? null, b.conta_contrapartida, b.historico ?? null]);
    }
    return { lancamento_id: lid };
  });

  app.post("/transacoes/:id/ignorar", async (req) => {
    await app.db.query(`UPDATE extrato_transacoes t SET situacao = 'ignorada' FROM contas_bancarias cb
                         WHERE t.id = $1 AND cb.id = t.conta_bancaria_id AND cb.empresa_id = $2 AND t.situacao = 'pendente'`, [(req.params as any).id, eid(req)]);
    return { ok: true };
  });

  app.get("/regras-extrato", async (req) => q(
    `SELECT r.*, c.classificacao || ' ' || c.descricao AS contrapartida FROM regras_extrato r JOIN plano_contas c ON c.id = r.conta_contrapartida_id
      WHERE r.empresa_id = $1 ORDER BY r.prioridade, r.padrao`, [eid(req)]));
  app.post("/regras-extrato", async (req) => {
    const b = req.body as any;
    return (await app.db.query(
      `INSERT INTO regras_extrato (empresa_id, conta_bancaria_id, padrao, sentido, conta_contrapartida_id, historico, prioridade)
       VALUES ($1,$2,$3,$4,fn_conta($1,$5),$6,$7) RETURNING *`,
      [eid(req), b.conta_bancaria_id ?? null, b.padrao, b.sentido ?? null, b.conta_contrapartida, b.historico ?? null, b.prioridade ?? 100])).rows[0];
  });
  app.delete("/regras-extrato/:id", async (req) => {
    await app.db.query("DELETE FROM regras_extrato WHERE id = $1 AND empresa_id = $2", [(req.params as any).id, eid(req)]);
    return { ok: true };
  });
};
export default rotas;
