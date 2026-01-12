# Join Table Demo: 1:Many Relationships with CASCADE Isolation

This repository demonstrates an alternative approach to modeling 1:many relationships in SQL: using a join table with a `UNIQUE` constraint instead of a direct foreign key. This pattern provides constraint enforcement, cascade isolation, and flexibility for future schema evolution.

## Problem Statement

Traditional 1:many relationships use a direct foreign key from the "many" side to the "one" side:

```sql
CREATE TABLE users (id INTEGER PRIMARY KEY, ...);
CREATE TABLE posts (
  id INTEGER PRIMARY KEY,
  author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  ...
);
```

While straightforward, this approach has limitations:

- **Cascade propagation**: Deleting a user cascades directly to posts, potentially deleting valuable content
- **Schema rigidity**: Converting to many:many later requires migration and data restructuring
- **Tight coupling**: The relationship is embedded in the child table schema

## The Join Table Alternative

Instead, we can use a join table even for 1:many relationships:

```sql
CREATE TABLE users (id INTEGER PRIMARY KEY, ...);
CREATE TABLE posts (id INTEGER PRIMARY KEY, ...);  -- No foreign key!
CREATE TABLE user_posts (
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  post_id INTEGER REFERENCES posts(id),
  UNIQUE(post_id)  -- Enforces 1:many (not many:many)
);
```

### Key Benefits

1. **Constraint enforcement**: The `UNIQUE(post_id)` constraint ensures each post belongs to at most one user
2. **Cascade isolation**: `ON DELETE CASCADE` stops at the join table, preserving posts when users are deleted
3. **Flexibility**: Easy to evolve to many:many by simply dropping the `UNIQUE` constraint
4. **Explicit relationships**: The relationship is a first-class entity in your schema

## Visual Schema Comparison

### Traditional 1:Many Approach

In the traditional approach, posts have a direct foreign key to users with `ON DELETE CASCADE`:

```mermaid
erDiagram
    USERS ||--o{ POSTS : "authors (CASCADE deletes posts)"
    
    USERS {
        int id PK
        string name
        string email UK
    }
    
    POSTS {
        int id PK
        int author_id FK "ON DELETE CASCADE"
        string title
        string content
    }
```

**Problem**: Deleting a user cascades directly to posts, potentially deleting valuable content.

### Join Table 1:Many Approach

With the join table pattern, the cascade stops at `user_posts`, leaving posts intact:
```mermaid
erDiagram
    USERS ||--o{ USER_POSTS : "has"
    USER_POSTS ||--|| POSTS : "links to"
    
    USERS {
        int id PK
        string name
        string email UK
    }
    
    USER_POSTS {
        int user_id FK "ON DELETE CASCADE"
        int post_id FK, UK "UNIQUE enforces 1:many"
    }
    
    POSTS {
        int id PK
        string title
        string content
    }
```

## Running the Tests

This project uses [Bun](https://bun.sh) as its runtime and test framework, with [Kysely](https://kysely.dev) for type-safe SQL queries.

### Prerequisites

Install Bun:

```bash
curl -fsSL https://bun.sh/install | bash
```

### Install Dependencies

```bash
bun install
```

### Run Tests

```bash
bun test
```

The tests demonstrate how this pattern can be used in practice.


## Benefits

### 1. UNIQUE Constraint Enforces 1:Many

The `UNIQUE(post_id)` constraint in `user_posts` ensures each post can only appear once in the join table:

```typescript
// This works - first assignment
await db.insertInto('user_posts')
  .values({ user_id: 'alice', post_id: 'alice_first_post' })
  .execute();

// This fails - post_id already exists!
await db.insertInto('user_posts')
  .values({ user_id: 'bob', post_id: 'alice_first_post' })
  .execute();  // ❌ UNIQUE constraint violation
```

See `tests/join-table-pattern.test.ts` for the full example.

### 2. CASCADE Isolation Preserves Posts

When a user is deleted, the `ON DELETE CASCADE` on `user_id` automatically removes join table entries, but posts remain:

```typescript
// Setup: Alice has two posts
await db.insertInto('user_posts')
  .values([
    { user_id: 'alice', post_id: 'alice_first_post' },
    { user_id: 'alice', post_id: 'alice_second_post' }
  ])
  .execute();

// Delete Alice
await db.deleteFrom('users')
  .where('id', '=', 'alice')
  .execute();

// Join table entries are automatically gone (CASCADE)
const joinEntries = await db.selectFrom('user_posts').selectAll().execute();
console.log(joinEntries.length);  // 0

// But posts are preserved! 🎉
const posts = await db.selectFrom('posts').selectAll().execute();
console.log(posts.length);  // 2 - still there!
```

This isolation is valuable when:
- User accounts can be deleted but their content should remain
- You want to "orphan" records temporarily before reassignment
- Audit trails require preserving historical data

### 3. Querying with Join Tables

Querying is not significantly more complex than with a join column:

```typescript
// Get all posts by a user
const userPosts = await db
  .selectFrom('user_posts')
  .innerJoin('posts', 'posts.id', 'user_posts.post_id')
  .innerJoin('users', 'users.id', 'user_posts.user_id')
  .select(['posts.title', 'posts.content', 'users.name as author'])
  .where('users.id', '=', 'alice')
  .execute();

// Get posts with optional authors (LEFT JOIN for orphaned posts)
const allPosts = await db
  .selectFrom('posts')
  .leftJoin('user_posts', 'user_posts.post_id', 'posts.id')
  .leftJoin('users', 'users.id', 'user_posts.user_id')
  .select(['posts.title', 'users.name as author'])
  .execute();
```

## Limitations and Alternatives

### The Existence Constraint Problem

Join tables **cannot enforce** that every post *must* have an author (existence constraint). A post can exist without any entry in `user_posts`. This is more or less how join tables achieve cascade isolation.

In the traditional approach, you could use `NOT NULL`:

```sql
CREATE TABLE posts (
  author_id INTEGER NOT NULL REFERENCES users(id)  -- Must have author
);
```

With join tables, you need alternative strategies:

#### Option 1: Application-Level Validation

Without database-level existence constraints, you must handle missing authors at **read time** rather than catching errors at write time. This means defensive coding when querying:

```typescript
// Reading posts requires handling the possibility of null authors
const postsWithAuthors = await db
  .selectFrom('posts')
  .leftJoin('user_posts', 'user_posts.post_id', 'posts.id')
  .leftJoin('users', 'users.id', 'user_posts.user_id')
  .select(['posts.id', 'posts.title', 'users.name as author'])
  .execute();

// Every consumer must handle null authors
for (const post of postsWithAuthors) {
  if (post.author === null) {
    // Error only discovered at read time!
    console.error(`Post ${post.id} has no author`);
    // What should we do? Display "Unknown"? Skip it? Crash?
  }
}
```

**The Problem**: Errors surface late in the application lifecycle. A bug in your write logic won't be caught until someone tries to read the data, potentially much later. This shifts the burden to every query and every consumer of the data.

#### Option 2: Enforce that tables are always written together

You can enforce the constraint in write operations:

```typescript
async function createPost(userId: number, postData: PostData) {
  return await db.transaction().execute(async (trx) => {
    const post = await trx.insertInto('posts')
      .values(postData)
      .returning('id')
      .executeTakeFirstOrThrow();
    
    // Immediately link to user (atomic operation)
    await trx.insertInto('user_posts')
      .values({ user_id: userId, post_id: post.id })
      .execute();
    
    return post;
  });
}
```

However, this only works if **all** write paths use this function. A direct `INSERT INTO posts` will bypass the validation, and you won't know until read time. This is error prone in practice, and usually not sufficient.

#### Option 3: Ignore Orphaned Records at Read Time

You can accept that there will be orphaned records and structure your read models so that they will be ignored.

```typescript
// INNER JOIN automatically excludes orphaned posts
const postsWithAuthors = await db
  .selectFrom('posts')
  .innerJoin('user_posts', 'user_posts.post_id', 'posts.id')
  .innerJoin('users', 'users.id', 'user_posts.user_id')
  .select(['posts.id', 'posts.title', 'users.name as author'])
  .execute();

// No null checking needed - all results are guaranteed to have authors
for (const post of postsWithAuthors) {
  console.log(`${post.title} by ${post.author}`);  // author is never null
}
```

**When this works well:**
- Orphaned records are temporary states (e.g., during data migration)
- Your application logic treats missing relationships as "not ready to display"
- You have background jobs that clean up or reassign orphaned records
- The UI simply doesn't show orphaned content (e.g., "only show posts with active authors")

**Trade-offs:**
- Orphaned data exists but is invisible to queries
- Need to ensure all read models behave consistently
- Still not possible to prevent operations that create orphaned data

### When to Use This Pattern

**Use join tables for 1:many when:**
- ✅ You may need many:many in the future
- ✅ You want to limit the blast radius of cascade commands
- ✅ Child records can survive parent deletion

**Use a foreign key column when:**
- ❌ Orphaned records can cause **problems**