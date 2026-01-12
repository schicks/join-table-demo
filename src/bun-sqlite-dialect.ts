import type {
  DatabaseConnection,
  DialectAdapter,
  Driver,
  QueryCompiler,
  DatabaseIntrospector,
  Kysely,
  QueryResult,
} from 'kysely';
import { SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler } from 'kysely';
import { Database } from 'bun:sqlite';

/**
 * Kysely dialect for Bun's native SQLite.
 * Uses SQLite's query compiler and adapter since Bun's SQLite is standard SQLite.
 */
export class BunSqliteDialect {
  #config: BunSqliteDialectConfig;

  constructor(config: BunSqliteDialectConfig) {
    this.#config = config;
  }

  createAdapter(): DialectAdapter {
    return new SqliteAdapter();
  }

  createDriver(): Driver {
    return new BunSqliteDriver(this.#config);
  }

  createIntrospector(db: Kysely<any>): DatabaseIntrospector {
    return new SqliteIntrospector(db);
  }

  createQueryCompiler(): QueryCompiler {
    return new SqliteQueryCompiler();
  }
}

export interface BunSqliteDialectConfig {
  database: Database;
}

class BunSqliteDriver {
  #config: BunSqliteDialectConfig;
  #db: Database | null = null;

  constructor(config: BunSqliteDialectConfig) {
    this.#config = config;
  }

  async init(): Promise<void> {
    this.#db = this.#config.database;
  }

  async acquireConnection(): Promise<DatabaseConnection> {
    if (!this.#db) {
      throw new Error('BunSqlite driver not initialized');
    }
    return new BunSqliteConnection(this.#db);
  }

  async beginTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery({ sql: 'BEGIN', parameters: [], query: {} as any });
  }

  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery({ sql: 'COMMIT', parameters: [], query: {} as any });
  }

  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery({ sql: 'ROLLBACK', parameters: [], query: {} as any });
  }

  async releaseConnection(): Promise<void> {
    // Connection pooling not needed for Bun's SQLite
  }

  async destroy(): Promise<void> {
    if (this.#db) {
      this.#db.close();
      this.#db = null;
    }
  }
}

class BunSqliteConnection {
  #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async executeQuery<R>(compiledQuery: { sql: string; parameters: readonly unknown[] }): Promise<QueryResult<R>> {
    const stmt = this.#db.query(compiledQuery.sql);
    const rows = stmt.all(...(compiledQuery.parameters as any[])) as R[];
    
    return {
      rows,
    };
  }

  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('Streaming not implemented for BunSqlite dialect');
  }
}
