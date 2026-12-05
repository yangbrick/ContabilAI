/**
 * Cria uma empresa de demonstração com movimento (notas, extrato, folha e apuração).
 * Uso: npm run demo -w server   (precisa de pelo menos um usuário cadastrado ou cria admin@demo / demo12345)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { criarPool, transacao } from "./db.ts";
import { migrar } from "./migrate.ts";
import { hashSenha } from "./auth.ts";
import { importarNfe, importarOfx } from "./lib/servicos.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (f: string) => fs.readFileSync(path.resolve(here, "../test/fixtures", f));
const pool = criarPool();

try {
  await migrar(pool);
  const usuarios = (await pool.query("SELECT count(*)::int AS n FROM usuarios")).rows[0].n;
  if (!usuarios) {
    await pool.query("INSERT INTO usuarios (nome, email, senha_hash, papel) VALUES ('Administrador','admin@demo.com',$1,'admin')", [hashSenha("demo12345")]);
    console.log("usuário criado: admin@demo.com / demo12345");
  }
  if ((await pool.query("SELECT 1 FROM empresas WHERE cnpj = '11222333000181'")).rowCount) {
    console.log("empresa de demonstração já existe");
  } else {
    await transacao(pool, async (c) => {
      const e = (await c.query(`INSERT INTO empresas (razao_social, nome_fantasia, cnpj, regime_tributario, atividade, uf, municipio)
        VALUES ('Empresa Teste Ltda','Papelaria Demo','11222333000181','presumido','comercio','SP','Campinas') RETURNING id`)).rows[0].id;
      await c.query("SELECT fn_criar_plano_padrao($1)", [e]);
      const banco = (await c.query("SELECT fn_criar_conta_bancaria($1,'077','0001','1234567-8','Banco Inter') AS id", [e])).rows[0].id;
      const cls = (await c.query("SELECT c.classificacao FROM contas_bancarias b JOIN plano_contas c ON c.id = b.conta_contabil_id WHERE b.id = $1", [banco])).rows[0].classificacao;
      await c.query(`SELECT fn_lancar($1,'2026-01-02','Integralização de capital social', $2::jsonb)`,
        [e, JSON.stringify([{ conta: cls, tipo: "D", valor: 100000 }, { conta: "2.3.01.001", tipo: "C", valor: 100000 }])]);
      await importarNfe(c, e, fx("nfe_entrada.xml").toString());
      await importarNfe(c, e, fx("nfe_saida.xml").toString());
      await c.query("SELECT fn_apurar_impostos($1,'2026-01-01')", [e]);
      await c.query(`INSERT INTO funcionarios (empresa_id, nome, cpf, cargo, admissao, salario) VALUES
        ($1,'Ana Souza','12345678901','Vendedora','2025-03-01',3000), ($1,'Bruno Lima','12345678902','Gerente','2025-03-01',6000)`, [e]);
      await c.query(`INSERT INTO funcionarios (empresa_id, nome, cpf, vinculo, cargo, admissao, salario) VALUES ($1,'Carla Dias','12345678903','socio','Sócia administradora','2020-01-01',5000)`, [e]);
      await c.query("SELECT fn_calcular_folha($1,'2026-01-01')", [e]);
      await c.query(`INSERT INTO regras_extrato (empresa_id, padrao, sentido, conta_contrapartida_id) VALUES ($1,'TARIFA','saida',fn_conta($1,'4.2.04.002'))`, [e]);
      await c.query(`INSERT INTO regras_extrato (empresa_id, padrao, conta_contrapartida_id, historico) VALUES ($1,'CPFL',fn_conta($1,'4.2.02.002'),'Energia elétrica')`, [e]);
      const { decodificarOfx } = await import("./lib/ofx.ts");
      await importarOfx(c, banco, decodificarOfx(fx("extrato.ofx")));
      const r = (await c.query("SELECT fn_conciliar_extrato($1) AS r", [banco])).rows[0].r;
      console.log("empresa de demonstração criada; conciliação:", r);
    });
  }
} finally {
  await pool.end();
}
