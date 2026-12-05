import type { FastifyPluginAsync } from "fastify";
import { eid, usuarioId } from "../app.ts";
import { transacao } from "../db.ts";
import { importarNfe } from "../lib/servicos.ts";

const rotas: FastifyPluginAsync = async (app) => {
  const q = (sql: string, p: unknown[]) => app.db.query(sql, p).then((r) => r.rows);
  const dono = async (tabela: string, id: unknown, empresa: number) => {
    const r = await app.db.query(`SELECT 1 FROM ${tabela} WHERE id = $1 AND empresa_id = $2`, [id, empresa]);
    if (!r.rowCount) throw Object.assign(new Error("Registro não encontrado"), { statusCode: 404 });
  };

  app.get("/participantes", async (req) => q("SELECT * FROM participantes WHERE empresa_id = $1 ORDER BY nome", [eid(req)]));
  app.post("/participantes", async (req) => {
    const b = req.body as any;
    const id = (await app.db.query("SELECT fn_participante($1,$2,$3,$4,$5,$6,$7) AS id",
      [eid(req), b.cpf_cnpj, b.nome, b.tipo ?? "ambos", b.uf ?? null, b.inscricao_estadual ?? null, b.municipio ?? null])).rows[0].id;
    return (await app.db.query("SELECT * FROM participantes WHERE id = $1", [id])).rows[0];
  });

  app.get("/notas", async (req) => {
    const f = req.query as any;
    return q(
      `SELECT n.id, n.tipo, n.modelo, n.numero, n.serie, n.chave, n.data_emissao, n.cfop, n.valor_total, n.valor_icms, n.valor_ipi,
              n.valor_iss, n.situacao, n.lancamento_id, p.nome AS participante, p.cpf_cnpj
         FROM notas_fiscais n LEFT JOIN participantes p ON p.id = n.participante_id
        WHERE n.empresa_id = $1 AND n.data_emissao BETWEEN $2 AND $3 AND ($4::text IS NULL OR n.tipo = $4)
        ORDER BY n.data_emissao DESC, n.numero DESC`,
      [eid(req), f.inicio ?? "1900-01-01", f.fim ?? "2999-12-31", f.tipo || null]);
  });

  app.get("/notas/:id", async (req) => {
    const n = (await app.db.query("SELECT n.*, p.nome AS participante FROM notas_fiscais n LEFT JOIN participantes p ON p.id = n.participante_id WHERE n.id = $1 AND n.empresa_id = $2", [(req.params as any).id, eid(req)])).rows[0];
    if (!n) throw Object.assign(new Error("Nota não encontrada"), { statusCode: 404 });
    n.itens = (await app.db.query("SELECT * FROM notas_itens WHERE nota_id = $1 ORDER BY item", [n.id])).rows;
    n.parcelas = (await app.db.query("SELECT * FROM parcelas WHERE nota_id = $1 ORDER BY vencimento", [n.id])).rows;
    delete n.xml;
    return n;
  });

  /** Importa um ou vários XMLs: corpo {xmls: string[]} ou o próprio XML como texto. */
  app.post("/notas/importar-xml", async (req) => {
    const corpo = req.body as any;
    const xmls: string[] = typeof corpo === "string" ? [corpo] : corpo.xmls ?? [corpo.xml];
    const resultados = [];
    for (const xml of xmls) {
      try {
        resultados.push(await transacao(app.db, (c) => importarNfe(c, eid(req), xml, usuarioId(req), corpo?.contabilizar !== false)));
      } catch (e) {
        resultados.push({ erro: (e as Error).message });
      }
    }
    return resultados;
  });

  /** Lançamento manual de nota (ex.: NFS-e, nota de serviço tomado). */
  app.post("/notas", async (req) => {
    const b = req.body as any;
    return transacao(app.db, async (c) => {
      const part = b.participante ? (await c.query("SELECT fn_participante($1,$2,$3,$4) AS id",
        [eid(req), b.participante.cpf_cnpj, b.participante.nome, b.tipo === "entrada" ? "fornecedor" : "cliente"])).rows[0].id : b.participante_id ?? null;
      const n = (await c.query(
        `INSERT INTO notas_fiscais (empresa_id, tipo, modelo, numero, serie, data_emissao, participante_id, cfop, valor_produtos, valor_servicos,
           base_icms, valor_icms, valor_ipi, valor_pis, valor_cofins, valor_iss, valor_total, conta_contrapartida_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17, CASE WHEN $18::text IS NULL THEN NULL ELSE fn_conta($1,$18) END) RETURNING *`,
        [eid(req), b.tipo, b.modelo ?? "55", b.numero, b.serie ?? "1", b.data_emissao, part, b.cfop ?? null, b.valor_produtos ?? 0, b.valor_servicos ?? 0,
         b.base_icms ?? 0, b.valor_icms ?? 0, b.valor_ipi ?? 0, b.valor_pis ?? 0, b.valor_cofins ?? 0, b.valor_iss ?? 0, b.valor_total, b.conta_contrapartida ?? null])).rows[0];
      for (const [i, p] of (b.parcelas ?? []).entries()) {
        await c.query(`INSERT INTO parcelas (empresa_id, tipo, nota_id, participante_id, descricao, numero, vencimento, valor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [eid(req), b.tipo === "entrada" ? "pagar" : "receber", n.id, part, `NF ${b.numero}`, String(i + 1), p.vencimento, p.valor]);
      }
      if (b.contabilizar !== false) n.lancamento_id = (await c.query("SELECT fn_contabilizar_nota($1,$2) AS id", [n.id, usuarioId(req) ?? null])).rows[0].id;
      return n;
    });
  });

  app.post("/notas/:id/contabilizar", async (req) => {
    await dono("notas_fiscais", (req.params as any).id, eid(req));
    return { lancamento_id: (await app.db.query("SELECT fn_contabilizar_nota($1,$2) AS id", [(req.params as any).id, usuarioId(req) ?? null])).rows[0].id };
  });

  // ---------------- Parcelas ----------------
  app.get("/parcelas", async (req) => {
    const f = req.query as any;
    return q(
      `SELECT pa.*, p.nome AS participante, n.numero AS nota_numero, pa.valor - pa.valor_pago AS saldo
         FROM parcelas pa LEFT JOIN participantes p ON p.id = pa.participante_id LEFT JOIN notas_fiscais n ON n.id = pa.nota_id
        WHERE pa.empresa_id = $1 AND ($2::text IS NULL OR pa.tipo = $2) AND ($3::text IS NULL OR pa.situacao = ANY(string_to_array($3, ',')))
        ORDER BY pa.vencimento`,
      [eid(req), f.tipo || null, f.situacao || null]);
  });
  app.post("/parcelas", async (req) => {
    const b = req.body as any;
    return (await app.db.query(
      `INSERT INTO parcelas (empresa_id, tipo, participante_id, descricao, numero, vencimento, valor, conta_passivo_ativo_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7, CASE WHEN $8::text IS NULL THEN NULL ELSE fn_conta($1,$8) END) RETURNING *`,
      [eid(req), b.tipo, b.participante_id ?? null, b.descricao ?? null, b.numero ?? "1", b.vencimento, b.valor, b.conta ?? null])).rows[0];
  });
  app.post("/parcelas/:id/baixar", async (req) => {
    const b = req.body as any;
    await dono("parcelas", (req.params as any).id, eid(req));
    return transacao(app.db, async (c) => ({ lancamento_id: (await c.query("SELECT fn_baixar_parcela($1,$2,$3,$4,$5,$6,$7,$8) AS id",
      [(req.params as any).id, b.data, b.conta_financeira, b.valor_pago ?? null, b.juros ?? 0, b.multa ?? 0, b.desconto ?? 0, usuarioId(req) ?? null])).rows[0].id }));
  });

  // ---------------- Apuração e guias ----------------
  app.post("/apuracao", async (req) =>
    (await app.db.query("SELECT fn_apurar_impostos($1, date_trunc('month', $2::date)::date, $3) AS r",
      [eid(req), `${String((req.body as any).competencia).slice(0, 7)}-01`, usuarioId(req) ?? null])).rows[0].r);
  app.get("/apuracoes", async (req) => q("SELECT * FROM apuracoes WHERE empresa_id = $1 ORDER BY competencia DESC, tributo", [eid(req)]));

  app.get("/guias", async (req) => {
    const f = req.query as any;
    return q(
      `SELECT g.*, c.classificacao AS conta_passivo FROM guias g JOIN plano_contas c ON c.id = g.conta_passivo_id
        WHERE g.empresa_id = $1 AND ($2::text IS NULL OR g.situacao = $2) ORDER BY g.vencimento, g.tributo`,
      [eid(req), f.situacao || null]);
  });
  app.post("/guias", async (req) => {
    const b = req.body as any;
    const id = (await app.db.query("SELECT fn_gerar_guia($1,$2,date_trunc('month',$3::date)::date,$4,$5,fn_conta($1,$6),$7,'manual') AS id",
      [eid(req), b.tributo, b.competencia, b.vencimento, b.valor, b.conta_passivo, b.codigo_receita ?? null])).rows[0].id;
    return (await app.db.query("SELECT * FROM guias WHERE id = $1", [id])).rows[0];
  });
  app.post("/guias/:id/baixar", async (req) => {
    const b = req.body as any;
    await dono("guias", (req.params as any).id, eid(req));
    return { lancamento_id: (await app.db.query("SELECT fn_baixar_guia($1,$2,$3,$4,$5,$6) AS id",
      [(req.params as any).id, b.data, b.conta_pagamento, b.juros ?? 0, b.multa ?? 0, usuarioId(req) ?? null])).rows[0].id };
  });
};
export default rotas;
