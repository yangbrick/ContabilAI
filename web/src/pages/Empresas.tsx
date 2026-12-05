import { useState } from "react";
import { api } from "../api.ts";
import { Aviso, Card, useAcao, useDados } from "../ui.tsx";

export default function Empresas({ aoMudar, selecionar }: { aoMudar: () => void; selecionar: (id: number) => void }) {
  const { dados, recarregar } = useDados(() => api<any[]>("GET", "/api/empresas"), []);
  const [f, setF] = useState({ razao_social: "", cnpj: "", regime_tributario: "simples", anexo_simples: "I", atividade: "comercio", uf: "", municipio: "", inscricao_estadual: "" });
  const { msg, executar } = useAcao();
  return (
    <>
      <h1>Empresas</h1>
      <Card titulo="Nova empresa (já com plano de contas padrão)">
        <div className="linha">
          <input className="cresce" placeholder="Razão social" value={f.razao_social} onChange={(e) => setF({ ...f, razao_social: e.target.value })} />
          <input placeholder="CNPJ" value={f.cnpj} onChange={(e) => setF({ ...f, cnpj: e.target.value })} />
          <input placeholder="Inscrição estadual" value={f.inscricao_estadual} onChange={(e) => setF({ ...f, inscricao_estadual: e.target.value })} />
        </div>
        <div className="linha">
          <select value={f.regime_tributario} onChange={(e) => setF({ ...f, regime_tributario: e.target.value })}>
            <option value="simples">Simples Nacional</option><option value="presumido">Lucro Presumido</option><option value="real">Lucro Real</option><option value="mei">MEI</option></select>
          {f.regime_tributario === "simples" && <select value={f.anexo_simples} onChange={(e) => setF({ ...f, anexo_simples: e.target.value })}>
            {["I", "II", "III", "IV", "V"].map((a) => <option key={a} value={a}>Anexo {a}</option>)}</select>}
          <select value={f.atividade} onChange={(e) => setF({ ...f, atividade: e.target.value })}>
            <option value="comercio">Comércio</option><option value="industria">Indústria</option><option value="servicos">Serviços</option><option value="misto">Misto</option></select>
          <input placeholder="UF" maxLength={2} value={f.uf} onChange={(e) => setF({ ...f, uf: e.target.value.toUpperCase() })} />
          <input placeholder="Município" value={f.municipio} onChange={(e) => setF({ ...f, municipio: e.target.value })} />
          <button className="primario" onClick={() => executar(async () => {
            const r = await api("POST", "/api/empresas", { ...f, anexo_simples: f.regime_tributario === "simples" ? f.anexo_simples : null });
            recarregar(); aoMudar(); selecionar(r.id); return r;
          }, "Empresa criada.")}>Criar</button>
        </div>
        <Aviso {...msg} />
      </Card>
      <Card titulo="Empresas do escritório">
        <table><thead><tr><th>Razão social</th><th>CNPJ</th><th>Regime</th><th>Atividade</th><th>UF</th><th></th></tr></thead>
          <tbody>{(dados ?? []).map((e) => (
            <tr key={e.id}><td>{e.razao_social}</td><td>{e.cnpj}</td><td>{e.regime_tributario}{e.anexo_simples ? ` · ${e.anexo_simples}` : ""}</td><td>{e.atividade}</td><td>{e.uf}</td>
              <td><button className="link" onClick={() => selecionar(e.id)}>Abrir</button></td></tr>))}</tbody></table>
      </Card>
    </>
  );
}
