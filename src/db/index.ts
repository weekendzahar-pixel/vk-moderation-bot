import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

type Db = ReturnType<typeof drizzle>;

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

let _pool: Pool | undefined;
let _db: Db | undefined;

function getPool(): Pool {
  if (_pool) return _pool;
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  _pool =
    globalForDb.__arenaNextJsPostgresqlPool ??
    new Pool({ connectionString: databaseUrl });
  if (process.env.NODE_ENV !== "production") {
    globalForDb.__arenaNextJsPostgresqlPool = _pool;
  }
  return _pool;
}

const lazy = <T extends object>(get: () => T): T =>
  new Proxy({} as T, {
    get(_t, prop) {
      const target = get() as Record<string | symbol, unknown>;
      const v = target[prop];
      return typeof v === "function" ? v.bind(target) : v;
    },
  });

export const pool = lazy<Pool>(getPool);
export const db = lazy<Db>(() => (_db ??= drizzle(getPool())));
