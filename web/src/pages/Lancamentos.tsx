import { Fragment, useState } from "react";
import { api, brl, dataBr, hoje, inicioAno } from "../api.ts";
import type { PaginaProps } from "../App.tsx";
import { CampoConta } from "../contas.tsx";
import { Aviso, Card, useAcao, useDados } from "../ui.tsx";

interface Partida { conta: string; tipo: "D" | "C"; valor: string; historico: string }
const vazia = (tipo: "D" | "C"): Partida => ({ conta: "", tipo, valor: "", historico: "" });

export default function Lancamentos({ base }: PaginaProps) {
  const [filtro, setFiltro] = useState({ inicio: inicioAno(), fim: `${new Date().getFullYear()}-12-31`, busca: "", conta: "" });
  const { dados, recarregar } = useDados(() => api("GET", `${base}/lancamentos?${new URLSearchParams(filtro)}`), [base, filtro]);
  const [novo, setNovo] = useState({ data: hoje(), historico: "", partidas: [vazia("D"), vazia("C")] });
  const { msg, executar } = useAcao();
  const [aberto, setAberto] = useState<number | null>(null);

  const num = (s: string) => Number(String(s).replace(/\./g, "").replace(",", ".")) || 0;
  const deb = novo.partidas.filter((p) => p.tipo === "D").reduce((s, p) => s + num(p.valor), 0);
  const cre = novo.partidas.filter((p) => p.tipo === "C").reduce((s, p) => s + num(p.valor), 0);
  const muda = (i: number, campo: keyof Partida, v: string) =>
    setNovo({ ...novo, partidas: novo.partidas.map((p, j) => (j === i ? { ...p, [campo]: v } : p)) });

  const salvar = () => executar(async () => {
    const r = await api("POST", `${base}/lancamentos`, { ...novo, partidas: novo.partidas.filter((p) => p.conta && p.valor).map((p) => ({ ...p, valor: num(p.valor) })) });
    setNovo({ data: novo.data, historico: "", partidas: [vazia("D"), vazia("C")] });
    recarregar();
    return r;
  }, (r) => `Lançamento nº ${r.numero} gravado.`);

  return (
    <>
      <h1>Lançamentos contábeis</h1>
      <Card titulo="Novo lançamento">
        <div className="linha">
          <input type="date" value={novo.data} onChange={(e) => setNovo({ ...novo, data: e.target.value })} />
          <input className="cresce" placeholder="Histórico" value={novo.historico} onChange={(e) => setNovo({ ...novo, historico: e.target.value })} />
        </div>
        {novo.partidas.map((p, i) => (
          <div className="linha" key={i}>
            <select value={p.tipo} onChange={(e) => muda(i, "tipo", e.target.value)}><option value="D">Débito</option><option value="C">Crédito</option></select>
            <CampoConta base={base} valor={p.conta} mudar={(v) => muda(i, "conta", v)} />
            <input className="valor" placeholder="0,00" value={p.valor} onChange={(e) => muda(i, "valor", e.target.value)} />
            <input className="cresce" placeholder="Complemento (opcional)" value={p.historico} onChange={(e) => muda(i, "historico", e.target.value)} />
          </div>
        ))}
        <div className="linha">
          <button onClick={() => setNovo({ ...novo, partidas: [...novo.partidas, vazia(deb > cre ? "C" : "D")] })}>+ Partida</button>
          <span className={`totais ${Math.abs(deb - cre) > 0.001 ? "neg" : ""}`}>Débitos {brl(deb)} · Créditos {brl(cre)} · Diferença {brl(deb - cre)}</span>
          <button className="primario" onClick={salvar} disabled={Math.abs(deb - cre) > 0.001 || deb === 0}>Gravar</button>
        </div>
        <Aviso {...msg} />
      </Card>
      <Card titulo="Consulta" acoes={
        <div className="linha">
          <input type="date" value={filtro.inicio} onChange={(e) => setFiltro({ ...filtro, inicio: e.target.value })} />
          <input type="date" value={filtro.fim} onChange={(e) => setFiltro({ ...filtro, fim: e.target.value })} />
          <CampoConta base={base} valor={filtro.conta} mudar={(v) => setFiltro({ ...filtro, conta: v })} placeholder="Filtrar por conta" />
          <input placeholder="Buscar histórico" value={filtro.busca} onChange={(e) => setFiltro({ ...filtro, busca: e.target.value })} />
        </div>}>
        <table>
          <thead><tr><th>Nº</th><th>Data</th><th>Histórico</th><th>Origem</th><th className="num">Valor</th><th></th></tr></thead>
          <tbody>{(dados ?? []).map((l: any) => (
            <Fragment key={l.id}>
              <tr onClick={() => setAberto(aberto === l.id ? null : l.id)} className={`clicavel ${l.estornado_por ? "estornado" : ""}`}>
                <td>{l.numero}</td><td>{dataBr(l.data)}</td><td>{l.historico}</td>
                <td><span className={`tag ${l.origem}`}>{l.origem}</span></td><td className="num">{brl(l.valor)}</td>
                <td>{!l.estornado_por && l.origem !== "estorno" && <button className="link" onClick={(e) => { e.stopPropagation(); executar(() => api("POST", `${base}/lancamentos/${l.id}/estornar`, {}).then(recarregar), "Lançamento estornado."); }}>Estornar</button>}</td>
              </tr>
              {aberto === l.id && l.partidas.map((p: any) => (
                <tr key={`p${p.id}`} className="partida"><td></td><td>{p.tipo}</td><td colSpan={2}>{p.classificacao} {p.descricao}{p.historico ? ` — ${p.historico}` : ""}</td><td className="num">{brl(p.valor)}</td><td></td></tr>
              ))}
            </Fragment>
          ))}</tbody>
        </table>
      </Card>
    </>
  );
}
