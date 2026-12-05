import { useState } from "react";
import { api, brl, dataBr, hoje } from "../api.ts";
import type { PaginaProps } from "../App.tsx";
import { CampoConta } from "../contas.tsx";
import { Aviso, Card, useAcao, useDados } from "../ui.tsx";

export default function Financeiro({ base }: PaginaProps) {
  const [tipo, setTipo] = useState<"pagar" | "receber">("pagar");
  const [situacao, setSituacao] = useState("aberta,parcial");
  const { dados, recarregar } = useDados(() => api("GET", `${base}/parcelas?tipo=${tipo}&situacao=${situacao}`), [base, tipo, situacao]);
  const { msg, executar } = useAcao();
  const [baixa, setBaixa] = useState<any>(null);
  const num = (s: string) => (s ? Number(String(s).replace(/\./g, "").replace(",", ".")) : 0);
  return (
    <>
      <h1>Contas a pagar e a receber</h1>
      <div className="abas">
        <button className={tipo === "pagar" ? "ativo" : ""} onClick={() => setTipo("pagar")}>A pagar (fornecedores)</button>
        <button className={tipo === "receber" ? "ativo" : ""} onClick={() => setTipo("receber")}>A receber (clientes)</button>
        <select value={situacao} onChange={(e) => setSituacao(e.target.value)}><option value="aberta,parcial">Em aberto</option><option value="paga">Baixadas</option><option value="">Todas</option></select>
      </div>
      <Aviso {...msg} />
      {baixa && (
        <Card titulo={`Baixar parcela ${baixa.numero} · ${baixa.participante ?? baixa.descricao} · saldo ${brl(baixa.saldo)}`} acoes={<button onClick={() => setBaixa(null)}>Cancelar</button>}>
          <div className="linha">
            <input type="date" value={baixa.data} onChange={(e) => setBaixa({ ...baixa, data: e.target.value })} />
            <CampoConta base={base} valor={baixa.conta} mudar={(v) => setBaixa({ ...baixa, conta: v })} placeholder="Banco/caixa" />
            <input className="valor" placeholder="Juros" value={baixa.juros} onChange={(e) => setBaixa({ ...baixa, juros: e.target.value })} />
            <input className="valor" placeholder="Multa" value={baixa.multa} onChange={(e) => setBaixa({ ...baixa, multa: e.target.value })} />
            <input className="valor" placeholder="Desconto" value={baixa.desconto} onChange={(e) => setBaixa({ ...baixa, desconto: e.target.value })} />
            <input className="valor" placeholder="Valor pago (opcional)" value={baixa.valor_pago} onChange={(e) => setBaixa({ ...baixa, valor_pago: e.target.value })} />
            <button className="primario" onClick={() => executar(async () => {
              await api("POST", `${base}/parcelas/${baixa.id}/baixar`, { data: baixa.data, conta_financeira: baixa.conta, juros: num(baixa.juros), multa: num(baixa.multa),
                desconto: num(baixa.desconto), valor_pago: baixa.valor_pago ? num(baixa.valor_pago) : null });
              setBaixa(null); recarregar();
            }, "Baixa registrada e contabilizada.")}>Confirmar baixa</button>
          </div>
        </Card>)}
      <Card titulo={`${(dados ?? []).length} parcelas · total ${brl((dados ?? []).reduce((s: number, p: any) => s + p.saldo, 0))}`}>
        <table>
          <thead><tr><th>Vencimento</th><th>Participante</th><th>Documento</th><th>Parc.</th><th className="num">Valor</th><th className="num">Saldo</th><th>Situação</th><th></th></tr></thead>
          <tbody>{(dados ?? []).map((p: any) => (
            <tr key={p.id} className={p.situacao !== "paga" && p.vencimento < hoje() ? "vencida" : ""}>
              <td>{dataBr(p.vencimento)}</td><td>{p.participante}</td><td>{p.descricao}</td><td>{p.numero}</td>
              <td className="num">{brl(p.valor)}</td><td className="num">{brl(p.saldo)}</td><td>{p.situacao}</td>
              <td>{p.situacao !== "paga" && <button className="link" onClick={() => setBaixa({ ...p, data: hoje(), conta: "", juros: "", multa: "", desconto: "", valor_pago: "" })}>Baixar</button>}</td>
            </tr>))}</tbody>
        </table>
      </Card>
    </>
  );
}
