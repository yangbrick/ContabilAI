import type pg from "pg";
import { lerNfe } from "./nfe.ts";
import { lerOfx } from "./ofx.ts";

type Q = pg.Pool | pg.PoolClient;

/** Importa um XML de NF-e: identifica entrada/saída pela empresa, cadastra o participante, grava itens e duplicatas e contabiliza. */
export async function importarNfe(c: pg.PoolClient, empresaId: number, xml: string, usuario?: number, contabilizar = true) {
  const nf = lerNfe(xml);
  const emp = (await c.query("SELECT cnpj FROM empresas WHERE id = $1", [empresaId])).rows[0];
  if (!emp) throw new Error("Empresa não encontrada");
  const souEmitente = nf.emitente.doc === emp.cnpj;
  const souDestinatario = nf.destinatario?.doc === emp.cnpj;
  if (!souEmitente && !souDestinatario) {
    throw new Error(`A nota ${nf.numero} não pertence à empresa (CNPJ ${emp.cnpj} não é emitente nem destinatário)`);
  }
  // emitida por terceiros = entrada; emitida pela empresa: tpNF 1 = saída, 0 = entrada própria
  const tipo = souEmitente ? (nf.tipo_nf === "1" ? "saida" : "entrada") : "entrada";
  const outra = souEmitente ? nf.destinatario : nf.emitente;
  if (nf.chave) {
    const ja = await c.query("SELECT id FROM notas_fiscais WHERE chave = $1", [nf.chave]);
    if (ja.rowCount) return { nota_id: ja.rows[0].id as number, duplicada: true, tipo, numero: nf.numero };
  }
  const partId = outra
    ? (await c.query("SELECT fn_participante($1,$2,$3,$4,$5,$6,$7) AS id",
        [empresaId, outra.doc, outra.nome, tipo === "entrada" ? "fornecedor" : "cliente", outra.uf ?? null, outra.ie ?? null, outra.municipio ?? null])).rows[0].id
    : null;
  const nota = await c.query(
    `INSERT INTO notas_fiscais (empresa_id, tipo, modelo, numero, serie, chave, data_emissao, participante_id, cfop, natureza_operacao,
       valor_produtos, valor_desconto, valor_frete, base_icms, valor_icms, valor_icms_st, valor_ipi, valor_pis, valor_cofins, valor_total, xml)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
    [empresaId, tipo, nf.modelo, nf.numero, nf.serie, nf.chave ?? null, nf.data_emissao, partId, nf.cfop ?? null, nf.natureza_operacao ?? null,
     nf.valor_produtos, nf.valor_desconto, nf.valor_frete, nf.base_icms, nf.valor_icms, nf.valor_icms_st, nf.valor_ipi, nf.valor_pis, nf.valor_cofins, nf.valor_total, xml]);
  const notaId = nota.rows[0].id as number;
  for (const it of nf.itens) {
    await c.query(
      `INSERT INTO notas_itens (nota_id, item, codigo, descricao, ncm, cfop, unidade, quantidade, valor_unitario, valor_total,
         cst_icms, base_icms, aliquota_icms, valor_icms, valor_ipi, valor_pis, valor_cofins)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [notaId, it.item, it.codigo, it.descricao, it.ncm, it.cfop, it.unidade, it.quantidade, it.valor_unitario, it.valor_total,
       it.cst_icms, it.base_icms, it.aliquota_icms, it.valor_icms, it.valor_ipi, it.valor_pis, it.valor_cofins]);
  }
  for (const d of nf.duplicatas) {
    await c.query(
      `INSERT INTO parcelas (empresa_id, tipo, nota_id, participante_id, descricao, numero, vencimento, valor)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [empresaId, tipo === "entrada" ? "pagar" : "receber", notaId, partId, `NF ${nf.numero}`, d.numero, d.vencimento || nf.data_emissao, d.valor]);
  }
  let lancamento_id: number | null = null;
  if (contabilizar) {
    lancamento_id = (await c.query("SELECT fn_contabilizar_nota($1,$2) AS id", [notaId, usuario ?? null])).rows[0].id;
  }
  return { nota_id: notaId, duplicada: false, tipo, numero: nf.numero, valor_total: nf.valor_total, lancamento_id };
}

/** Importa um extrato OFX, ignorando transações já importadas (mesmo FITID). */
export async function importarOfx(c: Q, contaBancariaId: number, texto: string) {
  const ext = lerOfx(texto);
  let novas = 0;
  for (const t of ext.transacoes) {
    const r = await c.query(
      `INSERT INTO extrato_transacoes (conta_bancaria_id, fitid, data, valor, descricao, documento, tipo_ofx)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (conta_bancaria_id, fitid) DO NOTHING`,
      [contaBancariaId, t.fitid, t.data, t.valor, t.descricao, t.documento ?? null, t.tipo]);
    novas += r.rowCount ?? 0;
  }
  return { lidas: ext.transacoes.length, novas, repetidas: ext.transacoes.length - novas, periodo: { inicio: ext.inicio, fim: ext.fim }, saldo_final: ext.saldoFinal };
}

/** Calendário de obrigações acessórias e principais por regime. */
export function calendarioObrigacoes(regime: string, ano: number, temFuncionarios: boolean) {
  const lista: { obrigacao: string; periodicidade: string; vencimento: string; observacao?: string }[] = [];
  const mensal = (nome: string, dia: number, obs?: string) => {
    for (let m = 1; m <= 12; m++) {
      const d = new Date(Date.UTC(ano, m, 1)); // mês seguinte
      const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      const dia2 = Math.min(dia, ultimo);
      lista.push({ obrigacao: `${nome} ${String(m).padStart(2, "0")}/${ano}`, periodicidade: "mensal",
        vencimento: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(dia2).padStart(2, "0")}`, observacao: obs });
    }
  };
  if (regime === "simples" || regime === "mei") {
    mensal(regime === "mei" ? "DAS-MEI" : "PGDAS-D / DAS", 20);
    lista.push({ obrigacao: regime === "mei" ? `DASN-SIMEI ${ano}` : `DEFIS ${ano}`, periodicidade: "anual", vencimento: `${ano + 1}-${regime === "mei" ? "05" : "03"}-31` });
  } else {
    mensal("EFD ICMS/IPI", 20, "prazo varia por UF");
    mensal("EFD-Contribuições", 15, "entrega no 10º dia útil do 2º mês seguinte (aproximação)");
    mensal("DCTFWeb", 20);
    mensal("EFD-Reinf", 15);
    mensal("PIS/COFINS (DARF)", 25);
    lista.push({ obrigacao: `ECD ${ano}`, periodicidade: "anual", vencimento: `${ano + 1}-05-31`, observacao: "último dia útil de maio" });
    lista.push({ obrigacao: `ECF ${ano}`, periodicidade: "anual", vencimento: `${ano + 1}-07-31`, observacao: "último dia útil de julho" });
  }
  if (temFuncionarios || regime !== "mei") {
    mensal("eSocial (eventos periódicos)", 15);
    mensal("FGTS Digital", 20);
    if (regime === "simples") mensal("DCTFWeb", 20);
  }
  return lista.sort((a, b) => a.vencimento.localeCompare(b.vencimento));
}
