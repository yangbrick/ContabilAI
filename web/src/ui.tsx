import { useCallback, useEffect, useState, type ReactNode } from "react";
import { brl } from "./api.ts";

/** Carrega dados de uma função assíncrona e expõe recarregar. */
export function useDados<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [dados, setDados] = useState<T | null>(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(false);
  const carregar = useCallback(async () => {
    setCarregando(true); setErro("");
    try { setDados(await fn()); } catch (e) { setErro((e as Error).message); } finally { setCarregando(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { carregar(); }, [carregar]);
  return { dados, erro, carregando, recarregar: carregar };
}

export function Valor({ v, sinal }: { v: number; sinal?: boolean }) {
  return <span className={`num ${v < 0 ? "neg" : ""}`}>{sinal && v > 0 ? "+" : ""}{brl(v)}</span>;
}

export function Card({ titulo, children, acoes }: { titulo: string; children: ReactNode; acoes?: ReactNode }) {
  return (
    <section className="card">
      <header><h2>{titulo}</h2><div className="acoes">{acoes}</div></header>
      {children}
    </section>
  );
}

export function Aviso({ erro, ok }: { erro?: string; ok?: string }) {
  if (erro) return <div className="aviso erro">{erro}</div>;
  if (ok) return <div className="aviso ok">{ok}</div>;
  return null;
}

/** Executa uma ação e mostra o resultado (ou o erro) ao usuário. */
export function useAcao() {
  const [msg, setMsg] = useState<{ erro?: string; ok?: string }>({});
  const executar = async (fn: () => Promise<unknown>, sucesso: string | ((r: any) => string)) => {
    setMsg({});
    try { const r = await fn(); setMsg({ ok: typeof sucesso === "string" ? sucesso : sucesso(r) }); return r; }
    catch (e) { setMsg({ erro: (e as Error).message }); }
  };
  return { msg, executar, limpar: () => setMsg({}) };
}

export const lerArquivo = (f: File, como: "texto" | "binario" = "texto") =>
  como === "texto" ? f.text() : f.arrayBuffer();
