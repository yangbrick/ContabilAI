import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { criarPool } from "./db.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PASTA_MIGRACOES = path.resolve(here, "../../db/migrations");

/** Aplica, em ordem, as migrações SQL ainda não aplicadas. */
export async function migrar(pool: pg.Pool, log = console.log): Promise<string[]> {
  await pool.query(`CREATE TABLE IF NOT EXISTS _migracoes (nome text PRIMARY KEY, aplicada_em timestamptz NOT NULL DEFAULT now())`);
  const feitas = new Set((await pool.query("SELECT nome FROM _migracoes")).rows.map((r) => r.nome));
  const arquivos = fs.readdirSync(PASTA_MIGRACOES).filter((f) => f.endsWith(".sql")).sort();
  const aplicadas: string[] = [];
  for (const f of arquivos) {
    if (feitas.has(f)) continue;
    const sql = fs.readFileSync(path.join(PASTA_MIGRACOES, f), "utf8");
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(sql);
      await c.query("INSERT INTO _migracoes (nome) VALUES ($1)", [f]);
      await c.query("COMMIT");
      log(`migração aplicada: ${f}`);
      aplicadas.push(f);
    } catch (e) {
      await c.query("ROLLBACK");
      throw new Error(`Falha na migração ${f}: ${(e as Error).message}`);
    } finally {
      c.release();
    }
  }
  return aplicadas;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const pool = criarPool();
  migrar(pool)
    .then((a) => console.log(a.length ? `${a.length} migração(ões) aplicada(s)` : "banco já está atualizado"))
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
