import { useState } from "react";
import { api, brl, dataBr, mesAtual } from "../api.ts";
import type { PaginaProps } from "../App.tsx";
import { Aviso, Card, useAcao, useDados } from "../ui.tsx";

export default function Folha({ base }: PaginaProps) {
  const [comp, setComp] = useState(mesAtual());
  const func = useDados(() => api<any[]>("GET", `${base}/funcionarios`), [base]);
  const folha = useDados(() => api<any>("GET", `${base}/folha?competencia=${comp}`), [base, comp]);
  const eventos = useDados(() => api<any[]>("GET", `${base}/folha/eventos?competencia=${comp}`), [base, comp]);
  const { msg, executar } = useAcao();
  const [novo, setNovo] = useState({ nome: "", cpf: "", admissao: "", salario: "", cargo: "", vinculo: "empregado", dependentes_irrf: "0" });
  const [ev, setEv] = useState({ funcionario_id: "", descricao: "", tipo: "provento", valor: "", incide_encargos: true });
  const num = (s: string) => Number(String(s).replace(/\./g, "").replace(",", ".")) || 0;
  const t = folha.dados?.totais;
  return (
    <>
      <h1>Folha de pagamento</h1>
      <Card titulo="Competência">
        <div className="linha">
          <input type="month" value={comp} onChange={(e) => setComp(e.target.value)} />
          <button className="primario" onClick={() => executar(async () => { const r = await api("POST", `${base}/folha/calcular`, { competencia: comp }); folha.recarregar(); return r; },
            (r) => r.funcionarios ? `Folha calculada: ${r.funcionarios} pessoas, líquido R$ ${brl(r.liquido)}. Lançamento e guias de INSS, FGTS e IRRF gerados.` : r.observacao)}>Calcular folha</button>
          <span className="sub">Tabelas 2026: INSS progressivo até R$ 8.475,55; IRRF com isenção até R$ 5.000 (Lei 15.270/2025).</span>
        </div>
        <Aviso {...msg} />
        {t && (
          <div className="indicadores pequenos">
            <div><span>Salários</span><b>{brl(t.salarios)}</b></div><div><span>Pró-labore</span><b>{brl(t.prolabore)}</b></div>
            <div><span>INSS segurados</span><b>{brl(t.inss_segurados)}</b></div><div><span>INSS patronal</span><b>{brl(t.inss_patronal)}</b></div>
            <div><span>IRRF</span><b>{brl(t.irrf)}</b></div><div><span>FGTS</span><b>{brl(t.fgts)}</b></div><div><span>Líquido</span><b>{brl(t.liquido)}</b></div>
          </div>)}
        {folha.dados?.itens && (
          <table>
            <thead><tr><th>Nome</th><th>Vínculo</th><th>Dias</th><th className="num">Salário</th><th className="num">Proventos</th><th className="num">INSS</th><th className="num">IRRF</th><th className="num">FGTS</th><th className="num">Líquido</th></tr></thead>
            <tbody>{folha.dados.itens.map((i: any) => (
              <tr key={i.id} title={`Base IRRF ${brl(i.memoria.irrf.base)} (${i.memoria.irrf.metodo}); redução Lei 15.270: ${brl(i.memoria.irrf.reducao_lei_15270)}`}>
                <td>{i.nome}</td><td>{i.vinculo}</td><td>{i.dias_trabalhados}</td><td className="num">{brl(i.salario_base)}</td><td className="num">{brl(i.proventos)}</td>
                <td className="num">{brl(i.inss)}</td><td className="num">{brl(i.irrf)}</td><td className="num">{brl(i.fgts)}</td><td className="num"><b>{brl(i.liquido)}</b></td></tr>))}</tbody>
          </table>)}
      </Card>
      <div className="grade2">
        <Card titulo="Eventos do mês">
          <div className="linha">
            <select value={ev.funcionario_id} onChange={(e) => setEv({ ...ev, funcionario_id: e.target.value })}>
              <option value="">Funcionário…</option>{(func.dados ?? []).filter((f) => f.ativo).map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}</select>
            <input placeholder="Descrição (ex.: Horas extras)" value={ev.descricao} onChange={(e) => setEv({ ...ev, descricao: e.target.value })} />
          </div>
          <div className="linha">
            <select value={ev.tipo} onChange={(e) => setEv({ ...ev, tipo: e.target.value })}><option value="provento">Provento</option><option value="desconto">Desconto</option></select>
            <input className="valor" placeholder="Valor" value={ev.valor} onChange={(e) => setEv({ ...ev, valor: e.target.value })} />
            <label><input type="checkbox" checked={ev.incide_encargos} onChange={(e) => setEv({ ...ev, incide_encargos: e.target.checked })} /> incide INSS/IRRF/FGTS</label>
            <button onClick={() => executar(async () => { await api("POST", `${base}/folha/eventos`, { ...ev, funcionario_id: Number(ev.funcionario_id), valor: num(ev.valor), competencia: comp }); eventos.recarregar(); }, "Evento lançado. Recalcule a folha.")}>Lançar</button>
          </div>
          <table><tbody>{(eventos.dados ?? []).map((e) => (
            <tr key={e.id}><td>{e.nome}</td><td>{e.descricao}</td><td>{e.tipo}</td><td className="num">{brl(e.valor)}</td>
              <td><button className="link" onClick={() => executar(() => api("DELETE", `${base}/folha/eventos/${e.id}`).then(eventos.recarregar), "Evento removido.")}>Remover</button></td></tr>))}</tbody></table>
        </Card>
        <Card titulo="Admitir funcionário ou sócio">
          <div className="linha">
            <input className="cresce" placeholder="Nome" value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} />
            <input placeholder="CPF" value={novo.cpf} onChange={(e) => setNovo({ ...novo, cpf: e.target.value })} />
          </div>
          <div className="linha">
            <select value={novo.vinculo} onChange={(e) => setNovo({ ...novo, vinculo: e.target.value })}><option value="empregado">Empregado (CLT)</option><option value="socio">Sócio (pró-labore)</option></select>
            <input placeholder="Cargo" value={novo.cargo} onChange={(e) => setNovo({ ...novo, cargo: e.target.value })} />
            <input type="date" title="Admissão" value={novo.admissao} onChange={(e) => setNovo({ ...novo, admissao: e.target.value })} />
            <input className="valor" placeholder="Salário" value={novo.salario} onChange={(e) => setNovo({ ...novo, salario: e.target.value })} />
            <input className="valor" placeholder="Dependentes" value={novo.dependentes_irrf} onChange={(e) => setNovo({ ...novo, dependentes_irrf: e.target.value })} />
            <button onClick={() => executar(async () => { await api("POST", `${base}/funcionarios`, { ...novo, salario: num(novo.salario), dependentes_irrf: Number(novo.dependentes_irrf) }); func.recarregar(); }, "Cadastro salvo.")}>Salvar</button>
          </div>
        </Card>
      </div>
      <Card titulo="Funcionários e sócios">
        <table><thead><tr><th>Nome</th><th>CPF</th><th>Vínculo</th><th>Cargo</th><th>Admissão</th><th className="num">Salário</th><th>Dep.</th><th></th></tr></thead>
          <tbody>{(func.dados ?? []).map((f) => (
            <tr key={f.id} className={f.ativo ? "" : "inativa"}><td>{f.nome}</td><td>{f.cpf}</td><td>{f.vinculo}</td><td>{f.cargo}</td><td>{dataBr(f.admissao)}</td>
              <td className="num">{brl(f.salario)}</td><td>{f.dependentes_irrf}</td>
              <td>{f.ativo && <button className="link" onClick={() => { const d = prompt("Data de demissão (AAAA-MM-DD)"); if (d) executar(() => api("PATCH", `${base}/funcionarios/${f.id}`, { demissao: d, ativo: false }).then(func.recarregar), "Desligamento registrado."); }}>Desligar</button>}</td></tr>))}</tbody></table>
      </Card>
    </>
  );
}
