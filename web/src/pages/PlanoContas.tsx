import { useState } from "react";
import { api } from "../api.ts";
import type { PaginaProps } from "../App.tsx";
import { CampoConta, recarregarContas, type Conta } from "../contas.tsx";
import { Aviso, Card, useAcao, useDados } from "../ui.tsx";

export default function PlanoContas({ base }: PaginaProps) {
  const { dados, recarregar } = useDados(() => api<Conta[]>("GET", `${base}/plano-contas`), [base]);
  const [nova, setNova] = useState({ conta_superior: "", descricao: "", classificacao: "" });
  const [busca, setBusca] = useState("");
  const { msg, executar } = useAcao();
  const lista = (dados ?? []).filter((c) => !busca || `${c.classificacao} ${c.descricao} ${c.codigo}`.toLowerCase().includes(busca.toLowerCase()));
  return (
    <>
      <h1>Plano de contas</h1>
      <Card titulo="Nova conta analítica">
        <div className="linha">
          <CampoConta base={base} sinteticas valor={nova.conta_superior} mudar={(v) => setNova({ ...nova, conta_superior: v })} placeholder="Conta superior (sintética)" />
          <input className="cresce" placeholder="Descrição" value={nova.descricao} onChange={(e) => setNova({ ...nova, descricao: e.target.value })} />
          <input placeholder="Classificação (automática)" value={nova.classificacao} onChange={(e) => setNova({ ...nova, classificacao: e.target.value })} />
          <button className="primario" onClick={() => executar(async () => {
            const r = await api("POST", `${base}/plano-contas`, { ...nova, classificacao: nova.classificacao || undefined });
            recarregarContas(base); recarregar(); setNova({ conta_superior: nova.conta_superior, descricao: "", classificacao: "" }); return r;
          }, (r) => `Conta ${r.classificacao} criada (código ${r.codigo}).`)}>Criar</button>
        </div>
        <Aviso {...msg} />
      </Card>
      <Card titulo={`${lista.length} contas`} acoes={<input placeholder="Buscar" value={busca} onChange={(e) => setBusca(e.target.value)} />}>
        <table>
          <thead><tr><th>Código</th><th>Classificação</th><th>Descrição</th><th>Tipo</th><th>Natureza</th><th></th></tr></thead>
          <tbody>{lista.map((c) => (
            <tr key={c.id} className={`${c.tipo === "S" ? "sintetica" : ""} ${c.ativa ? "" : "inativa"}`}>
              <td>{c.codigo}</td><td style={{ paddingLeft: 8 + c.nivel * 10 }}>{c.classificacao}</td><td>{c.descricao}</td>
              <td>{c.tipo === "S" ? "Sintética" : "Analítica"}</td><td>{c.natureza === "D" ? "Devedora" : "Credora"}</td>
              <td>{c.tipo === "A" && <button className="link" onClick={() => executar(() => api("PATCH", `${base}/plano-contas/${c.id}`, { ativa: !c.ativa }).then(() => { recarregarContas(base); recarregar(); }), c.ativa ? "Conta inativada." : "Conta reativada.")}>{c.ativa ? "Inativar" : "Reativar"}</button>}</td>
            </tr>))}</tbody>
        </table>
      </Card>
    </>
  );
}
