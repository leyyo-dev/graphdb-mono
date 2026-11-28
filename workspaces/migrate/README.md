<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                     ░██              ░██░██
                                     ░██              ░██░██
 ░████████░██░████░██████  ░████████ ░████████  ░████████░████████
░██    ░██░███         ░██ ░██    ░██░██    ░██░██    ░██░██    ░██
░██    ░██░██     ░███████ ░██    ░██░██    ░██░██    ░██░██    ░██
░██   ░███░██    ░██   ░██ ░███   ░██░██    ░██░██   ░███░███   ░██
 ░█████░██░██     ░█████░██░██░█████ ░██    ░██ ░█████░██░██░█████
       ░██                 ░██
 ░███████                  ░██

               ░██                            ░██
                                              ░██
░█████████████ ░██ ░████████░██░████░██████░████████░███████
░██   ░██   ░██░██░██    ░██░███         ░██  ░██  ░██    ░██
░██   ░██   ░██░██░██    ░██░██     ░███████  ░██  ░█████████
░██   ░██   ░██░██░██   ░███░██    ░██   ░██  ░██  ░██
░██   ░██   ░██░██ ░█████░██░██     ░█████░██  ░████░███████
                         ░██
                   ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graphdb
🟩 graph
🟩 database
🟩 migration
🟩 seed
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/graphdb-migrate

Versioned schema changes (migrations) and starting data (seeds) of the graph connections of
`@leyyo/graphdb` (Neo4j, Memgraph, Neptune, ArangoDB, ArcadeDB, Dgraph, Gremlin), on the shared
engine of `@leyyo/migrate`: forward only, each step once, recorded in the database itself.

## Steps

Steps in code run on every database; files are written in the database's own language.

| Database                 | Files                                          | Run as                 |
| ------------------------ | ---------------------------------------------- | ---------------------- |
| Neo4j, Memgraph, Neptune | `migrations/neo4j/main/V001__brands.cypher`    | statement by statement |
| ArangoDB                 | `migrations/arango/main/V001__brands.aql`      | statement by statement |
| ArcadeDB                 | `migrations/arcade/main/V001__brands.sql`      | statement by statement |
| Dgraph                   | `migrations/dgraph/main/V001__brands.dql`      | one request            |
| Gremlin                  | `migrations/gremlin/main/V001__brands.gremlin` | one script             |

```ts
import { graphdbMigrations } from '@leyyo/graphdb-migrate';

graphdbMigrations.define({
  connection: 'main',
  version: 2,
  name: 'brand-index',
  up: async (db) => {
    await db.execute('CREATE INDEX brand_name IF NOT EXISTS FOR (b:Brand) ON (b.name)');
  },
});
```

- **Constraints and indexes.** A step makes what the database has: `CREATE CONSTRAINT` and
  `CREATE INDEX` in Cypher, collections and indexes in AQL or through `native`, types and indexes in
  ArcadeDB SQL, a schema of Dgraph (through `native.alter`, in code), vertex labels and indexes of
  JanusGraph's management API in a Gremlin script.
- **Statements.** Cypher, AQL and ArcadeDB SQL files are cut at the `;` that ends each statement,
  outside quotes and comments (`//`, `--`, `/* */`); DQL and Gremlin files run as they are. Every
  file has a SHA-256 checksum: a file changed after it ran stops the run.
- **History and lease.** Two records of `@leyyo/graphdb` (`getRecord`, `setRecordIf`): the history
  (`leyyo-migrate:history`, a field per step) and the lease (`leyyo-migrate:lease`, its holder and
  time), written atomically in each database's own way. Another pod waits up to 5 minutes
  (`MigrateLockTimeoutError`); the lease of a pod that died is taken over once its time is up.
  A history whose compare-and-set fails (another runner wrote it since this one read it: the
  lease no longer guards the run) stops the run with `MigrateLeaseLostError` (2026-11-26); the
  step it just ran stays unrecorded and runs again on the next run, so steps are written to
  run again. Before, the failed write was ignored and the next steps ran as if it was recorded.
- **Gremlin.** A Gremlin Server without transactions (plain TinkerGraph, JanusGraph without them)
  cannot write a record atomically: its migrations fail with `leyyo.graphdb.no-compare-and-set`.
- **No transaction across a step.** A failing step may leave part of its work done (and not
  recorded): write steps that may run again (`IF NOT EXISTS`, `MERGE`, upserts).

## Running

| How                         | What                                                                  |
| --------------------------- | --------------------------------------------------------------------- |
| `leyyo run graphdb.migrate` | the migrations of every attached connection (`leyyo migrate graphdb`) |
| `leyyo run graphdb.seed`    | the seeds of `DEPLOY_ENV`                                             |
| `... --neo4j`               | only the Neo4j connection `main`; `--<tech> [name]` may repeat        |
| `GRAPHDB_MIGRATE_ON_START`  | migrations at start (`leyyo start --migrate`), off by default         |
| `GRAPHDB_SEED_ON_START`     | seeds at start (`leyyo start --seed`), off by default                 |
| `graphdbMigrate.migrate()`  | the same from code; `.seed(...)`                                      |

At start, the migrations run at bootstrap right after `GraphHost` has checked the config of the
connections and opened the eager ones, and the seeds at the end of bootstrap; both before the ready
stage. They open only the connections they have steps for: a connection left for its first call
(`@leyyo/graphdb`, "When a connection opens") that has no migration or seed stays closed and opens
on its first call later. A connection that cannot open, or a failing step, stops the start.
