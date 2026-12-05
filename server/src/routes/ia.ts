import type { FastifyPluginAsync } from "fastify";
import Anthropic from "@anthropic-ai/sdk";
import { eid, usuarioId } from "../app.ts";
import { conversar } from "../ai/agente.ts";

const rotas: FastifyPluginAsync = async (app) => {
  app.post("/ia/chat", async (req, rep) => {
    const b = req.body as any;
    if (!b?.mensagem) return rep.code(400).send({ erro: "Envie a mensagem" });
    try {
      return await conversar(app.db, { empresaId: eid(req), usuarioId: usuarioId(req), conversaId: b.conversa_id, mensagem: String(b.mensagem) });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || /authentication method|apiKey/i.test((e as Error).message)) return rep.code(503).send({ erro: "Configure a chave da API da Anthropic (ANTHROPIC_API_KEY) no servidor para usar o assistente." });
      if (e instanceof Anthropic.RateLimitError) return rep.code(429).send({ erro: "Limite de uso da API atingido; tente de novo em instantes." });
      if (e instanceof Anthropic.APIError) return rep.code(502).send({ erro: `Erro da API da Anthropic: ${e.message}` });
      throw e;
    }
  });

  app.get("/ia/conversas", async (req) =>
    (await app.db.query("SELECT id, titulo, criado_em, atualizado_em FROM ia_conversas WHERE empresa_id = $1 ORDER BY atualizado_em DESC LIMIT 50", [eid(req)])).rows);

  /** Mensagens da conversa em formato simples para a tela (texto do usuário, texto do assistente e ferramentas usadas). */
  app.get("/ia/conversas/:id", async (req) => {
    const c = (await app.db.query("SELECT * FROM ia_conversas WHERE id = $1 AND empresa_id = $2", [(req.params as any).id, eid(req)])).rows[0];
    if (!c) throw Object.assign(new Error("Conversa não encontrada"), { statusCode: 404 });
    const itens: { papel: string; texto: string; ferramentas?: string[] }[] = [];
    for (const m of c.mensagens) {
      if (typeof m.content === "string") { itens.push({ papel: m.role, texto: m.content }); continue; }
      const textos = m.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
      const ferr = m.content.filter((b: any) => b.type === "tool_use").map((b: any) => b.name);
      if (m.role === "assistant" && (textos || ferr.length)) itens.push({ papel: "assistant", texto: textos, ferramentas: ferr });
    }
    return { id: c.id, titulo: c.titulo, itens };
  });

  app.get("/ia/acoes", async (req) =>
    (await app.db.query("SELECT * FROM ia_acoes WHERE empresa_id = $1 ORDER BY id DESC LIMIT 200", [eid(req)])).rows);
};
export default rotas;
