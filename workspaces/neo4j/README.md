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

                                 ░████  ░██
                                ░██ ██
░████████  ░███████  ░███████  ░██  ██  ░██
░██    ░██░██    ░██░██    ░██░██   ██  ░██
░██    ░██░█████████░██    ░██░█████████░██
░██    ░██░██       ░██    ░██     ░██  ░██
░██    ░██ ░███████  ░███████      ░██  ░██
                                        ░██
                                      ░███
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database
🟩 neo4j
🟩 cypher

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphdb-neo4j

The Neo4j driver of `@leyyo/graphdb`, on `neo4j-driver`. Applications import `neo4j` from here
and never install it themselves.

```ts
import { GRAPHDB_NEO4J_CONFIG, GraphdbNeo4j } from '@leyyo/graphdb-neo4j';

const main = GraphdbNeo4j.create().configure(GRAPHDB_NEO4J_CONFIG).attach(); // GRAPHDB_NEO4J_*
const social = GraphdbNeo4j.create('social')
  .configure({ url: 'neo4j://db:7687', user, password, database: 'social', pool: { max: 50 } })
  .native({ encrypted: 'ENCRYPTION_ON' }) // the driver's own config
  .attach();

await main.execute('MATCH (p:Person {id: $id}) SET p.name = $name', { id: 7, name: 'Ada' });
```

Queries are Cypher with `$name` parameters, each run as an auto-commit query in a write session,
so schema changes and `CALL { ... } IN TRANSACTIONS` work too. A row is a record as an object;
integers come back as numbers (`.native({ disableLosslessIntegers: false })` keeps neo4j's
`Integer`). A parameter that is a safe integer goes out as an `Integer`, in arrays and plain
objects too, so `LIMIT $limit` and integer properties work; other numbers go out as `Float`. `native` is the driver; transactions go through its sessions, and
`main.mapError(e)` turns their errors into the error classes of `@leyyo/graphdb`. The driver has
no idle timeout, so `pool.idleTimeoutMs` is not used.

<!-- lists:start -->

## Environment variables

| Key                                  | Type                 | Default    | Secret | Aliases |
| ------------------------------------ | -------------------- | ---------- | ------ | ------- |
| `GRAPHDB_NEO4J_URL`                  | text                 | (required) |        |         |
| `GRAPHDB_NEO4J_DATABASE`             | text \| undefined    | (optional) |        |         |
| `GRAPHDB_NEO4J_USER`                 | text \| undefined    | (optional) |        |         |
| `GRAPHDB_NEO4J_PASSWORD`             | text \| undefined    | (optional) | secret |         |
| `GRAPHDB_NEO4J_POOL_MAX`             | integer \| undefined | (optional) |        |         |
| `GRAPHDB_NEO4J_POOL_IDLE_TIMEOUT_MS` | integer \| undefined | (optional) |        |         |
| `GRAPHDB_NEO4J_CONNECT_TIMEOUT_MS`   | integer \| undefined | (optional) |        |         |
| `GRAPHDB_NEO4J_QUERY_TIMEOUT_MS`     | integer \| undefined | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The package defines no developer error codes.

## Literals

The package defines no literals.

<!-- lists:end -->
