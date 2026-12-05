import { useEffect, useState } from "react";
import { api, sessao } from "./api.ts";
import { Aviso } from "./ui.tsx";
import Painel from "./pages/Painel.tsx";
import Lancamentos from "./pages/Lancamentos.tsx";
import PlanoContas from "./pages/PlanoContas.tsx";
import Relatorios from "./pages/Relatorios.tsx";
import Fiscal from "./pages/Fiscal.tsx";
import Financeiro from "./pages/Financeiro.tsx";
import Impostos from "./pages/Impostos.tsx";
import Bancos from "./pages/Bancos.tsx";
import Folha from "./pages/Folha.tsx";
import Obrigacoes from "./pages/Obrigacoes.tsx";
import Empresas from "./pages/Empresas.tsx";
import Assistente from "./pages/Assistente.tsx";

export interface Empresa { id: number; razao_social: string; cnpj: string; regime_tributario: string; anexo_simples?: string; atividade: string }
export interface PaginaProps { empresa: Empresa; base: string }

const MENU = [
  ["painel", "Painel"], ["lancamentos", "Lançamentos"], ["plano", "Plano de contas"], ["relatorios", "Relatórios"],
  ["fiscal", "Escrita fiscal"], ["financeiro", "Contas a pagar/receber"], ["impostos", "Impostos e guias"],
  ["bancos", "Bancos e conciliação"], ["folha", "Folha de pagamento"], ["obrigacoes", "Obrigações e SPED"], ["empresas", "Empresas"],
] as const;
type Pagina = (typeof MENU)[number][0];

function Login({ entrou }: { entrou: () => void }) {
  const [primeiro, setPrimeiro] = useState(false);
  const [f, setF] = useState({ nome: "", email: "", senha: "" });
  const [erro, setErro] = useState("");
  useEffect(() => { api("GET", "/api/auth/estado").then((r) => setPrimeiro(!r.possui_usuarios)).catch(() => {}); }, []);
  const enviar = async (e: React.FormEvent) => {
    e.preventDefault(); setErro("");
    try {
      const r = await api("POST", primeiro ? "/api/auth/registrar" : "/api/auth/login", f);
      sessao.token = r.token; localStorage.setItem("usuario", r.usuario.nome); entrou();
    } catch (x) { setErro((x as Error).message); }
  };
  return (
    <div className="login">
      <form onSubmit={enviar} className="card">
        <h1>Contábil<b>AI</b></h1>
        <p className="sub">{primeiro ? "Crie o usuário administrador do escritório" : "Entre na sua conta"}</p>
        {primeiro && <input placeholder="Nome" value={f.nome} onChange={(e) => setF({ ...f, nome: e.target.value })} />}
        <input placeholder="E-mail" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <input placeholder="Senha" type="password" value={f.senha} onChange={(e) => setF({ ...f, senha: e.target.value })} />
        <Aviso erro={erro} />
        <button className="primario">{primeiro ? "Criar e entrar" : "Entrar"}</button>
      </form>
    </div>
  );
}

export default function App() {
  const [logado, setLogado] = useState(!!sessao.token);
  const [empresas, setEmpresas] = useState<Empresa[]>([]);
  const [empresaId, setEmpresaId] = useState<number>(Number(localStorage.getItem("empresa") ?? 0));
  const [pagina, setPagina] = useState<Pagina>("painel");
  const [chat, setChat] = useState(false);

  const carregar = async () => {
    const lista = await api<Empresa[]>("GET", "/api/empresas");
    setEmpresas(lista);
    if (!lista.some((e) => e.id === empresaId)) setEmpresaId(lista[0]?.id ?? 0);
  };
  useEffect(() => { if (logado) carregar().catch(() => {}); }, [logado]);
  useEffect(() => { if (empresaId) localStorage.setItem("empresa", String(empresaId)); }, [empresaId]);

  if (!logado) return <Login entrou={() => setLogado(true)} />;
  const empresa = empresas.find((e) => e.id === empresaId);
  const base = `/api/empresas/${empresaId}`;
  const props = empresa ? { empresa, base } : null;
  const ativa: Pagina = !empresa ? "empresas" : pagina;

  return (
    <div className={`layout ${chat ? "com-chat" : ""}`}>
      <aside className="menu">
        <div className="marca">Contábil<b>AI</b></div>
        <select value={empresaId} onChange={(e) => setEmpresaId(Number(e.target.value))}>
          {empresas.map((e) => <option key={e.id} value={e.id}>{e.razao_social}</option>)}
          {!empresas.length && <option value={0}>Cadastre uma empresa</option>}
        </select>
        {empresa && <div className="regime">{empresa.regime_tributario}{empresa.anexo_simples ? ` · Anexo ${empresa.anexo_simples}` : ""} · {empresa.cnpj}</div>}
        <nav>
          {MENU.map(([id, nome]) => (
            <button key={id} className={ativa === id ? "ativo" : ""} onClick={() => setPagina(id)} disabled={!empresa && id !== "empresas"}>{nome}</button>
          ))}
        </nav>
        <div className="rodape">
          <span>{localStorage.getItem("usuario")}</span>
          <button className="link" onClick={() => { sessao.token = ""; setLogado(false); }}>Sair</button>
        </div>
      </aside>
      <main>
        {ativa === "empresas" && <Empresas aoMudar={carregar} selecionar={(id) => { setEmpresaId(id); setPagina("painel"); }} />}
        {props && ativa === "painel" && <Painel {...props} ir={setPagina} />}
        {props && ativa === "lancamentos" && <Lancamentos {...props} />}
        {props && ativa === "plano" && <PlanoContas {...props} />}
        {props && ativa === "relatorios" && <Relatorios {...props} />}
        {props && ativa === "fiscal" && <Fiscal {...props} />}
        {props && ativa === "financeiro" && <Financeiro {...props} />}
        {props && ativa === "impostos" && <Impostos {...props} />}
        {props && ativa === "bancos" && <Bancos {...props} />}
        {props && ativa === "folha" && <Folha {...props} />}
        {props && ativa === "obrigacoes" && <Obrigacoes {...props} />}
      </main>
      {props && (
        <>
          <button className="botao-ia" onClick={() => setChat(!chat)}>{chat ? "Fechar assistente" : "✦ Assistente IA"}</button>
          {chat && <Assistente {...props} />}
        </>
      )}
    </div>
  );
}
