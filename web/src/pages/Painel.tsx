import { api, brl, dataBr, hoje, inicioAno } from "../api.ts";
import type { PaginaProps } from "../App.tsx";
import { Card, useDados, Valor } from "../ui.tsx";

export default function Painel({ empresa, base, ir }: PaginaProps & { ir: (p: any) => void }) {
  const { dados } = useDados(async () => {
    const [dre, bancos, parcelas, guias, lancs] = await Promise.all([
      api("GET", `${base}/relatorios/dre?inicio=${inicioAno()}&fim=${hoje()}`),
      api("GET", `${base}/bancos`),
      api("GET", `${base}/parcelas?situacao=aberta,parcial`),
      api("GET", `${base}/guias?situacao=aberta`),
      api("GET", `${base}/lancamentos?limite=8`),
    ]);
    return { dre, bancos, parcelas, guias, lancs };
  }, [base]);
  if (!dados) return <div className="carregando">Carregando…</div>;
  const v = (o: number) => dados.dre.find((d: any) => d.ordem === o)?.valor ?? 0;
  const pagar = dados.parcelas.filter((p: any) => p.tipo === "pagar").reduce((s: number, p: any) => s + p.saldo, 0);
  const receber = dados.parcelas.filter((p: any) => p.tipo === "receber").reduce((s: number, p: any) => s + p.saldo, 0);
  const pendentes = dados.bancos.reduce((s: number, b: any) => s + b.pendentes, 0);
  const vencidas = dados.guias.filter((g: any) => g.vencimento < hoje());
  return (
    <>
      <h1>{empresa.razao_social}</h1>
      <div className="indicadores">
        <div><span>Receita bruta no ano</span><b>{brl(v(10))}</b></div>
        <div><span>Resultado no ano</span><b className={v(99) < 0 ? "neg" : ""}>{brl(v(99))}</b></div>
        <div><span>A receber</span><b>{brl(receber)}</b></div>
        <div><span>A pagar</span><b>{brl(pagar)}</b></div>
        <div className={pendentes ? "alerta" : ""} onClick={() => ir("bancos")}><span>Extrato a conciliar</span><b>{pendentes}</b></div>
        <div className={vencidas.length ? "alerta" : ""} onClick={() => ir("impostos")}><span>Guias em aberto</span><b>{dados.guias.length}{vencidas.length ? ` (${vencidas.length} vencidas)` : ""}</b></div>
      </div>
      <div className="grade2">
        <Card titulo="Bancos">
          <table><tbody>{dados.bancos.map((b: any) => (
            <tr key={b.id}><td>{b.descricao}</td><td className="num"><Valor v={b.saldo_contabil} /></td></tr>))}
            {!dados.bancos.length && <tr><td className="vazio">Nenhuma conta bancária cadastrada</td></tr>}</tbody></table>
        </Card>
        <Card titulo="Próximas guias">
          <table><tbody>{dados.guias.slice(0, 8).map((g: any) => (
            <tr key={g.id} className={g.vencimento < hoje() ? "vencida" : ""}><td>{g.tributo}</td><td>{dataBr(g.vencimento)}</td><td className="num">{brl(g.valor)}</td></tr>))}
            {!dados.guias.length && <tr><td className="vazio">Nenhuma guia em aberto</td></tr>}</tbody></table>
        </Card>
      </div>
      <Card titulo="Últimos lançamentos">
        <table><thead><tr><th>Nº</th><th>Data</th><th>Histórico</th><th>Origem</th><th className="num">Valor</th></tr></thead>
          <tbody>{dados.lancs.map((l: any) => (
            <tr key={l.id}><td>{l.numero}</td><td>{dataBr(l.data)}</td><td>{l.historico}</td><td><span className={`tag ${l.origem}`}>{l.origem}</span></td><td className="num">{brl(l.valor)}</td></tr>))}</tbody></table>
      </Card>
    </>
  );
}
