import type { FastifyPluginAsync } from "fastify";
import { hashSenha } from "../auth.ts";
import { transacao } from "../db.ts";

const rotas: FastifyPluginAsync = async (app) => {
  app.post("/usuarios", async (req, rep) => {
    if (req.sessao?.papel !== "admin") return rep.code(403).send({ erro: "Apenas administradores" });
    const { nome, email, senha, papel } = req.body as any;
    return (await app.db.query("INSERT INTO usuarios (nome, email, senha_hash, papel) VALUES ($1,lower($2),$3,$4) RETURNING id, nome, email, papel",
      [nome, email, hashSenha(senha), papel ?? "contador"])).rows[0];
  });

  app.get("/empresas", async () => (await app.db.query("SELECT * FROM empresas ORDER BY razao_social")).rows);

  app.get("/empresas/:id", async (req, rep) => {
    const r = await app.db.query("SELECT * FROM empresas WHERE id = $1", [(req.params as any).id]);
    return r.rowCount ? r.rows[0] : rep.code(404).send({ erro: "Empresa não encontrada" });
  });

  /** Cria a empresa já com o plano de contas padrão. */
  app.post("/empresas", async (req) => {
    const b = req.body as any;
    return transacao(app.db, async (c) => {
      const e = (await c.query(
        `INSERT INTO empresas (razao_social, nome_fantasia, cnpj, inscricao_estadual, inscricao_municipal, regime_tributario,
           anexo_simples, atividade, uf, municipio, codigo_municipio, inicio_atividades)
         VALUES ($1,$2,regexp_replace($3,'[^0-9]','','g'),$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [b.razao_social, b.nome_fantasia ?? null, b.cnpj, b.inscricao_estadual ?? null, b.inscricao_municipal ?? null,
         b.regime_tributario ?? "simples", b.anexo_simples ?? (b.regime_tributario === "simples" || !b.regime_tributario ? "I" : null),
         b.atividade ?? "comercio", b.uf ?? null, b.municipio ?? null, b.codigo_municipio ?? null, b.inicio_atividades ?? null])).rows[0];
      if (b.plano_padrao !== false) await c.query("SELECT fn_criar_plano_padrao($1)", [e.id]);
      return e;
    });
  });

  app.patch("/empresas/:id", async (req) => {
    const b = req.body as Record<string, unknown>;
    const permitidos = ["razao_social", "nome_fantasia", "inscricao_estadual", "inscricao_municipal", "regime_tributario", "anexo_simples",
      "atividade", "uf", "municipio", "codigo_municipio", "dia_vencimento_icms", "dia_vencimento_iss", "aliquota_rat", "aliquota_terceiros"];
    const campos = Object.keys(b).filter((k) => permitidos.includes(k));
    if (!campos.length) return (await app.db.query("SELECT * FROM empresas WHERE id = $1", [(req.params as any).id])).rows[0];
    const sets = campos.map((k, i) => `${k} = $${i + 2}`).join(", ");
    return (await app.db.query(`UPDATE empresas SET ${sets} WHERE id = $1 RETURNING *`, [(req.params as any).id, ...campos.map((k) => b[k])])).rows[0];
  });
};
export default rotas;
