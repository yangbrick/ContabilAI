import { useState } from "react";
import { api, dataBr, hoje, sessao } from "../api.ts";
import type { PaginaProps } from "../App.tsx";
import { Aviso, Card, useAcao, useDados } from "../ui.tsx";

export default function Obrigacoes({ base }: PaginaProps) {
  const [ano, setAno] = useState(new Date().getFullYear());
  const { dados } = useDados(() => api<any[]>("GET", `${base}/obrigacoes?ano=${ano}`), [base, ano]);
  const [anoEcd, setAnoEcd] = useState(new Date().getFullYear() - 1);
  const [comp, setComp] = useState("");
  const { msg, executar } = useAcao();
  const baixarEcd = async () => {
    const r = await fetch(`${base}/sped/ecd?ano=${anoEcd}`, { headers: { authorization: `Bearer ${sessao.token}` } });
    if (!r.ok) throw new Error((await r.json()).erro);
    const url = URL.createObjectURL(await r.blob());
    Object.assign(document.createElement("a"), { href: url, download: `ECD_${anoEcd}.txt` }).click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <h1>Obrigações e SPED</h1>
      <div className="grade2">
        <Card titulo="SPED Contábil (ECD)">
          <p className="sub">Gera o arquivo com plano de contas, saldos mensais, lançamentos, encerramento e demonstrações. Valide no PVA da Receita antes de transmitir.</p>
          <div className="linha">
            <input type="number" value={anoEcd} onChange={(e) => setAnoEcd(Number(e.target.value))} />
            <button className="primario" onClick={() => executar(baixarEcd, "Arquivo gerado.")}>Gerar ECD</button>
            <button onClick={() => executar(() => api("POST", `${base}/encerramento`, { ano: anoEcd }), (r) => `Exercício encerrado (lançamento ${r.lancamento_id}).`)}>Encerrar exercício</button>
          </div>
        </Card>
        <Card titulo="Fechamento de período">
          <p className="sub">Um mês fechado não aceita lançamentos, alterações nem estornos.</p>
          <div className="linha">
            <input type="month" value={comp} onChange={(e) => setComp(e.target.value)} />
            <button onClick={() => executar(() => api("POST", `${base}/periodos-fechados`, { competencia: `${comp}-01` }), "Período fechado.")}>Fechar</button>
            <button onClick={() => executar(() => api("DELETE", `${base}/periodos-fechados/${comp}-01`), "Período reaberto.")}>Reabrir</button>
          </div>
        </Card>
      </div>
      <Aviso {...msg} />
      <Card titulo="Calendário de obrigações" acoes={<input type="number" value={ano} onChange={(e) => setAno(Number(e.target.value))} />}>
        <table><thead><tr><th>Vencimento</th><th>Obrigação</th><th>Periodicidade</th><th>Observação</th></tr></thead>
          <tbody>{(dados ?? []).map((o, i) => (
            <tr key={i} className={o.vencimento < hoje() ? "passado" : ""}><td>{dataBr(o.vencimento)}</td><td>{o.obrigacao}</td><td>{o.periodicidade}</td><td className="pequeno">{o.observacao}</td></tr>))}</tbody></table>
      </Card>
    </>
  );
}
