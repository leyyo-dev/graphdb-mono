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
import { Neo4jDatabase } from '@leyyo/graphdb-neo4j';

const main = Neo4jDatabase.create()
  .graph({ url: 'neo4j://db:7687', user, password, database: 'neo4j', pool: { max: 50 } })
  .neo4j({ encrypted: 'ENCRYPTION_ON' }) // the driver's own config
  .attach();

await main.execute('MATCH (p:Person {id: $id}) SET p.name = $name', { id: 7, name: 'Ada' });
```

Queries are Cypher with `$name` parameters, each run as an auto-commit query in a write session,
so schema changes and `CALL { ... } IN TRANSACTIONS` work too. A row is a record as an object;
integers come back as numbers (`.neo4j({ disableLosslessIntegers: false })` keeps neo4j's
`Integer`). `native` is the driver; transactions go through its sessions, and
`main.mapError(e)` turns their errors into the error classes of `@leyyo/graphdb`. The driver has
no idle timeout, so `pool.idleTimeoutMs` is not used.
