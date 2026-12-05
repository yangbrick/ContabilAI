import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import type { PaginaProps } from "../App.tsx";

interface Item { papel: string; texto: string; ferramentas?: string[]; acoes?: { ferramenta: string; ok: boolean; erro?: string }[] }

const SUGESTOES = [
  "Concilie o extrato pendente do banco e me diga o que não conseguiu classificar",
  "Dê baixa nos impostos em aberto que aparecem pagos no extrato",
  "Qual o resultado do mês passado e o que mais pesou nas despesas?",
  "Confira se o balancete fecha e se há saldos invertidos",
];

/** Painel lateral do assistente: conversa com o Claude, que lê e grava direto no banco. */
export default function Assistente({ empresa, base }: PaginaProps) {
  const [conversa, setConversa] = useState<number | null>(null);
  const [itens, setItens] = useState<Item[]>([]);
  const [texto, setTexto] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [historico, setHistorico] = useState<any[]>([]);
  const fim = useRef<HTMLDivElement>(null);

  useEffect(() => { setConversa(null); setItens([]); api("GET", `${base}/ia/conversas`).then(setHistorico).catch(() => {}); }, [base]);
  useEffect(() => { fim.current?.scrollIntoView({ behavior: "smooth" }); }, [itens]);

  const abrir = async (id: number) => {
    const c = await api("GET", `${base}/ia/conversas/${id}`);
    setConversa(id); setItens(c.itens);
  };
  const enviar = async (msg = texto) => {
    if (!msg.trim() || ocupado) return;
    setTexto(""); setOcupado(true);
    setItens((i) => [...i, { papel: "user", texto: msg }]);
    try {
      const r = await api("POST", `${base}/ia/chat`, { conversa_id: conversa, mensagem: msg });
      setConversa(r.conversa_id);
      setItens((i) => [...i, { papel: "assistant", texto: r.resposta, acoes: r.acoes }]);
    } catch (e) {
      setItens((i) => [...i, { papel: "erro", texto: (e as Error).message }]);
    } finally { setOcupado(false); }
  };

  return (
    <aside className="chat">
      <header>
        <b>Assistente · {empresa.razao_social}</b>
        <div className="linha">
          <select value={conversa ?? ""} onChange={(e) => (e.target.value ? abrir(Number(e.target.value)) : (setConversa(null), setItens([])))}>
            <option value="">Nova conversa</option>{historico.map((h) => <option key={h.id} value={h.id}>{h.titulo}</option>)}</select>
        </div>
      </header>
      <div className="mensagens">
        {!itens.length && (
          <div className="sugestoes">
            <p>Peça em linguagem natural. O assistente consulta e grava direto no banco, sempre pelas regras contábeis do sistema, e tudo fica registrado e pode ser estornado.</p>
            {SUGESTOES.map((s) => <button key={s} onClick={() => enviar(s)}>{s}</button>)}
          </div>)}
        {itens.map((m, i) => (
          <div key={i} className={`msg ${m.papel}`}>
            <div className="texto">{m.texto}</div>
            {!!m.acoes?.length && (
              <details><summary>{m.acoes.length} ações no banco</summary>
                <ul>{m.acoes.map((a, j) => <li key={j} className={a.ok ? "" : "neg"}>{a.ferramenta}{a.erro ? `: ${a.erro}` : ""}</li>)}</ul></details>)}
            {!!m.ferramentas?.length && !m.acoes && <div className="pequeno">ferramentas: {m.ferramentas.join(", ")}</div>}
          </div>))}
        {ocupado && <div className="msg assistant"><div className="texto pensando">Trabalhando no banco…</div></div>}
        <div ref={fim} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); enviar(); }}>
        <textarea value={texto} placeholder="Ex.: lance a tarifa de R$ 39,90 do dia 10 como despesa bancária"
          onChange={(e) => setTexto(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); enviar(); } }} />
        <button className="primario" disabled={ocupado}>Enviar</button>
      </form>
    </aside>
  );
}
