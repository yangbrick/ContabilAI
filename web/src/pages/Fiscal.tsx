import { useState } from "react";
import { api, brl, dataBr } from "../api.ts";
import type { PaginaProps } from "../App.tsx";
import { CampoConta } from "../contas.tsx";
import { Aviso, Card, useAcao, useDados } from "../ui.tsx";

export default function Fiscal({ base }: PaginaProps) {
  const [tipo, setTipo] = useState("");
  const { dados, recarregar } = useDados(() => api("GET", `${base}/notas?tipo=${tipo}`), [base, tipo]);
  const { msg, executar } = useAcao();
  const [detalhe, setDetalhe] = useState<any>(null);
  const [manual, setManual] = useState({ tipo: "entrada", modelo: "SE", numero: "", data_emissao: "", doc: "", nome: "", valor_total: "", valor_iss: "", conta_contrapartida: "" });

  const importar = async (arquivos: FileList | null) => {
    if (!arquivos?.length) return;
    const xmls = await Promise.all([...arquivos].map((f) => f.text()));
    executar(async () => { const r = await api<any[]>("POST", `${base}/notas/importar-xml`, { xmls }); recarregar(); return r; }, (r: any[]) => {
      const ok = r.filter((x) => !x.erro && !x.duplicada).length, dup = r.filter((x) => x.duplicada).length, err = r.filter((x) => x.erro);
      return `${ok} nota(s) importada(s) e contabilizada(s)${dup ? `, ${dup} já existiam` : ""}${err.length ? `. Erros: ${err.map((e) => e.erro).join("; ")}` : ""}.`;
    });
  };
  const num = (s: string) => Number(String(s).replace(/\./g, "").replace(",", ".")) || 0;

  return (
    <>
      <h1>Escrita fiscal</h1>
      <div className="grade2">
        <Card titulo="Importar XML de NF-e / NFC-e">
          <p className="sub">Selecione um ou vários XMLs. O sistema identifica entrada ou saída pelo CNPJ da empresa, cadastra o participante, gera as parcelas pelas duplicatas e contabiliza.</p>
          <input type="file" accept=".xml" multiple onChange={(e) => importar(e.target.files)} />
          <Aviso {...msg} />
        </Card>
        <Card titulo="Lançar nota manualmente (NFS-e, serviço tomado...)">
          <div className="linha">
            <select value={manual.tipo} onChange={(e) => setManual({ ...manual, tipo: e.target.value })}><option value="entrada">Entrada</option><option value="saida">Saída</option></select>
            <select value={manual.modelo} onChange={(e) => setManual({ ...manual, modelo: e.target.value })}><option value="SE">NFS-e</option><option value="55">NF-e</option></select>
            <input placeholder="Número" value={manual.numero} onChange={(e) => setManual({ ...manual, numero: e.target.value })} />
            <input type="date" value={manual.data_emissao} onChange={(e) => setManual({ ...manual, data_emissao: e.target.value })} />
          </div>
          <div className="linha">
            <input placeholder="CPF/CNPJ" value={manual.doc} onChange={(e) => setManual({ ...manual, doc: e.target.value })} />
            <input className="cresce" placeholder="Nome do participante" value={manual.nome} onChange={(e) => setManual({ ...manual, nome: e.target.value })} />
          </div>
          <div className="linha">
            <input className="valor" placeholder="Valor total" value={manual.valor_total} onChange={(e) => setManual({ ...manual, valor_total: e.target.value })} />
            <input className="valor" placeholder="ISS" value={manual.valor_iss} onChange={(e) => setManual({ ...manual, valor_iss: e.target.value })} />
            <CampoConta base={base} valor={manual.conta_contrapartida} mudar={(v) => setManual({ ...manual, conta_contrapartida: v })} placeholder="Conta (opcional)" />
            <button className="primario" onClick={() => executar(async () => {
              const total = num(manual.valor_total);
              const r = await api("POST", `${base}/notas`, { tipo: manual.tipo, modelo: manual.modelo, numero: Number(manual.numero), data_emissao: manual.data_emissao,
                participante: { cpf_cnpj: manual.doc, nome: manual.nome }, valor_total: total, valor_servicos: manual.modelo === "SE" ? total : 0,
                valor_produtos: manual.modelo === "SE" ? 0 : total, valor_iss: num(manual.valor_iss), conta_contrapartida: manual.conta_contrapartida || null });
              recarregar(); return r;
            }, "Nota lançada e contabilizada.")}>Lançar</button>
          </div>
        </Card>
      </div>
      <Card titulo="Notas fiscais" acoes={
        <select value={tipo} onChange={(e) => setTipo(e.target.value)}><option value="">Entradas e saídas</option><option value="entrada">Entradas</option><option value="saida">Saídas</option></select>}>
        <table>
          <thead><tr><th>Tipo</th><th>Mod.</th><th>Número</th><th>Emissão</th><th>Participante</th><th>CFOP</th><th className="num">ICMS</th><th className="num">Total</th><th>Contab.</th></tr></thead>
          <tbody>{(dados ?? []).map((n: any) => (
            <tr key={n.id} className="clicavel" onClick={() => api("GET", `${base}/notas/${n.id}`).then(setDetalhe)}>
              <td><span className={`tag ${n.tipo}`}>{n.tipo}</span></td><td>{n.modelo}</td><td>{n.numero}</td><td>{dataBr(n.data_emissao)}</td>
              <td>{n.participante}</td><td>{n.cfop}</td><td className="num">{brl(n.valor_icms)}</td><td className="num">{brl(n.valor_total)}</td>
              <td>{n.lancamento_id ? "✓" : <button className="link" onClick={(e) => { e.stopPropagation(); executar(() => api("POST", `${base}/notas/${n.id}/contabilizar`, {}).then(recarregar), "Nota contabilizada."); }}>Contabilizar</button>}</td>
            </tr>))}</tbody>
        </table>
      </Card>
      {detalhe && (
        <Card titulo={`NF ${detalhe.numero} · ${detalhe.participante ?? ""}`} acoes={<button onClick={() => setDetalhe(null)}>Fechar</button>}>
          {detalhe.chave && <p className="sub">Chave {detalhe.chave}</p>}
          <table><thead><tr><th>#</th><th>Produto</th><th>NCM</th><th>CFOP</th><th>CST</th><th className="num">Qtd</th><th className="num">Total</th><th className="num">ICMS</th></tr></thead>
            <tbody>{detalhe.itens.map((i: any) => (
              <tr key={i.id}><td>{i.item}</td><td>{i.descricao}</td><td>{i.ncm}</td><td>{i.cfop}</td><td>{i.cst_icms}</td><td className="num">{i.quantidade}</td><td className="num">{brl(i.valor_total)}</td><td className="num">{brl(i.valor_icms)}</td></tr>))}</tbody></table>
          <h3>Parcelas</h3>
          <table><tbody>{detalhe.parcelas.map((p: any) => (
            <tr key={p.id}><td>{p.numero}</td><td>{dataBr(p.vencimento)}</td><td className="num">{brl(p.valor)}</td><td>{p.situacao}</td></tr>))}</tbody></table>
        </Card>)}
    </>
  );
}
