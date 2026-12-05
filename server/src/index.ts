import "dotenv/config";
import { criarPool } from "./db.ts";
import { migrar } from "./migrate.ts";
import { criarApp } from "./app.ts";

const pool = criarPool();
await migrar(pool);
const app = await criarApp(pool, { log: true });
const port = Number(process.env.PORT ?? 3333);
await app.listen({ port, host: "0.0.0.0" });
console.log(`ContábilAI rodando em http://localhost:${port}`);
