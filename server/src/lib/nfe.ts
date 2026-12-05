import { XMLParser } from "fast-xml-parser";

/** Leitura de XML de NF-e / NFC-e (modelo 55/65) para importação na escrita fiscal. */
export interface ParteNfe { doc: string; nome: string; ie?: string; uf?: string; municipio?: string }
export interface ItemNfe {
  item: number; codigo?: string; descricao: string; ncm?: string; cfop?: string; unidade?: string;
  quantidade: number; valor_unitario: number; valor_total: number; cst_icms?: string;
  base_icms: number; aliquota_icms: number; valor_icms: number; valor_ipi: number; valor_pis: number; valor_cofins: number;
}
export interface Nfe {
  chave?: string; modelo: string; numero: number; serie: string; data_emissao: string; tipo_nf: "0" | "1";
  natureza_operacao?: string; emitente: ParteNfe; destinatario?: ParteNfe; cfop?: string;
  valor_produtos: number; valor_desconto: number; valor_frete: number; base_icms: number; valor_icms: number;
  valor_icms_st: number; valor_ipi: number; valor_pis: number; valor_cofins: number; valor_total: number;
  itens: ItemNfe[]; duplicatas: { numero: string; vencimento: string; valor: number }[];
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  removeNSPrefix: true,
  parseTagValue: false,
  isArray: (nome) => nome === "det" || nome === "dup",
});

const n = (v: unknown) => (v === undefined || v === null || v === "" ? 0 : Number(v));
const s = (v: unknown) => (v === undefined || v === null ? undefined : String(v));

function parte(o: any): ParteNfe | undefined {
  if (!o) return undefined;
  const end = o.enderEmit ?? o.enderDest ?? {};
  return { doc: s(o.CNPJ) ?? s(o.CPF) ?? s(o.idEstrangeiro) ?? "", nome: s(o.xNome) ?? "(sem nome)", ie: s(o.IE), uf: s(end.UF), municipio: s(end.xMun) };
}

export function lerNfe(xml: string): Nfe {
  const j = parser.parse(xml);
  const nfe = j.nfeProc?.NFe ?? j.NFe;
  const inf = nfe?.infNFe;
  if (!inf) throw new Error("XML não é uma NF-e válida (infNFe não encontrado)");
  const ide = inf.ide;
  const tot = inf.total?.ICMSTot ?? {};
  const chave = s(j.nfeProc?.protNFe?.infProt?.chNFe) ?? s(inf["@Id"])?.replace(/^NFe/, "");
  const itens: ItemNfe[] = (inf.det ?? []).map((d: any) => {
    const p = d.prod ?? {};
    const imp = d.imposto ?? {};
    const icmsGrupo: any = imp.ICMS ? Object.values(imp.ICMS)[0] ?? {} : {};
    const ipi = imp.IPI?.IPITrib ?? {};
    const pis: any = imp.PIS ? Object.values(imp.PIS)[0] ?? {} : {};
    const cof: any = imp.COFINS ? Object.values(imp.COFINS)[0] ?? {} : {};
    return {
      item: n(d["@nItem"]), codigo: s(p.cProd), descricao: s(p.xProd) ?? "", ncm: s(p.NCM), cfop: s(p.CFOP), unidade: s(p.uCom),
      quantidade: n(p.qCom), valor_unitario: n(p.vUnCom), valor_total: n(p.vProd),
      cst_icms: s(icmsGrupo.CST) ?? s(icmsGrupo.CSOSN),
      base_icms: n(icmsGrupo.vBC), aliquota_icms: n(icmsGrupo.pICMS), valor_icms: n(icmsGrupo.vICMS),
      valor_ipi: n(ipi.vIPI), valor_pis: n(pis.vPIS), valor_cofins: n(cof.vCOFINS),
    };
  });
  const dups = inf.cobr?.dup ?? [];
  return {
    chave: chave && /^\d{44}$/.test(chave) ? chave : undefined,
    modelo: s(ide.mod) ?? "55",
    numero: n(ide.nNF),
    serie: s(ide.serie) ?? "1",
    data_emissao: (s(ide.dhEmi) ?? s(ide.dEmi) ?? "").slice(0, 10),
    tipo_nf: s(ide.tpNF) === "0" ? "0" : "1",
    natureza_operacao: s(ide.natOp),
    emitente: parte(inf.emit)!,
    destinatario: parte(inf.dest),
    cfop: itens[0]?.cfop,
    valor_produtos: n(tot.vProd), valor_desconto: n(tot.vDesc), valor_frete: n(tot.vFrete),
    base_icms: n(tot.vBC), valor_icms: n(tot.vICMS), valor_icms_st: n(tot.vST), valor_ipi: n(tot.vIPI),
    valor_pis: n(tot.vPIS), valor_cofins: n(tot.vCOFINS), valor_total: n(tot.vNF),
    itens,
    duplicatas: dups.map((d: any) => ({ numero: s(d.nDup) ?? "1", vencimento: s(d.dVenc) ?? "", valor: n(d.vDup) })),
  };
}
