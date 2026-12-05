import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { validarToken, type Sessao } from "./auth.ts";
import rotasAuth from "./routes/auth.ts";
import rotasEmpresas from "./routes/empresas.ts";
import rotasContabil from "./routes/contabil.ts";
import rotasFiscal from "./routes/fiscal.ts";
import rotasBanco from "./routes/banco.ts";
import rotasFolha from "./routes/folha.ts";
import rotasIa from "./routes/ia.ts";

declare module "fastify" {
  interface FastifyInstance { db: pg.Pool }
  interface FastifyRequest { sessao?: Sessao }
}

export const usuarioId = (req: FastifyRequest) => req.sessao?.uid;
export const eid = (req: FastifyRequest) => Number((req.params as any).eid);

export async function criarApp(pool: pg.Pool, opcoes: { log?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opcoes.log ?? false, bodyLimit: 30 * 1024 * 1024 });
  app.decorate("db", pool);

  // Texto puro (OFX, XML) chega como string
  app.addContentTypeParser(["text/plain", "application/xml", "text/xml", "application/x-ofx"], { parseAs: "string" }, (_r, body, done) => done(null, body));
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_r, body, done) => done(null, body));

  app.addHook("onRequest", async (req, rep) => {
    if (!req.url.startsWith("/api/") || req.url.startsWith("/api/auth/")) return;
    const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const s = token ? validarToken(token) : null;
    if (!s) return rep.code(401).send({ erro: "Não autenticado" });
    req.sessao = s;
  });

  // Erros do banco (RAISE EXCEPTION, constraints) viram 400 com a mensagem em português
  app.setErrorHandler((err: any, _req, rep) => {
    const pgErro = typeof err.code === "string" && /^[0-9A-Z]{5}$/.test(err.code);
    const status = err.statusCode ?? (pgErro ? 400 : 500);
    if (status >= 500) app.log.error(err);
    rep.code(status).send({ erro: err.message, detalhe: err.detail });
  });

  await app.register(rotasAuth, { prefix: "/api/auth" });
  await app.register(rotasEmpresas, { prefix: "/api" });
  await app.register(rotasContabil, { prefix: "/api/empresas/:eid" });
  await app.register(rotasFiscal, { prefix: "/api/empresas/:eid" });
  await app.register(rotasBanco, { prefix: "/api/empresas/:eid" });
  await app.register(rotasFolha, { prefix: "/api/empresas/:eid" });
  await app.register(rotasIa, { prefix: "/api/empresas/:eid" });

  // Interface web compilada (npm run build)
  const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist");
  if (fs.existsSync(web)) {
    await app.register(fastifyStatic, { root: web });
    app.setNotFoundHandler((req, rep) => (req.url.startsWith("/api/") ? rep.code(404).send({ erro: "Rota não encontrada" }) : rep.sendFile("index.html")));
  }
  return app;
}
