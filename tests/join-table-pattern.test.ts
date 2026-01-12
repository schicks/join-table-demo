import { describe, test, expect, beforeAll, beforeEach, afterEach, afterAll } from 'bun:test';
import { Kysely, sql } from 'kysely';
import { Database } from 'bun:sqlite';
import { BunSqliteDialect } from '../src/bun-sqlite-dialect';

interface TestDatabase {
  users: {
    id: string;
    name: string;
    email: string;
  };
  posts: {
    id: string;
    title: string;
    content: string;
  };
  user_posts: {
    user_id: string;
    post_id: string;
  };
}

describe('Join Table Pattern with CASCADE', () => {
  let db: Kysely<TestDatabase>;

  test('can link posts to users via join table', async () => {
    // The relationship is explicit: we insert into the join table to connect users and posts
    // This makes the relationship a first-class entity in your schema
    await db
      .insertInto('user_posts')
      .values([
        { user_id: 'alice', post_id: 'alice_first_post' },
        { user_id: 'alice', post_id: 'alice_second_post' },
      ])
      .execute();

    // Querying requires an extra join, but it's not significantly more complex
    const alicePosts = await db
      .selectFrom('user_posts')
      .innerJoin('posts', 'posts.id', 'user_posts.post_id')
      .innerJoin('users', 'users.id', 'user_posts.user_id')
      .select(['posts.title', 'users.name'])
      .where('users.id', '=', 'alice')
      .execute();

    expect(alicePosts).toHaveLength(2);
    expect(alicePosts[0].name).toBe('Alice');
  });

  test('UNIQUE constraint on post_id enforces 1:many relationship', async () => {
    // First, link alice_first_post to Alice
    await db
      .insertInto('user_posts')
      .values({ user_id: 'alice', post_id: 'alice_first_post' })
      .execute();

    // The UNIQUE(post_id) constraint ensures each post belongs to at most one user
    // Trying to assign the same post to Bob will fail with a constraint violation
    const insertDuplicate = async () => {
      await db
        .insertInto('user_posts')
        .values({ user_id: 'bob', post_id: 'alice_first_post' })
        .execute();
    };

    await expect(insertDuplicate()).rejects.toThrow();
  });

  test('can query posts with their authors', async () => {
    // Link both posts to Alice
    await db
      .insertInto('user_posts')
      .values([
        { user_id: 'alice', post_id: 'alice_first_post' },
        { user_id: 'alice', post_id: 'alice_second_post' },
      ])
      .execute();

    // Use LEFT JOIN to handle posts that might not have authors (orphaned posts)
    // This is the trade-off: we can't enforce existence constraints at the database level
    const postsWithAuthors = await db
      .selectFrom('posts')
      .leftJoin('user_posts', 'user_posts.post_id', 'posts.id')
      .leftJoin('users', 'users.id', 'user_posts.user_id')
      .select(['posts.title', 'users.name as author'])
      .execute();

    expect(postsWithAuthors).toHaveLength(2);
    
    const firstPost = postsWithAuthors.find(p => p.title === 'First Post');
    expect(firstPost?.author).toBe('Alice');
  });

  test('CASCADE: deleting user automatically deletes join table entries but preserves posts', async () => {
    // Link both posts to Alice
    await db
      .insertInto('user_posts')
      .values([
        { user_id: 'alice', post_id: 'alice_first_post' },
        { user_id: 'alice', post_id: 'alice_second_post' },
      ])
      .execute();

    const beforeDelete = await db.selectFrom('user_posts').selectAll().execute();
    expect(beforeDelete).toHaveLength(2);

    // This is the key benefit: ON DELETE CASCADE on user_id means deleting Alice
    // automatically removes her join table entries, but the cascade stops there
    await db.deleteFrom('users').where('id', '=', 'alice').execute();

    // Join table entries are automatically gone (CASCADE worked!)
    const afterDelete = await db.selectFrom('user_posts').selectAll().execute();
    expect(afterDelete).toHaveLength(0);

    // But posts are preserved! This demonstrates cascade isolation.
    // The posts are now "orphaned" - they exist but have no author.
    // This is valuable when user accounts can be deleted but content should remain.
    const posts = await db.selectFrom('posts').selectAll().execute();
    expect(posts).toHaveLength(2);
    expect(posts.map(p => p.title)).toContain('First Post');
    expect(posts.map(p => p.title)).toContain('Second Post');
  });

  test('INNER JOIN automatically excludes orphaned posts', async () => {
    // Link only the first post to Alice, leaving the second post orphaned
    await db
      .insertInto('user_posts')
      .values({ user_id: 'alice', post_id: 'alice_first_post' })
      .execute();

    // INNER JOIN filters out orphaned posts automatically
    // This is one strategy for handling the existence constraint problem
    const postsWithAuthors = await db
      .selectFrom('posts')
      .innerJoin('user_posts', 'user_posts.post_id', 'posts.id')
      .innerJoin('users', 'users.id', 'user_posts.user_id')
      .select(['posts.id', 'posts.title', 'users.name as author'])
      .execute();

    // Only the linked post appears in results
    expect(postsWithAuthors).toHaveLength(1);
    expect(postsWithAuthors[0].title).toBe('First Post');
    expect(postsWithAuthors[0].author).toBe('Alice');

    // The orphaned post still exists in the database, just not in this query
    const allPosts = await db.selectFrom('posts').selectAll().execute();
    expect(allPosts).toHaveLength(2);
  });

  beforeAll(async () => {
    const sqlite = new Database(':memory:');
    
    db = new Kysely<TestDatabase>({
      dialect: new BunSqliteDialect({
        database: sqlite,
      }),
    });

    // Enable foreign key constraints (required for CASCADE)
    await sql`PRAGMA foreign_keys = ON`.execute(db);

    // Create users table
    await db.schema
      .createTable('users')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('name', 'text', (col) => col.notNull())
      .addColumn('email', 'text', (col) => col.notNull().unique())
      .execute();

    // Create posts table (no direct foreign key to users!)
    // This isolation is key: posts don't know about users at the schema level
    await db.schema
      .createTable('posts')
      .addColumn('id', 'text', (col) => col.primaryKey())
      .addColumn('title', 'text', (col) => col.notNull())
      .addColumn('content', 'text', (col) => col.notNull())
      .execute();

    // The join table enforces the 1:many relationship through constraints:
    // - UNIQUE(post_id): Each post can only appear once (enforces 1:many, not many:many)
    // - ON DELETE CASCADE on user_id: Deleting a user cascades to join table
    // - No CASCADE on post_id: Cascade stops here, preserving posts
    await db.schema
      .createTable('user_posts')
      .addColumn('user_id', 'text', (col) => 
        col.notNull().references('users.id').onDelete('cascade')
      )
      .addColumn('post_id', 'text', (col) => 
        col.notNull().references('posts.id')
      )
      .addUniqueConstraint('user_posts_post_id_unique', ['post_id'])
      .execute();
  });

  beforeEach(async () => {
    // Set up fresh test data for each test to ensure complete isolation
    await db
      .insertInto('users')
      .values([
        { id: 'alice', name: 'Alice', email: 'alice@example.com' },
        { id: 'bob', name: 'Bob', email: 'bob@example.com' },
      ])
      .execute();

    await db
      .insertInto('posts')
      .values([
        { id: 'alice_first_post', title: 'First Post', content: 'Hello World' },
        { id: 'alice_second_post', title: 'Second Post', content: 'More content' },
      ])
      .execute();
  });

  afterEach(async () => {
    // Clean up all data between tests
    await db.deleteFrom('user_posts').execute();
    await db.deleteFrom('posts').execute();
    await db.deleteFrom('users').execute();
  });

  afterAll(async () => {
    await db.destroy();
  });
});
