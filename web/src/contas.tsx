import { useEffect, useState } from "react";
import { api } from "./api.ts";

export interface Conta { id: number; codigo: number; classificacao: string; descricao: string; tipo: "S" | "A"; nivel: number; grupo: string; natureza: string; ativa: boolean }

const cache = new Map<string, Promise<Conta[]>>();
export const recarregarContas = (base: string) => cache.delete(base);

export function useContas(base: string) {
  const [contas, setContas] = useState<Conta[]>([]);
  useEffect(() => {
    if (!cache.has(base)) cache.set(base, api<Conta[]>("GET", `${base}/plano-contas`));
    cache.get(base)!.then(setContas).catch(() => cache.delete(base));
  }, [base]);
  return contas;
}

/** Campo de conta com busca por classificação, código ou descrição (só analíticas). */
export function CampoConta({ base, valor, mudar, placeholder, sinteticas }: { base: string; valor: string; mudar: (v: string) => void; placeholder?: string; sinteticas?: boolean }) {
  const contas = useContas(base);
  const id = `contas-${base.replace(/\W/g, "")}-${sinteticas ? "s" : "a"}`;
  return (
    <>
      <input list={id} value={valor} onChange={(e) => mudar(e.target.value.split(" ")[0])} placeholder={placeholder ?? "Conta"} className="campo-conta" />
      <datalist id={id}>
        {contas.filter((c) => (sinteticas ? c.tipo === "S" : c.tipo === "A") && c.ativa).map((c) => (
          <option key={c.id} value={`${c.classificacao} ${c.descricao}`}>{c.codigo}</option>
        ))}
      </datalist>
    </>
  );
}
