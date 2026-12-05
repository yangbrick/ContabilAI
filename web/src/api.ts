export const sessao = {
  get token() { return localStorage.getItem("token") ?? ""; },
  set token(v: string) { v ? localStorage.setItem("token", v) : localStorage.removeItem("token"); },
};

export class ErroApi extends Error {}

export async function api<T = any>(metodo: string, url: string, corpo?: unknown, tipo?: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (sessao.token) headers.authorization = `Bearer ${sessao.token}`;
  let body: BodyInit | undefined;
  if (corpo instanceof Blob || corpo instanceof ArrayBuffer) { body = corpo as BodyInit; headers["content-type"] = tipo ?? "application/octet-stream"; }
  else if (typeof corpo === "string") { body = corpo; headers["content-type"] = tipo ?? "text/plain"; }
  else if (corpo !== undefined) { body = JSON.stringify(corpo); headers["content-type"] = "application/json"; }
  const r = await fetch(url, { method: metodo, headers, body });
  if (r.status === 401 && !url.startsWith("/api/auth")) { sessao.token = ""; location.reload(); }
  const ct = r.headers.get("content-type") ?? "";
  const dados = ct.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw new ErroApi((dados as any)?.erro ?? `Erro ${r.status}`);
  return dados as T;
}

export const brl = (v: number | null | undefined) =>
  v === null || v === undefined ? "" : v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const dataBr = (d?: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "");
export const dc = (v: number) => (v === 0 ? "" : v > 0 ? "D" : "C");
export const hoje = () => new Date().toISOString().slice(0, 10);
export const inicioAno = () => `${new Date().getFullYear()}-01-01`;
export const mesAtual = () => new Date().toISOString().slice(0, 7);
