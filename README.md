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

| Workspace | Folder                | Package                   | What it is                                                         |
| --------- | --------------------- | ------------------------- | ------------------------------------------------------------------ |
| base      | `workspaces/base`     | `@leyyo/graphdb`          | the graph base                                                     |
| testing   | `workspaces/testing`  | `@leyyo/graphdb-testing`  | the shared driver tests, on Vitest; a dev dependency of tests only |
| neo4j     | `workspaces/neo4j`    | `@leyyo/graphdb-neo4j`    | Neo4j on neo4j-driver: Cypher over Bolt                            |
| memgraph  | `workspaces/memgraph` | `@leyyo/graphdb-memgraph` | Memgraph on the Neo4j driver: Cypher over Bolt                     |
| dgraph    | `workspaces/dgraph`   | `@leyyo/graphdb-dgraph`   | Dgraph on dgraph-js: DQL over gRPC                                 |
| arango    | `workspaces/arango`   | `@leyyo/graphdb-arango`   | ArangoDB on arangojs: AQL                                          |
| arcade    | `workspaces/arcade`   | `@leyyo/graphdb-arcade`   | ArcadeDB on its HTTP API: SQL, Cypher, Gremlin, ...                |
| neptune   | `workspaces/neptune`  | `@leyyo/graphdb-neptune`  | AWS Neptune: openCypher over HTTPS, signed with SigV4              |
| gremlin   | `workspaces/gremlin`  | `@leyyo/graphdb-gremlin`  | any Gremlin Server (JanusGraph, TinkerGraph, Cosmos DB)            |
| migrate   | `workspaces/migrate`  | `@leyyo/graphdb-migrate`  | migrations and seeds of the connections, on `@leyyo/migrate`       |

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
