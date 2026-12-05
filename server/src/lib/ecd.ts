import type pg from "pg";

/**
 * Gera um arquivo da ECD (SPED Contábil) a partir do banco: plano de contas (I050/I051),
 * saldos mensais (I150/I155), lançamentos (I200/I250), saldos antes do encerramento (I350/I355)
 * e demonstrações (J100/J150). Deve ser validado no PVA da Receita antes da transmissão.
 */
const dt = (iso: string) => `${iso.slice(8, 10)}${iso.slice(5, 7)}${iso.slice(0, 4)}`;
const vl = (v: number) => Math.abs(v).toFixed(2).replace(".", ",");
const dc = (v: number) => (v >= 0 ? "D" : "C");
const limpa = (s: string) => String(s ?? "").replace(/\|/g, " ").replace(/[\r\n]+/g, " ").trim();
const natSped = (grupo: string) => ({ ativo: "01", passivo: "02", pl: "03", receita: "04", despesa: "04" } as Record<string, string>)[grupo] ?? "09";

export async function gerarEcd(pool: pg.Pool, empresaId: number, ano: number): Promise<string> {
  const ini = `${ano}-01-01`;
  const fim = `${ano}-12-31`;
  const e = (await pool.query("SELECT * FROM empresas WHERE id = $1", [empresaId])).rows[0];
  if (!e) throw new Error("Empresa não encontrada");
  const linhas: string[] = [];
  const reg = (...campos: (string | number | null | undefined)[]) => linhas.push(`|${campos.map((c) => (c === null || c === undefined ? "" : String(c))).join("|")}|`);

  // Bloco 0
  reg("0000", "LECD", dt(ini), dt(fim), limpa(e.razao_social), e.cnpj, e.uf ?? "", e.inscricao_estadual ?? "", e.codigo_municipio ?? "",
      e.inscricao_municipal ?? "", "", "0", "1", "0", "", "0", "0", "", "N", "N", "0", "0", "1");
  reg("0001", "0");
  reg("0007", "00", "");
  reg("0990", 4);

  // Bloco I
  const inicioI = linhas.length;
  reg("I001", "0");
  reg("I010", "G", "9.00");
  reg("I030", "TERMO DE ABERTURA", "1", "G", limpa(e.razao_social), "", e.cnpj, "", "", e.municipio ?? "", dt(fim));
  const contas = (await pool.query(
    `SELECT c.*, (SELECT p.classificacao FROM plano_contas p WHERE p.empresa_id = c.empresa_id
                   AND c.classificacao LIKE p.classificacao || '.%' ORDER BY length(p.classificacao) DESC LIMIT 1) AS pai
       FROM plano_contas c WHERE empresa_id = $1 ORDER BY string_to_array(classificacao,'.')::int[]`, [empresaId])).rows;
  for (const c of contas) {
    reg("I050", dt(ini), natSped(c.grupo), c.tipo, c.nivel, c.classificacao, c.pai ?? "", limpa(c.descricao));
    if (c.tipo === "A" && c.codigo_referencial) reg("I051", "", c.codigo_referencial);
  }
  const hist = (await pool.query("SELECT codigo, descricao FROM historicos_padrao WHERE empresa_id IS NULL OR empresa_id = $1 ORDER BY codigo", [empresaId])).rows;
  for (const h of hist) reg("I075", h.codigo, limpa(h.descricao));

  for (let m = 1; m <= 12; m++) {
    const mi = `${ano}-${String(m).padStart(2, "0")}-01`;
    const mf = new Date(Date.UTC(ano, m, 0)).toISOString().slice(0, 10);
    const saldos = (await pool.query("SELECT * FROM fn_balancete($1,$2,$3,true) WHERE tipo = 'A'", [empresaId, mi, mf])).rows;
    if (!saldos.length) continue;
    reg("I150", dt(mi), dt(mf));
    for (const s of saldos) reg("I155", s.classificacao, "", vl(s.saldo_anterior), dc(s.saldo_anterior), vl(s.debitos), vl(s.creditos), vl(s.saldo_atual), dc(s.saldo_atual));
  }

  const lancs = (await pool.query(
    `SELECT l.id, l.numero, l.data, l.historico, l.origem,
            (SELECT sum(valor) FROM partidas WHERE lancamento_id = l.id AND tipo = 'D') AS total
       FROM lancamentos l WHERE l.empresa_id = $1 AND l.data BETWEEN $2 AND $3 ORDER BY l.data, l.numero`, [empresaId, ini, fim])).rows;
  for (const l of lancs) {
    reg("I200", l.numero, dt(l.data), vl(l.total), l.origem === "encerramento" ? "E" : "N", "");
    const ps = (await pool.query(
      `SELECT c.classificacao, p.valor, p.tipo, p.historico_compl FROM partidas p JOIN plano_contas c ON c.id = p.conta_id WHERE p.lancamento_id = $1 ORDER BY p.id`, [l.id])).rows;
    for (const p of ps) reg("I250", p.classificacao, "", vl(p.valor), p.tipo, "", "", limpa(p.historico_compl ? `${l.historico} - ${p.historico_compl}` : l.historico), "");
  }

  const enc = lancs.find((l) => l.origem === "encerramento");
  if (enc) {
    reg("I350", dt(enc.data));
    const antes = (await pool.query(
      `SELECT c.classificacao, sum(CASE p.tipo WHEN 'D' THEN p.valor ELSE -p.valor END) AS saldo
         FROM partidas p JOIN lancamentos l ON l.id = p.lancamento_id JOIN plano_contas c ON c.id = p.conta_id
        WHERE l.empresa_id = $1 AND l.data BETWEEN $2 AND $3 AND l.origem <> 'encerramento' AND c.grupo IN ('receita','despesa')
        GROUP BY c.classificacao HAVING sum(CASE p.tipo WHEN 'D' THEN p.valor ELSE -p.valor END) <> 0 ORDER BY 1`, [empresaId, ini, fim])).rows;
    for (const a of antes) reg("I355", a.classificacao, "", vl(a.saldo), dc(a.saldo));
  }
  reg("I990", linhas.length - inicioI + 1);

  // Bloco J
  const inicioJ = linhas.length;
  reg("J001", "0");
  reg("J005", dt(ini), dt(fim), "1", "");
  const bal = (await pool.query("SELECT * FROM fn_balanco($1,$2)", [empresaId, fim])).rows;
  for (const b of bal) {
    const indGrp = b.grupo === "ativo" ? "A" : "P";
    reg("J100", b.classificacao, b.nivel <= 2 ? "T" : "D", b.nivel, b.classificacao.split(".").slice(0, -1).join("."), "", indGrp, limpa(b.descricao), "", vl(b.valor), b.valor >= 0 ? (indGrp === "A" ? "D" : "C") : (indGrp === "A" ? "C" : "D"), "", "");
  }
  const dre = (await pool.query("SELECT * FROM fn_dre($1,$2,$3)", [empresaId, ini, fim])).rows;
  for (const d of dre) reg("J150", d.ordem, String(d.ordem), d.destaque ? "T" : "D", 1, "", limpa(d.descricao), "", vl(d.valor), d.valor >= 0 ? "R" : "D", "", "");
  reg("J900", "TERMO DE ENCERRAMENTO", "1", "G", limpa(e.razao_social), "", dt(ini), dt(fim));
  reg("J990", linhas.length - inicioJ + 1);

  // Bloco 9
  const contagem = new Map<string, number>();
  for (const l of linhas) {
    const r = l.split("|")[1];
    contagem.set(r, (contagem.get(r) ?? 0) + 1);
  }
  reg("9001", "0");
  const regs9 = [...contagem.keys(), "9001", "9900", "9990", "9999"];
  for (const r of regs9) {
    const q = r === "9900" ? regs9.length : r === "9001" || r === "9990" || r === "9999" ? 1 : contagem.get(r)!;
    reg("9900", r, q);
  }
  reg("9990", regs9.length + 3);
  reg("9999", linhas.length + 1);
  return linhas.join("\r\n") + "\r\n";
}
