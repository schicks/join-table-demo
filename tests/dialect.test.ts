import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { Kysely, sql } from 'kysely';
import { Database } from 'bun:sqlite';
import { BunSqliteDialect } from '../src/bun-sqlite-dialect';

interface TestDatabase {
  users: {
    id: number;
    name: string;
    email: string;
  };
  posts: {
    id: number;
    title: string;
    content: string;
  };
}

describe('SQLite Dialect', () => {
  let db: Kysely<TestDatabase>;

  beforeAll(async () => {
    const sqlite = new Database(':memory:');
    
    db = new Kysely<TestDatabase>({
      dialect: new BunSqliteDialect({
        database: sqlite,
      }),
    });

    // Enable foreign key constraints (required for CASCADE)
    await sql`PRAGMA foreign_keys = ON`.execute(db);

    // Create test tables
    await db.schema
      .createTable('users')
      .addColumn('id', 'integer', (col) => col.primaryKey())
      .addColumn('name', 'text', (col) => col.notNull())
      .addColumn('email', 'text', (col) => col.notNull().unique())
      .execute();

    await db.schema
      .createTable('posts')
      .addColumn('id', 'integer', (col) => col.primaryKey())
      .addColumn('title', 'text', (col) => col.notNull())
      .addColumn('content', 'text', (col) => col.notNull())
      .execute();
  });

  afterAll(async () => {
    await db.destroy();
  });

  test('can insert and query data', async () => {
    await db
      .insertInto('users')
      .values({
        id: 1,
        name: 'Alice',
        email: 'alice@example.com',
      })
      .execute();

    const users = await db.selectFrom('users').selectAll().execute();

    expect(users).toHaveLength(1);
    expect(users[0]).toEqual({
      id: 1,
      name: 'Alice',
      email: 'alice@example.com',
    });
  });

  test('can perform joins', async () => {
    await db
      .insertInto('users')
      .values({
        id: 2,
        name: 'Bob',
        email: 'bob@example.com',
      })
      .execute();

    await db
      .insertInto('posts')
      .values({
        id: 1,
        title: 'First Post',
        content: 'Hello World',
      })
      .execute();

    const result = await db
      .selectFrom('users')
      .innerJoin('posts', 'posts.id', 'users.id')
      .select(['users.name', 'posts.title'])
      .execute();

    // Join on id=1 matches Alice (id=1) with First Post (id=1)
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      name: 'Alice',
      title: 'First Post',
    });
  });

  test('can update data', async () => {
    await db
      .updateTable('users')
      .set({ name: 'Alice Updated' })
      .where('id', '=', 1)
      .execute();

    const user = await db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', 1)
      .executeTakeFirst();

    expect(user?.name).toBe('Alice Updated');
  });

  test('can delete data', async () => {
    await db.deleteFrom('users').where('id', '=', 2).execute();

    const users = await db.selectFrom('users').selectAll().execute();

    expect(users).toHaveLength(1);
    expect(users[0].id).toBe(1);
  });

  test('enforces unique constraints', async () => {
    const insertDuplicate = async () => {
      await db
        .insertInto('users')
        .values({
          id: 3,
          name: 'Charlie',
          email: 'alice@example.com', // Duplicate email
        })
        .execute();
    };

    await expect(insertDuplicate()).rejects.toThrow();
  });
});
