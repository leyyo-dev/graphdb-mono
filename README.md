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

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_A common connection model and adapters for graph databases._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/graphdb-mono

Graph databases of the Leyyo platform for Node.js: the graph base and its drivers. A connection is
named, set up the same way for every database, opens on its first call (at bootstrap when it is
eager) and closes at shutdown, and is injected into services. A driver loads its library only when
a connection opens and re-exports it from its `/sdk` entry (`@leyyo/graphdb-neo4j/sdk`). It runs a query in the database's own language with `execute`; everything
else goes through the library's own client (`native`). Errors of every library come out as the
same error classes. Each workspace versions on its own. The design is in `docs/design.md`.

| Workspace                                                                           | Package                                                                            | What it is                                                         |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [base](https://github.com/leyyo-dev/graphdb-mono/tree/main/workspaces/base)         | [`@leyyo/graphdb`](https://www.npmjs.com/package/@leyyo/graphdb)                   | the graph base                                                     |
| [testing](https://github.com/leyyo-dev/graphdb-mono/tree/main/workspaces/testing)   | [`@leyyo/graphdb-testing`](https://www.npmjs.com/package/@leyyo/graphdb-testing)   | the shared driver tests, on Vitest; a dev dependency of tests only |
| [neo4j](https://github.com/leyyo-dev/graphdb-mono/tree/main/workspaces/neo4j)       | [`@leyyo/graphdb-neo4j`](https://www.npmjs.com/package/@leyyo/graphdb-neo4j)       | Neo4j on neo4j-driver: Cypher over Bolt                            |
| [memgraph](https://github.com/leyyo-dev/graphdb-mono/tree/main/workspaces/memgraph) | [`@leyyo/graphdb-memgraph`](https://www.npmjs.com/package/@leyyo/graphdb-memgraph) | Memgraph on the Neo4j driver: Cypher over Bolt                     |
| [dgraph](https://github.com/leyyo-dev/graphdb-mono/tree/main/workspaces/dgraph)     | [`@leyyo/graphdb-dgraph`](https://www.npmjs.com/package/@leyyo/graphdb-dgraph)     | Dgraph on dgraph-js: DQL over gRPC                                 |
| [arango](https://github.com/leyyo-dev/graphdb-mono/tree/main/workspaces/arango)     | [`@leyyo/graphdb-arango`](https://www.npmjs.com/package/@leyyo/graphdb-arango)     | ArangoDB on arangojs: AQL                                          |
| [arcade](https://github.com/leyyo-dev/graphdb-mono/tree/main/workspaces/arcade)     | [`@leyyo/graphdb-arcade`](https://www.npmjs.com/package/@leyyo/graphdb-arcade)     | ArcadeDB on its HTTP API: SQL, Cypher, Gremlin, ...                |
| [neptune](https://github.com/leyyo-dev/graphdb-mono/tree/main/workspaces/neptune)   | [`@leyyo/graphdb-neptune`](https://www.npmjs.com/package/@leyyo/graphdb-neptune)   | AWS Neptune: openCypher over HTTPS, signed with SigV4              |
| [gremlin](https://github.com/leyyo-dev/graphdb-mono/tree/main/workspaces/gremlin)   | [`@leyyo/graphdb-gremlin`](https://www.npmjs.com/package/@leyyo/graphdb-gremlin)   | any Gremlin Server (JanusGraph, TinkerGraph, Cosmos DB)            |
| [migrate](https://github.com/leyyo-dev/graphdb-mono/tree/main/workspaces/migrate)   | [`@leyyo/graphdb-migrate`](https://www.npmjs.com/package/@leyyo/graphdb-migrate)   | migrations and seeds of the connections, on `@leyyo/migrate`       |

## Commands

| Command                    | What it does                                                           |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests                      |
| `npm run build`            | builds every workspace into its `dist/`                                |
| `npm test`                 | runs the tests; a server's suite runs only when its URL is set         |
| `npm run test:dist`        | runs the tests against the built `dist/` output                        |
| `npm run fix`              | formats and fixes lint problems                                        |
| `leyyo commit "<message>"` | commits everything, raising the version of every workspace when needed |
| `leyyo publish`            | pushes, tests, builds and publishes every workspace the registry lacks |
