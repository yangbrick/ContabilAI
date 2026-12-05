import Anthropic from "@anthropic-ai/sdk";
import type pg from "pg";
import { definicoesFerramentas, executarFerramenta, FERRAMENTAS } from "./ferramentas.ts";

type Msg = Anthropic.Beta.Messages.BetaMessageParam;

export const MODELO = () => process.env.IA_MODELO || "claude-opus-5-5";
const MAX_ITERACOES = 25;

const SISTEMA = `Você é o assistente contábil embutido no ContábilAI, um sistema de contabilidade brasileiro (escrita fiscal, contábil, folha, conciliação bancária e obrigações).
Você trabalha direto no banco de dados PostgreSQL do sistema por meio das ferramentas disponíveis.

Como trabalhar:
- Responda sempre em português do Brasil, de forma objetiva, como um contador experiente falaria com outro.
- Antes de afirmar números, consulte o banco. Antes de gravar, confira contas, saldos e documentos (ex.: confira no extrato a data e o valor pagos antes de dar baixa).
- Use apenas contas analíticas nos lançamentos e respeite partidas dobradas. Se faltar uma conta, crie-a com criar_conta no grupo correto.
- Gravações passam por funções validadas do banco; se uma ferramenta retornar erro, leia a mensagem, corrija e tente de novo, ou explique o impedimento.
- Ao terminar uma tarefa que gravou dados, liste o que foi feito (números dos lançamentos, baixas, regras criadas) para o usuário poder conferir; tudo pode ser estornado.
- Quando o pedido for ambíguo e gravar algo errado for caro de desfazer (por exemplo, muitas baixas), pergunte antes. Para tarefas claras, execute.
- Legislação: tabelas de INSS/IRRF de 2026 e o redutor da Lei 15.270/2025 já estão no banco. Avise quando uma regra fiscal depender de detalhe que o sistema não modela (ex.: substituição tributária específica de uma UF).

Convenções do banco:
- Valores numeric(15,2). Datas no formato AAAA-MM-DD. Competências são o primeiro dia do mês.
- plano_contas: classificacao (1.1.01.001), codigo (reduzido), tipo S/A, grupo ativo/passivo/pl/receita/despesa.
- lancamentos + partidas (tipo D/C). origem indica quem gerou (manual, fiscal, parcela, guia, folha, banco, apuracao, ia...).
- notas_fiscais/notas_itens, participantes, parcelas (pagar/receber) e parcelas_baixas, guias (impostos e encargos), apuracoes.
- contas_bancarias, extrato_transacoes (valor negativo = saída; situacao pendente/conciliada), regras_extrato.
- funcionarios, folha_eventos, folhas, folha_itens.
- empresa_contas_config liga chaves (caixa, fornecedores, clientes, icms_recolher...) às contas padrão.`;

export interface ResultadoChat {
  conversa_id: number;
  resposta: string;
  acoes: { ferramenta: string; entrada: unknown; ok: boolean; erro?: string }[];
  parou_por: string | null;
  modelo: string;
}

function contextoEmpresa(e: any) {
  return `Empresa atual: id=${e.id}, ${e.razao_social} (CNPJ ${e.cnpj}), regime ${e.regime_tributario}` +
    `${e.anexo_simples ? ` anexo ${e.anexo_simples}` : ""}, atividade ${e.atividade}, UF ${e.uf ?? "-"}. ` +
    `Filtre todas as consultas por empresa_id = ${e.id}. Data de hoje: ${new Date().toISOString().slice(0, 10)}.`;
}

let cliente: Anthropic | null = null;
const obterCliente = () => (cliente ??= new Anthropic());

export async function conversar(pool: pg.Pool, params: {
  empresaId: number; usuarioId?: number; conversaId?: number; mensagem: string;
  clienteApi?: Pick<Anthropic, "beta">;
}): Promise<ResultadoChat> {
  const api = params.clienteApi ?? obterCliente(); // falha cedo, antes de gravar, se faltar credencial
  const empresa = (await pool.query("SELECT * FROM empresas WHERE id = $1", [params.empresaId])).rows[0];
  if (!empresa) throw new Error("Empresa não encontrada");

  let conversaId = params.conversaId;
  let mensagens: Msg[] = [];
  if (conversaId) {
    const r = await pool.query("SELECT mensagens, empresa_id FROM ia_conversas WHERE id = $1", [conversaId]);
    if (!r.rowCount || r.rows[0].empresa_id !== params.empresaId) throw new Error("Conversa não encontrada para esta empresa");
    mensagens = r.rows[0].mensagens;
  } else {
    conversaId = (await pool.query(
      "INSERT INTO ia_conversas (empresa_id, usuario_id, titulo) VALUES ($1,$2,$3) RETURNING id",
      [params.empresaId, params.usuarioId ?? null, params.mensagem.slice(0, 80)])).rows[0].id as number;
  }

  // O histórico só recebe acréscimos (nunca é editado), preservando os blocos de raciocínio entre turnos.
  mensagens.push({ role: "user", content: params.mensagem });
  const salvar = () => pool.query("UPDATE ia_conversas SET mensagens = $2, atualizado_em = now() WHERE id = $1", [conversaId, JSON.stringify(mensagens)]);

  const ctx = { pool, empresaId: params.empresaId, usuarioId: params.usuarioId, conversaId };
  const acoes: ResultadoChat["acoes"] = [];
  let resposta = "";
  let parou: string | null = null;
  let modeloUsado = MODELO();

  for (let i = 0; i < MAX_ITERACOES; i++) {
    const r = await api.beta.messages.create({
      model: MODELO(),
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      system: [
        { type: "text", text: SISTEMA, cache_control: { type: "ephemeral" } },
        { type: "text", text: contextoEmpresa(empresa) },
      ],
      tools: definicoesFerramentas(),
      messages: mensagens,
    });
    modeloUsado = r.model;
    parou = r.stop_reason;
    mensagens.push({ role: "assistant", content: r.content as Anthropic.Beta.Messages.BetaContentBlockParam[] });
    const texto = r.content.filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n");
    if (texto) resposta = texto;

    if (r.stop_reason === "refusal") {
      resposta = resposta || "O modelo recusou este pedido.";
      break;
    }
    if (r.stop_reason === "pause_turn") continue;
    if (r.stop_reason !== "tool_use") break;

    const usos = r.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
    const resultados: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
    // Leituras rodam em paralelo; escritas em sequência, na ordem pedida.
    const leituras = usos.filter((u) => !FERRAMENTAS[u.name]?.escrita);
    const escritas = usos.filter((u) => FERRAMENTAS[u.name]?.escrita);
    const exec = async (u: Anthropic.Beta.Messages.BetaToolUseBlock) => {
      const out = await executarFerramenta(ctx, u.name, u.input as Record<string, unknown>);
      acoes.push({ ferramenta: u.name, entrada: u.input, ok: out.ok, erro: out.ok ? undefined : out.erro });
      return {
        type: "tool_result" as const,
        tool_use_id: u.id,
        content: JSON.stringify(out.ok ? out.saida : { erro: out.erro }).slice(0, 60_000),
        is_error: !out.ok,
      };
    };
    resultados.push(...(await Promise.all(leituras.map(exec))));
    for (const u of escritas) resultados.push(await exec(u));
    // devolve na mesma ordem dos pedidos
    resultados.sort((a, b) => usos.findIndex((u) => u.id === a.tool_use_id) - usos.findIndex((u) => u.id === b.tool_use_id));
    mensagens.push({ role: "user", content: resultados });
    await salvar();
  }
  await salvar();
  if (parou === "max_tokens") resposta += "\n\n(A resposta foi interrompida pelo limite de tamanho.)";
  return { conversa_id: conversaId!, resposta, acoes, parou_por: parou, modelo: modeloUsado };
}
