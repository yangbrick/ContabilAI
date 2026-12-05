/** Leitor de extratos OFX (versões 1.x SGML e 2.x XML), comum nos bancos brasileiros. */
export interface TransacaoOfx {
  fitid: string;
  data: string; // YYYY-MM-DD
  valor: number; // negativo = saída
  tipo: string;
  descricao: string;
  documento?: string;
}
export interface ExtratoOfx {
  banco?: string;
  agencia?: string;
  conta?: string;
  inicio?: string;
  fim?: string;
  saldoFinal?: number;
  transacoes: TransacaoOfx[];
}

/** Decodifica o arquivo respeitando o CHARSET do cabeçalho (muitos bancos usam Windows-1252). */
export function decodificarOfx(buf: Buffer): string {
  const cab = buf.subarray(0, 600).toString("latin1");
  const utf8 = /CHARSET:\s*(UTF-?8|NONE)/i.test(cab) || /encoding="utf-8"/i.test(cab);
  return buf.toString(utf8 ? "utf8" : "latin1");
}

const tag = (bloco: string, nome: string): string | undefined => {
  const m = new RegExp(`<${nome}>([^<\\r\\n]*)`, "i").exec(bloco);
  return m ? m[1].trim() : undefined;
};

const dataOfx = (v?: string) => (v && /^\d{8}/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : undefined);

const numeroOfx = (v?: string) => {
  if (!v) return NaN;
  let s = v.trim();
  // alguns bancos exportam com vírgula decimal
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  return Number(s);
};

export function lerOfx(texto: string): ExtratoOfx {
  const corpo = texto.slice(texto.search(/<OFX>/i) >= 0 ? texto.search(/<OFX>/i) : 0);
  const ext: ExtratoOfx = {
    banco: tag(corpo, "BANKID"),
    agencia: tag(corpo, "BRANCHID"),
    conta: tag(corpo, "ACCTID"),
    inicio: dataOfx(tag(corpo, "DTSTART")),
    fim: dataOfx(tag(corpo, "DTEND")),
    transacoes: [],
  };
  const saldo = /<LEDGERBAL>([\s\S]*?)(<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>)/i.exec(corpo);
  if (saldo) ext.saldoFinal = numeroOfx(tag(saldo[1], "BALAMT"));
  const re = /<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi;
  let m: RegExpExecArray | null;
  const vistos = new Map<string, number>();
  while ((m = re.exec(corpo))) {
    const b = m[1];
    const data = dataOfx(tag(b, "DTPOSTED"));
    const valor = numeroOfx(tag(b, "TRNAMT"));
    if (!data || Number.isNaN(valor)) continue;
    const memo = tag(b, "MEMO") ?? "";
    const nome = tag(b, "NAME") ?? "";
    const descricao = [nome, memo].filter((x, i, a) => x && a.indexOf(x) === i).join(" - ") || "(sem descrição)";
    let fitid = tag(b, "FITID") || `${data}-${valor}-${descricao}`;
    // FITID repetido no mesmo arquivo (acontece em alguns bancos): torna único
    const n = vistos.get(fitid) ?? 0;
    vistos.set(fitid, n + 1);
    if (n > 0) fitid = `${fitid}#${n}`;
    ext.transacoes.push({
      fitid,
      data,
      valor: Math.round(valor * 100) / 100,
      tipo: tag(b, "TRNTYPE") ?? (valor < 0 ? "DEBIT" : "CREDIT"),
      descricao,
      documento: tag(b, "CHECKNUM") ?? tag(b, "REFNUM"),
    });
  }
  return ext;
}
