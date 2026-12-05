import { useState } from "react";
import { api, brl, dataBr, dc, hoje, inicioAno } from "../api.ts";
import type { PaginaProps } from "../App.tsx";
import { CampoConta } from "../contas.tsx";
import { Card, useDados } from "../ui.tsx";

type Tipo = "balancete" | "dre" | "balanco" | "razao";

export default function Relatorios({ empresa, base }: PaginaProps) {
  const [tipo, setTipo] = useState<Tipo>("balancete");
  const [p, setP] = useState({ inicio: inicioAno(), fim: hoje(), conta: "" });
  const url = tipo === "balanco" ? `${base}/relatorios/balanco?data=${p.fim}` : `${base}/relatorios/${tipo}?inicio=${p.inicio}&fim=${p.fim}&conta=${p.conta}`;
  const { dados, erro } = useDados(() => (tipo === "razao" && !p.conta ? Promise.resolve([]) : api<any[]>("GET", url)), [url, tipo]);
  const rows = dados ?? [];
  const sufixo = (v: number) => `${brl(Math.abs(v))} ${dc(v)}`;
  return (
    <>
      <h1>Relatórios contábeis</h1>
      <div className="abas">
        {(["balancete", "dre", "balanco", "razao"] as Tipo[]).map((t) => (
          <button key={t} className={tipo === t ? "ativo" : ""} onClick={() => setTipo(t)}>{{ balancete: "Balancete", dre: "DRE", balanco: "Balanço patrimonial", razao: "Razão" }[t]}</button>))}
        <button onClick={() => window.print()}>Imprimir</button>
      </div>
      <Card titulo={`${empresa.razao_social} · ${tipo === "balanco" ? `em ${dataBr(p.fim)}` : `${dataBr(p.inicio)} a ${dataBr(p.fim)}`}`} acoes={
        <div className="linha">
          {tipo !== "balanco" && <input type="date" value={p.inicio} onChange={(e) => setP({ ...p, inicio: e.target.value })} />}
          <input type="date" value={p.fim} onChange={(e) => setP({ ...p, fim: e.target.value })} />
          {tipo === "razao" && <CampoConta base={base} valor={p.conta} mudar={(v) => setP({ ...p, conta: v })} />}
        </div>}>
        {erro && <div className="aviso erro">{erro}</div>}
        {tipo === "balancete" && (
          <table className="relatorio"><thead><tr><th>Classificação</th><th>Conta</th><th className="num">Saldo anterior</th><th className="num">Débitos</th><th className="num">Créditos</th><th className="num">Saldo atual</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.conta_id} className={r.tipo === "S" ? `sintetica n${r.nivel}` : ""}><td>{r.classificacao}</td><td style={{ paddingLeft: r.nivel * 10 }}>{r.descricao}</td>
                <td className="num">{sufixo(r.saldo_anterior)}</td><td className="num">{brl(r.debitos)}</td><td className="num">{brl(r.creditos)}</td><td className="num">{sufixo(r.saldo_atual)}</td></tr>))}</tbody></table>)}
        {tipo === "dre" && (
          <table className="relatorio"><tbody>{rows.map((r) => (
            <tr key={r.ordem} className={r.destaque ? "sintetica" : ""}><td>{r.descricao}</td><td className={`num ${r.valor < 0 ? "neg" : ""}`}>{brl(r.valor)}</td></tr>))}</tbody></table>)}
        {tipo === "balanco" && (
          <div className="grade2">
            {(["1", "2"] as const).map((g) => (
              <table key={g} className="relatorio"><tbody>{rows.filter((r) => r.classificacao.startsWith(g)).map((r) => (
                <tr key={r.classificacao} className={r.nivel <= 2 ? "sintetica" : ""}><td style={{ paddingLeft: r.nivel * 10 }}>{r.descricao}</td><td className="num">{brl(r.valor)}</td></tr>))}</tbody></table>))}
          </div>)}
        {tipo === "razao" && (
          <table className="relatorio"><thead><tr><th>Data</th><th>Nº</th><th>Histórico</th><th>Contrapartida</th><th className="num">Débito</th><th className="num">Crédito</th><th className="num">Saldo</th></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i}><td>{r.numero ? dataBr(r.data) : ""}</td><td>{r.numero}</td><td>{r.historico}</td><td className="pequeno">{r.contrapartida}</td>
                <td className="num">{r.debito ? brl(r.debito) : ""}</td><td className="num">{r.credito ? brl(r.credito) : ""}</td><td className="num">{sufixo(r.saldo)}</td></tr>))}</tbody></table>)}
      </Card>
    </>
  );
}
