import pg from "pg";
import "dotenv/config";

// numeric -> number (valores monetários com 2 casas; precisão suficiente para JS)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// int8 (bigserial) -> number
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
// date -> string ISO (evita deslocamento de fuso)
pg.types.setTypeParser(1082, (v) => v);

export type Db = pg.Pool;

export function criarPool(url = process.env.DATABASE_URL): pg.Pool {
  if (!url) throw new Error("DATABASE_URL não definida");
  return new pg.Pool({ connectionString: url, max: 10 });
}

/** Executa uma função dentro de uma transação. */
export async function transacao<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
