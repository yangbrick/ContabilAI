import crypto from "node:crypto";

const segredo = () => process.env.JWT_SECRET || "dev-inseguro-troque";

export function hashSenha(senha: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const h = crypto.scryptSync(senha, salt, 64).toString("hex");
  return `scrypt$${salt}$${h}`;
}

export function conferirSenha(senha: string, armazenado: string): boolean {
  const [alg, salt, h] = armazenado.split("$");
  if (alg !== "scrypt" || !salt || !h) return false;
  const calc = crypto.scryptSync(senha, salt, 64);
  return crypto.timingSafeEqual(calc, Buffer.from(h, "hex"));
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

export interface Sessao { uid: number; nome: string; papel: string; exp: number }

export function emitirToken(s: Omit<Sessao, "exp">, horas = 12): string {
  const corpo = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ ...s, exp: Math.floor(Date.now() / 1000) + horas * 3600 })}`;
  const sig = crypto.createHmac("sha256", segredo()).update(corpo).digest("base64url");
  return `${corpo}.${sig}`;
}

export function validarToken(token: string): Sessao | null {
  const [h, p, sig] = token.split(".");
  if (!h || !p || !sig) return null;
  const esperado = crypto.createHmac("sha256", segredo()).update(`${h}.${p}`).digest("base64url");
  if (esperado.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(sig))) return null;
  const s = JSON.parse(Buffer.from(p, "base64url").toString()) as Sessao;
  if (s.exp < Date.now() / 1000) return null;
  return s;
}
