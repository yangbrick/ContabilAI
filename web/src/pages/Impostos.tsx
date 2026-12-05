import { useState } from "react";
import { api, brl, dataBr, hoje, mesAtual } from "../api.ts";
import type { PaginaProps } from "../App.tsx";
import { CampoConta } from "../contas.tsx";
import { Aviso, Card, useAcao, useDados } from "../ui.tsx";

export default function Impostos({ empresa, base }: PaginaProps) {
  const [comp, setComp] = useState(mesAtual());
  const [situacao, setSituacao] = useState("aberta");
  const guias = useDados(() => api("GET", `${base}/guias?situacao=${situacao}`), [base, situacao]);
  const apur = useDados(() => api("GET", `${base}/apuracoes`), [base]);
  const { msg, executar } = useAcao();
  const [baixa, setBaixa] = useState<any>(null);
  const num = (s: string) => (s ? Number(String(s).replace(/\./g, "").replace(",", ".")) : 0);
  return (
    <>
      <h1>Impostos e guias</h1>
      <Card titulo={`Apuração · ${empresa.regime_tributario === "simples" ? `Simples Nacional (Anexo ${empresa.anexo_simples ?? "I"})` : `Lucro ${empresa.regime_tributario}`}`}>
        <div className="linha">
          <input type="month" value={comp} onChange={(e) => setComp(e.target.value)} />
          <button className="primario" onClick={() => executar(async () => { const r = await api("POST", `${base}/apuracao`, { competencia: comp }); guias.recarregar(); apur.recarregar(); return r; },
            (r) => r.regime === "simples" ? `DAS de ${comp}: R$ ${brl(r.das)} (alíquota efetiva ${(r.aliquota_efetiva * 100).toFixed(4)}%, RBT12 ${brl(r.rbt12)}).`
              : `Apuração concluída: ${(r.tributos ?? []).map((t: any) => `${t.tributo} ${brl(t.devido)}`).join(" · ")}`)}>Apurar competência</button>
          <span className="sub">Refazer a apuração estorna a anterior e substitui as guias em aberto.</span>
        </div>
        <Aviso {...msg} />
      </Card>
      {baixa && (
        <Card titulo={`Baixar guia ${baixa.tributo} ${baixa.competencia.slice(0, 7)} · ${brl(baixa.valor)}`} acoes={<button onClick={() => setBaixa(null)}>Cancelar</button>}>
          <div className="linha">
            <input type="date" value={baixa.data} onChange={(e) => setBaixa({ ...baixa, data: e.target.value })} />
            <CampoConta base={base} valor={baixa.conta} mudar={(v) => setBaixa({ ...baixa, conta: v })} placeholder="Banco que pagou" />
            <input className="valor" placeholder="Juros" value={baixa.juros} onChange={(e) => setBaixa({ ...baixa, juros: e.target.value })} />
            <input className="valor" placeholder="Multa" value={baixa.multa} onChange={(e) => setBaixa({ ...baixa, multa: e.target.value })} />
            <button className="primario" onClick={() => executar(async () => {
              await api("POST", `${base}/guias/${baixa.id}/baixar`, { data: baixa.data, conta_pagamento: baixa.conta, juros: num(baixa.juros), multa: num(baixa.multa) });
              setBaixa(null); guias.recarregar();
            }, "Guia baixada.")}>Confirmar</button>
          </div>
        </Card>)}
      <Card titulo="Guias" acoes={<select value={situacao} onChange={(e) => setSituacao(e.target.value)}><option value="aberta">Em aberto</option><option value="paga">Pagas</option><option value="">Todas</option></select>}>
        <table>
          <thead><tr><th>Tributo</th><th>Competência</th><th>Vencimento</th><th>Código</th><th>Origem</th><th className="num">Valor</th><th>Situação</th><th></th></tr></thead>
          <tbody>{(guias.dados ?? []).map((g: any) => (
            <tr key={g.id} className={g.situacao === "aberta" && g.vencimento < hoje() ? "vencida" : ""}>
              <td><b>{g.tributo}</b></td><td>{g.competencia.slice(5, 7)}/{g.competencia.slice(0, 4)}</td><td>{dataBr(g.vencimento)}</td><td>{g.codigo_receita}</td><td>{g.origem}</td>
              <td className="num">{brl(g.valor)}</td><td>{g.situacao}{g.data_pagamento ? ` em ${dataBr(g.data_pagamento)}` : ""}</td>
              <td>{g.situacao === "aberta" && <button className="link" onClick={() => setBaixa({ ...g, data: hoje(), conta: "", juros: "", multa: "" })}>Baixar</button>}</td>
            </tr>))}</tbody>
        </table>
      </Card>
      <Card titulo="Histórico de apurações">
        <table>
          <thead><tr><th>Competência</th><th>Tributo</th><th className="num">Base</th><th className="num">Débitos</th><th className="num">Créditos</th><th className="num">Devido</th><th className="num">Saldo credor</th></tr></thead>
          <tbody>{(apur.dados ?? []).map((a: any) => (
            <tr key={a.id}><td>{a.competencia.slice(0, 7)}</td><td>{a.tributo}</td><td className="num">{brl(a.base_calculo)}</td><td className="num">{brl(a.debitos)}</td>
              <td className="num">{brl(a.creditos + a.saldo_credor_anterior)}</td><td className="num"><b>{brl(a.valor_devido)}</b></td><td className="num">{brl(a.saldo_credor)}</td></tr>))}</tbody>
        </table>
      </Card>
    </>
  );
}
