import type Anthropic from "@anthropic-ai/sdk";
import type pg from "pg";
import { transacao } from "../db.ts";

/**
 * Ferramentas que o assistente usa para trabalhar direto no banco.
 * - Leitura: SQL livre, mas em transação somente leitura, com papel sem privilégios de escrita,
 *   um único comando por chamada, tempo limite e limite de linhas.
 * - Escrita: apenas pelas funções validadas do banco (partidas dobradas, período fechado,
 *   contas analíticas...). Toda chamada fica registrada em ia_acoes, e lançamentos levam origem "ia".
 */
export interface ContextoFerramenta {
  pool: pg.Pool;
  empresaId: number;
  usuarioId?: number;
  conversaId?: number;
}

type Entrada = Record<string, any>;
interface Ferramenta {
  definicao: Anthropic.Beta.Messages.BetaTool;
  escrita: boolean;
  executar: (ctx: ContextoFerramenta, e: Entrada) => Promise<unknown>;
}

const LIMITE_LINHAS = 500;

const obrig = (e: Entrada, ...campos: string[]) => {
  for (const c of campos) if (e[c] === undefined || e[c] === null || e[c] === "") throw new Error(`Parâmetro obrigatório ausente: ${c}`);
};
const dataIso = (v: string, campo: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new Error(`${campo} deve estar no formato AAAA-MM-DD`);
  return v;
};
const competencia = (v: string) => {
  const m = /^(\d{4})-(\d{2})/.exec(String(v));
  if (!m) throw new Error("competencia deve estar no formato AAAA-MM");
  return `${m[1]}-${m[2]}-01`;
};

async function garantirDaEmpresa(ctx: ContextoFerramenta, tabela: string, id: number, juncao = "") {
  const sql = juncao
    ? `SELECT 1 FROM ${tabela} x ${juncao} WHERE x.id = $1 AND cb.empresa_id = $2`
    : `SELECT 1 FROM ${tabela} WHERE id = $1 AND empresa_id = $2`;
  const r = await ctx.pool.query(sql, [id, ctx.empresaId]);
  if (!r.rowCount) throw new Error(`Registro ${id} de ${tabela} não pertence à empresa ${ctx.empresaId}`);
}

/** Executa um SELECT com garantias de somente leitura. */
export async function consultaSomenteLeitura(pool: pg.Pool, sql: string, params: unknown[] = []) {
  const texto = sql.trim().replace(/;\s*$/, "");
  if (!/^(select|with|explain|values|table)\b/i.test(texto)) throw new Error("Apenas consultas (SELECT/WITH) são permitidas nesta ferramenta");
  if (texto.includes(";")) throw new Error("Envie um único comando por consulta (sem ';')");
  const c = await pool.connect();
  try {
    await c.query("BEGIN TRANSACTION READ ONLY");
    await c.query("SET LOCAL ROLE contabilai_ia_leitura");
    await c.query("SET LOCAL statement_timeout = '15s'");
    // Protocolo estendido (statement nomeado) aceita apenas um comando.
    const r = await c.query({ name: `ia_${Date.now()}_${Math.random().toString(36).slice(2)}`, text: texto, values: params });
    const linhas = r.rows.slice(0, LIMITE_LINHAS);
    return { linhas, total: r.rowCount ?? r.rows.length, truncado: r.rows.length > LIMITE_LINHAS };
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }
}

const partidaSchema = {
  type: "object",
  properties: {
    conta: { type: "string", description: "Classificação (ex.: 1.1.01.001) ou código reduzido da conta analítica" },
    tipo: { type: "string", enum: ["D", "C"] },
    valor: { type: "number", description: "Valor positivo com até 2 casas" },
    historico: { type: "string", description: "Histórico complementar (opcional)" },
  },
  required: ["conta", "tipo", "valor"],
  additionalProperties: false,
} as const;

export const FERRAMENTAS: Record<string, Ferramenta> = {
  consultar_sql: {
    escrita: false,
    definicao: {
      name: "consultar_sql",
      description:
        "Executa UMA consulta SQL somente leitura (SELECT/WITH) no PostgreSQL do ContábilAI e devolve até 500 linhas. " +
        "Use para responder perguntas, conferir saldos, achar lançamentos, parcelas, guias e transações do extrato. " +
        "Sempre filtre pela empresa atual (empresa_id). Funções úteis: fn_balancete(empresa, ini, fim, apenas_com_movimento), " +
        "fn_razao(empresa, conta_id, ini, fim), fn_dre(empresa, ini, fim), fn_balanco(empresa, data), fn_saldo_conta(conta_id, data), " +
        "fn_inss(base, data), fn_irrf(rendimento, inss, dependentes, data). Valores com sinal no balancete: positivo = devedor.",
      input_schema: {
        type: "object",
        properties: { sql: { type: "string", description: "Uma única consulta SELECT/WITH, sem ';' no meio" } },
        required: ["sql"],
        additionalProperties: false,
      },
    },
    executar: (ctx, e) => {
      obrig(e, "sql");
      return consultaSomenteLeitura(ctx.pool, e.sql);
    },
  },

  descrever_banco: {
    escrita: false,
    definicao: {
      name: "descrever_banco",
      description: "Lista as tabelas do banco com suas colunas e tipos (ou só uma tabela). Use antes de escrever SQL se não souber o nome de uma coluna.",
      input_schema: {
        type: "object",
        properties: { tabela: { type: "string", description: "Nome de uma tabela (opcional)" } },
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      const r = await ctx.pool.query(
        `SELECT table_name AS tabela, string_agg(column_name || ' ' || data_type, ', ' ORDER BY ordinal_position) AS colunas
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name NOT LIKE '\\_%' AND ($1::text IS NULL OR table_name = $1)
            AND NOT (table_name = 'usuarios' AND column_name = 'senha_hash')
          GROUP BY table_name ORDER BY table_name`, [e.tabela ?? null]);
      return r.rows;
    },
  },

  relatorio_contabil: {
    escrita: false,
    definicao: {
      name: "relatorio_contabil",
      description: "Gera balancete, DRE, balanço patrimonial ou razão de uma conta para a empresa atual.",
      input_schema: {
        type: "object",
        properties: {
          tipo: { type: "string", enum: ["balancete", "dre", "balanco", "razao"] },
          inicio: { type: "string", description: "AAAA-MM-DD (não usado no balanço)" },
          fim: { type: "string", description: "AAAA-MM-DD (data do balanço)" },
          conta: { type: "string", description: "Classificação ou código da conta (só para razão)" },
        },
        required: ["tipo", "fim"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "tipo", "fim");
      const fim = dataIso(e.fim, "fim");
      const ini = e.inicio ? dataIso(e.inicio, "inicio") : `${fim.slice(0, 4)}-01-01`;
      const q = (sql: string, p: unknown[]) => ctx.pool.query(sql, p).then((r) => r.rows);
      switch (e.tipo) {
        case "balancete": return q("SELECT classificacao, descricao, tipo, saldo_anterior, debitos, creditos, saldo_atual FROM fn_balancete($1,$2,$3,true)", [ctx.empresaId, ini, fim]);
        case "dre": return q("SELECT descricao, valor FROM fn_dre($1,$2,$3) ORDER BY ordem", [ctx.empresaId, ini, fim]);
        case "balanco": return q("SELECT * FROM fn_balanco($1,$2)", [ctx.empresaId, fim]);
        case "razao": {
          obrig(e, "conta");
          return q("SELECT * FROM fn_razao($1, fn_conta($1,$2), $3, $4)", [ctx.empresaId, e.conta, ini, fim]);
        }
        default: throw new Error("tipo inválido");
      }
    },
  },

  lancar: {
    escrita: true,
    definicao: {
      name: "lancar",
      description:
        "Grava um lançamento contábil em partidas dobradas (soma dos débitos = soma dos créditos). " +
        "Só aceita contas analíticas. Confira as contas com consultar_sql antes de lançar.",
      input_schema: {
        type: "object",
        properties: {
          data: { type: "string", description: "AAAA-MM-DD" },
          historico: { type: "string" },
          partidas: { type: "array", items: partidaSchema, minItems: 2 },
        },
        required: ["data", "historico", "partidas"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "data", "historico", "partidas");
      const id = (await ctx.pool.query("SELECT fn_lancar($1,$2,$3,$4::jsonb,'ia',$5,$6) AS id",
        [ctx.empresaId, dataIso(e.data, "data"), e.historico, JSON.stringify(e.partidas), ctx.conversaId ?? null, ctx.usuarioId ?? null])).rows[0].id;
      const l = (await ctx.pool.query("SELECT id, numero, data, historico FROM lancamentos WHERE id = $1", [id])).rows[0];
      return { ok: true, lancamento: l };
    },
  },

  estornar_lancamento: {
    escrita: true,
    definicao: {
      name: "estornar_lancamento",
      description: "Estorna um lançamento (cria o lançamento inverso e marca o original como estornado).",
      input_schema: {
        type: "object",
        properties: { lancamento_id: { type: "integer" }, data: { type: "string", description: "AAAA-MM-DD; padrão = data original" } },
        required: ["lancamento_id"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "lancamento_id");
      await garantirDaEmpresa(ctx, "lancamentos", e.lancamento_id);
      const id = (await ctx.pool.query("SELECT fn_estornar_lancamento($1,$2,$3) AS id", [e.lancamento_id, e.data ?? null, ctx.usuarioId ?? null])).rows[0].id;
      return { ok: true, lancamento_estorno_id: id };
    },
  },

  criar_conta: {
    escrita: true,
    definicao: {
      name: "criar_conta",
      description: "Cria uma conta no plano de contas da empresa, abaixo de uma conta sintética existente. Se a classificação não for informada, usa a próxima livre.",
      input_schema: {
        type: "object",
        properties: {
          conta_superior: { type: "string", description: "Classificação da conta sintética superior (ex.: 2.1.01)" },
          descricao: { type: "string" },
          classificacao: { type: "string", description: "Opcional; ex.: 2.1.01.015" },
        },
        required: ["conta_superior", "descricao"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "conta_superior", "descricao");
      return transacao(ctx.pool, async (c) => {
        const cls = e.classificacao ?? (await c.query("SELECT fn_proxima_classificacao($1,$2) AS c", [ctx.empresaId, e.conta_superior])).rows[0].c;
        const id = (await c.query("SELECT fn_add_conta($1,$2,$3,'A') AS id", [ctx.empresaId, cls, e.descricao])).rows[0].id;
        return (await c.query("SELECT id, codigo, classificacao, descricao, natureza FROM plano_contas WHERE id = $1", [id])).rows[0];
      });
    },
  },

  baixar_parcela: {
    escrita: true,
    definicao: {
      name: "baixar_parcela",
      description:
        "Dá baixa (pagamento ou recebimento) numa parcela de nota fiscal, gerando o lançamento contra a conta financeira (banco ou caixa). " +
        "Antes, confira no extrato (extrato_transacoes) a data e o valor efetivamente pagos.",
      input_schema: {
        type: "object",
        properties: {
          parcela_id: { type: "integer" },
          data: { type: "string", description: "Data do pagamento AAAA-MM-DD" },
          conta_financeira: { type: "string", description: "Classificação/código da conta do banco ou caixa que pagou/recebeu" },
          valor_pago: { type: "number", description: "Valor total movimentado (opcional; padrão = saldo + juros + multa - desconto)" },
          juros: { type: "number" }, multa: { type: "number" }, desconto: { type: "number" },
          transacao_id: { type: "integer", description: "Transação do extrato a marcar como conciliada (opcional)" },
        },
        required: ["parcela_id", "data", "conta_financeira"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "parcela_id", "data", "conta_financeira");
      await garantirDaEmpresa(ctx, "parcelas", e.parcela_id);
      return transacao(ctx.pool, async (c) => {
        const lid = (await c.query("SELECT fn_baixar_parcela($1,$2,$3,$4,$5,$6,$7,$8,$9) AS id",
          [e.parcela_id, dataIso(e.data, "data"), e.conta_financeira, e.valor_pago ?? null, e.juros ?? 0, e.multa ?? 0, e.desconto ?? 0, ctx.usuarioId ?? null, e.transacao_id ?? null])).rows[0].id;
        if (e.transacao_id) {
          await c.query(`UPDATE extrato_transacoes t SET situacao='conciliada', lancamento_id=$1, conciliado_por='ia'
                           FROM contas_bancarias cb WHERE t.id=$2 AND cb.id=t.conta_bancaria_id AND cb.empresa_id=$3 AND t.situacao='pendente'`,
            [lid, e.transacao_id, ctx.empresaId]);
        }
        return { ok: true, lancamento_id: lid };
      });
    },
  },

  baixar_guia: {
    escrita: true,
    definicao: {
      name: "baixar_guia",
      description:
        "Dá baixa numa guia de imposto/encargo (DAS, ICMS, PIS, COFINS, INSS, FGTS, IRRF...), debitando a obrigação e creditando o banco que pagou. " +
        "Juros e multa vão para despesa de multas e juros de mora.",
      input_schema: {
        type: "object",
        properties: {
          guia_id: { type: "integer" },
          data: { type: "string", description: "AAAA-MM-DD" },
          conta_pagamento: { type: "string", description: "Classificação/código da conta do banco" },
          juros: { type: "number" }, multa: { type: "number" },
          transacao_id: { type: "integer" },
        },
        required: ["guia_id", "data", "conta_pagamento"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "guia_id", "data", "conta_pagamento");
      await garantirDaEmpresa(ctx, "guias", e.guia_id);
      return transacao(ctx.pool, async (c) => {
        const lid = (await c.query("SELECT fn_baixar_guia($1,$2,$3,$4,$5,$6,$7) AS id",
          [e.guia_id, dataIso(e.data, "data"), e.conta_pagamento, e.juros ?? 0, e.multa ?? 0, ctx.usuarioId ?? null, e.transacao_id ?? null])).rows[0].id;
        if (e.transacao_id) {
          await c.query(`UPDATE extrato_transacoes t SET situacao='conciliada', lancamento_id=$1, conciliado_por='ia'
                           FROM contas_bancarias cb WHERE t.id=$2 AND cb.id=t.conta_bancaria_id AND cb.empresa_id=$3 AND t.situacao='pendente'`,
            [lid, e.transacao_id, ctx.empresaId]);
        }
        return { ok: true, lancamento_id: lid };
      });
    },
  },

  classificar_transacao: {
    escrita: true,
    definicao: {
      name: "classificar_transacao",
      description: "Contabiliza uma transação pendente do extrato bancário contra uma conta de contrapartida (despesa, receita, fornecedor...).",
      input_schema: {
        type: "object",
        properties: {
          transacao_id: { type: "integer" },
          conta_contrapartida: { type: "string" },
          historico: { type: "string" },
        },
        required: ["transacao_id", "conta_contrapartida"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "transacao_id", "conta_contrapartida");
      await garantirDaEmpresa(ctx, "extrato_transacoes", e.transacao_id, "JOIN contas_bancarias cb ON cb.id = x.conta_bancaria_id");
      const id = (await ctx.pool.query("SELECT fn_contabilizar_transacao($1,$2,$3,'ia',NULL,$4) AS id",
        [e.transacao_id, e.conta_contrapartida, e.historico ?? null, ctx.usuarioId ?? null])).rows[0].id;
      return { ok: true, lancamento_id: id };
    },
  },

  criar_regra_extrato: {
    escrita: true,
    definicao: {
      name: "criar_regra_extrato",
      description:
        "Cria uma regra de contabilização automática de extrato: transações cuja descrição contém o padrão vão para a conta de contrapartida. " +
        "Depois rode conciliar_extrato para aplicar.",
      input_schema: {
        type: "object",
        properties: {
          padrao: { type: "string", description: "Trecho da descrição do extrato (sem acento/maiúsculas importa)" },
          sentido: { type: "string", enum: ["entrada", "saida"] },
          conta_contrapartida: { type: "string" },
          historico: { type: "string" },
          conta_bancaria_id: { type: "integer" },
        },
        required: ["padrao", "conta_contrapartida"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "padrao", "conta_contrapartida");
      if (e.conta_bancaria_id) await garantirDaEmpresa(ctx, "contas_bancarias", e.conta_bancaria_id);
      const r = await ctx.pool.query(
        `INSERT INTO regras_extrato (empresa_id, conta_bancaria_id, padrao, sentido, conta_contrapartida_id, historico)
         VALUES ($1,$2,$3,$4,fn_conta($1,$5),$6) RETURNING *`,
        [ctx.empresaId, e.conta_bancaria_id ?? null, e.padrao, e.sentido ?? null, e.conta_contrapartida, e.historico ?? null]);
      return r.rows[0];
    },
  },

  conciliar_extrato: {
    escrita: true,
    definicao: {
      name: "conciliar_extrato",
      description: "Roda a conciliação automática de uma conta bancária: casa transações com parcelas e guias em aberto e aplica as regras.",
      input_schema: {
        type: "object",
        properties: { conta_bancaria_id: { type: "integer" }, tolerancia_dias: { type: "integer" } },
        required: ["conta_bancaria_id"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "conta_bancaria_id");
      await garantirDaEmpresa(ctx, "contas_bancarias", e.conta_bancaria_id);
      return (await ctx.pool.query("SELECT fn_conciliar_extrato($1,$2,$3) AS r", [e.conta_bancaria_id, e.tolerancia_dias ?? 5, ctx.usuarioId ?? null])).rows[0].r;
    },
  },

  apurar_impostos: {
    escrita: true,
    definicao: {
      name: "apurar_impostos",
      description: "Apura os impostos da competência conforme o regime (Simples: DAS; Presumido/Real: ICMS, IPI, PIS, COFINS, ISS, IRPJ/CSLL trimestral), contabiliza e gera as guias.",
      input_schema: {
        type: "object",
        properties: { competencia: { type: "string", description: "AAAA-MM" } },
        required: ["competencia"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "competencia");
      return (await ctx.pool.query("SELECT fn_apurar_impostos($1,$2,$3) AS r", [ctx.empresaId, competencia(e.competencia), ctx.usuarioId ?? null])).rows[0].r;
    },
  },

  calcular_folha: {
    escrita: true,
    definicao: {
      name: "calcular_folha",
      description: "Calcula (ou recalcula) a folha da competência: INSS, IRRF com redutor de 2026, FGTS, encargos patronais, contabilização e guias.",
      input_schema: {
        type: "object",
        properties: { competencia: { type: "string", description: "AAAA-MM" } },
        required: ["competencia"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "competencia");
      return (await ctx.pool.query("SELECT fn_calcular_folha($1,$2,$3) AS r", [ctx.empresaId, competencia(e.competencia), ctx.usuarioId ?? null])).rows[0].r;
    },
  },

  lancar_evento_folha: {
    escrita: true,
    definicao: {
      name: "lancar_evento_folha",
      description: "Lança um evento variável na folha de um funcionário (hora extra, comissão, falta, adiantamento...). Recalcule a folha depois.",
      input_schema: {
        type: "object",
        properties: {
          funcionario_id: { type: "integer" },
          competencia: { type: "string", description: "AAAA-MM" },
          descricao: { type: "string" },
          tipo: { type: "string", enum: ["provento", "desconto"] },
          valor: { type: "number" },
          incide_encargos: { type: "boolean", description: "Se incide INSS, IRRF e FGTS (padrão true; adiantamento = false)" },
        },
        required: ["funcionario_id", "competencia", "descricao", "tipo", "valor"],
        additionalProperties: false,
      },
    },
    executar: async (ctx, e) => {
      obrig(e, "funcionario_id", "competencia", "descricao", "tipo", "valor");
      await garantirDaEmpresa(ctx, "funcionarios", e.funcionario_id);
      const inc = e.incide_encargos !== false;
      return (await ctx.pool.query(
        `INSERT INTO folha_eventos (funcionario_id, competencia, descricao, tipo, valor, incide_inss, incide_irrf, incide_fgts)
         VALUES ($1,$2,$3,$4,$5,$6,$6,$6) RETURNING *`,
        [e.funcionario_id, competencia(e.competencia), e.descricao, e.tipo, e.valor, inc])).rows[0];
    },
  },
};

export const definicoesFerramentas = (): Anthropic.Beta.Messages.BetaTool[] => Object.values(FERRAMENTAS).map((f) => f.definicao);

/** Executa uma ferramenta e registra a ação na trilha de auditoria. */
export async function executarFerramenta(ctx: ContextoFerramenta, nome: string, entrada: Entrada) {
  const f = FERRAMENTAS[nome];
  const inicio = Date.now();
  let saida: unknown = null;
  let erro: string | null = null;
  try {
    if (!f) throw new Error(`Ferramenta desconhecida: ${nome}`);
    if (!entrada || typeof entrada !== "object") throw new Error("Entrada inválida");
    saida = await f.executar(ctx, entrada);
    return { ok: true as const, saida };
  } catch (e) {
    erro = (e as Error).message;
    return { ok: false as const, erro };
  } finally {
    await ctx.pool.query(
      `INSERT INTO ia_acoes (conversa_id, empresa_id, ferramenta, entrada, saida, erro, escrita, duracao_ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [ctx.conversaId ?? null, ctx.empresaId, nome, JSON.stringify(entrada ?? {}), saida === null ? null : JSON.stringify(saida).slice(0, 100_000), erro, f?.escrita ?? false, Date.now() - inicio],
    ).catch(() => {});
  }
}
