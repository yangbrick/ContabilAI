import { useState } from "react";
import { api, brl, dataBr } from "../api.ts";
import type { PaginaProps } from "../App.tsx";
import { CampoConta, recarregarContas } from "../contas.tsx";
import { Aviso, Card, useAcao, useDados } from "../ui.tsx";

export default function Bancos({ base }: PaginaProps) {
  const bancos = useDados(() => api<any[]>("GET", `${base}/bancos`), [base]);
  const [sel, setSel] = useState<number | null>(null);
  const atual = sel ?? bancos.dados?.[0]?.id ?? null;
  const [filtro, setFiltro] = useState("pendente");
  const trans = useDados(() => (atual ? api<any[]>("GET", `${base}/bancos/${atual}/transacoes?situacao=${filtro}`) : Promise.resolve([])), [base, atual, filtro]);
  const regras = useDados(() => api<any[]>("GET", `${base}/regras-extrato`), [base]);
  const { msg, executar } = useAcao();
  const [novoBanco, setNovoBanco] = useState({ banco: "", agencia: "", conta: "", descricao: "" });
  const [regra, setRegra] = useState({ padrao: "", sentido: "", conta_contrapartida: "", historico: "" });
  const [classif, setClassif] = useState<Record<number, string>>({});
  const tudo = () => { bancos.recarregar(); trans.recarregar(); regras.recarregar(); };

  return (
    <>
      <h1>Bancos e conciliação</h1>
      <div className="abas">
        {(bancos.dados ?? []).map((b) => (
          <button key={b.id} className={atual === b.id ? "ativo" : ""} onClick={() => setSel(b.id)}>
            {b.descricao} · {brl(b.saldo_contabil)}{b.pendentes ? ` · ${b.pendentes} pendentes` : ""}</button>))}
      </div>
      <Aviso {...msg} />
      <div className="grade2">
        <Card titulo="Importar extrato e conciliar">
          {atual ? (<>
            <p className="sub">Importe o OFX do banco. A conciliação casa cada transação com parcelas e guias em aberto (mesmo valor, data próxima) e aplica as regras abaixo; o que sobrar fica pendente para você ou para o assistente.</p>
            <div className="linha">
              <input type="file" accept=".ofx,.OFX" onChange={async (e) => {
                const f = e.target.files?.[0]; if (!f) return;
                await executar(async () => { const r = await api("POST", `${base}/bancos/${atual}/ofx`, await f.arrayBuffer()); tudo(); return r; },
                  (r) => `${r.novas} transações novas (${r.repetidas} já importadas).`);
                e.target.value = "";
              }} />
              <button className="primario" onClick={() => executar(async () => { const r = await api("POST", `${base}/bancos/${atual}/conciliar`, {}); tudo(); return r; },
                (r) => `Conciliadas: ${r.parcelas} parcelas, ${r.guias} guias, ${r.regras} por regra. Pendentes: ${r.pendentes}.`)}>Conciliar automaticamente</button>
            </div></>) : <p className="sub">Cadastre uma conta bancária.</p>}
        </Card>
        <Card titulo="Nova conta bancária">
          <div className="linha">
            <input placeholder="Banco (ex.: 077)" value={novoBanco.banco} onChange={(e) => setNovoBanco({ ...novoBanco, banco: e.target.value })} />
            <input placeholder="Agência" value={novoBanco.agencia} onChange={(e) => setNovoBanco({ ...novoBanco, agencia: e.target.value })} />
            <input placeholder="Conta" value={novoBanco.conta} onChange={(e) => setNovoBanco({ ...novoBanco, conta: e.target.value })} />
          </div>
          <div className="linha">
            <input className="cresce" placeholder="Descrição (ex.: Banco Inter)" value={novoBanco.descricao} onChange={(e) => setNovoBanco({ ...novoBanco, descricao: e.target.value })} />
            <button onClick={() => executar(async () => { const r = await api("POST", `${base}/bancos`, novoBanco); recarregarContas(base); tudo(); setSel(r.id); return r; }, "Conta criada com conta contábil própria em 1.1.01.")}>Criar</button>
          </div>
        </Card>
      </div>
      <Card titulo="Transações do extrato" acoes={
        <select value={filtro} onChange={(e) => setFiltro(e.target.value)}><option value="pendente">Pendentes</option><option value="conciliada">Conciliadas</option><option value="">Todas</option></select>}>
        <table>
          <thead><tr><th>Data</th><th>Descrição</th><th className="num">Valor</th><th>Situação</th><th>Contrapartida</th></tr></thead>
          <tbody>{(trans.dados ?? []).map((t) => (
            <tr key={t.id}>
              <td>{dataBr(t.data)}</td><td>{t.descricao}</td><td className={`num ${t.valor < 0 ? "neg" : ""}`}>{brl(t.valor)}</td>
              <td>{t.situacao}{t.conciliado_por ? ` (${t.conciliado_por})` : ""}</td>
              <td>{t.situacao === "pendente" ? (
                <div className="linha">
                  <CampoConta base={base} valor={classif[t.id] ?? ""} mudar={(v) => setClassif({ ...classif, [t.id]: v })} placeholder="Contrapartida" />
                  <button onClick={() => executar(() => api("POST", `${base}/transacoes/${t.id}/classificar`, { conta_contrapartida: classif[t.id] }).then(tudo), "Transação contabilizada.")}>OK</button>
                  <button className="link" onClick={() => executar(() => api("POST", `${base}/transacoes/${t.id}/ignorar`, {}).then(tudo), "Transação ignorada.")}>Ignorar</button>
                </div>) : <span className="pequeno">{t.contrapartida} {t.lancamento_numero ? `· lanç. ${t.lancamento_numero}` : ""}</span>}</td>
            </tr>))}</tbody>
        </table>
      </Card>
      <Card titulo="Regras de contabilização do extrato">
        <div className="linha">
          <input placeholder="Texto na descrição (ex.: TARIFA)" value={regra.padrao} onChange={(e) => setRegra({ ...regra, padrao: e.target.value })} />
          <select value={regra.sentido} onChange={(e) => setRegra({ ...regra, sentido: e.target.value })}><option value="">Entradas e saídas</option><option value="saida">Só saídas</option><option value="entrada">Só entradas</option></select>
          <CampoConta base={base} valor={regra.conta_contrapartida} mudar={(v) => setRegra({ ...regra, conta_contrapartida: v })} placeholder="Contrapartida" />
          <input placeholder="Histórico (opcional)" value={regra.historico} onChange={(e) => setRegra({ ...regra, historico: e.target.value })} />
          <button onClick={() => executar(async () => { await api("POST", `${base}/regras-extrato`, { ...regra, sentido: regra.sentido || null, historico: regra.historico || null }); setRegra({ padrao: "", sentido: "", conta_contrapartida: "", historico: "" }); regras.recarregar(); }, "Regra criada.")}>Adicionar regra</button>
        </div>
        <table><tbody>{(regras.dados ?? []).map((r) => (
          <tr key={r.id}><td>contém “{r.padrao}”</td><td>{r.sentido ?? "ambos"}</td><td>{r.contrapartida}</td><td>{r.historico}</td>
            <td><button className="link" onClick={() => executar(() => api("DELETE", `${base}/regras-extrato/${r.id}`).then(regras.recarregar), "Regra removida.")}>Remover</button></td></tr>))}</tbody></table>
      </Card>
    </>
  );
}
