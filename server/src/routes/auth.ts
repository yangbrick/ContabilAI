import type { FastifyPluginAsync } from "fastify";
import { conferirSenha, emitirToken, hashSenha } from "../auth.ts";

const rotas: FastifyPluginAsync = async (app) => {
  // O primeiro usuário vira administrador; depois, só um admin autenticado cria usuários (rota /api/usuarios).
  app.post("/registrar", async (req, rep) => {
    const { nome, email, senha } = req.body as any;
    if (!nome || !email || !senha || String(senha).length < 8) return rep.code(400).send({ erro: "Informe nome, e-mail e senha (mínimo 8 caracteres)" });
    const existe = (await app.db.query("SELECT count(*)::int AS n FROM usuarios")).rows[0].n;
    if (existe > 0) return rep.code(403).send({ erro: "Cadastro aberto apenas para o primeiro usuário. Peça a um administrador." });
    const u = (await app.db.query("INSERT INTO usuarios (nome, email, senha_hash, papel) VALUES ($1,lower($2),$3,'admin') RETURNING id, nome, papel",
      [nome, email, hashSenha(senha)])).rows[0];
    return { token: emitirToken({ uid: u.id, nome: u.nome, papel: u.papel }), usuario: u };
  });

  app.post("/login", async (req, rep) => {
    const { email, senha } = req.body as any;
    const u = (await app.db.query("SELECT * FROM usuarios WHERE email = lower($1)", [email ?? ""])).rows[0];
    if (!u || !conferirSenha(String(senha ?? ""), u.senha_hash)) return rep.code(401).send({ erro: "E-mail ou senha inválidos" });
    return { token: emitirToken({ uid: u.id, nome: u.nome, papel: u.papel }), usuario: { id: u.id, nome: u.nome, papel: u.papel } };
  });

  app.get("/estado", async () => ({ possui_usuarios: (await app.db.query("SELECT count(*)::int AS n FROM usuarios")).rows[0].n > 0 }));
};
export default rotas;
