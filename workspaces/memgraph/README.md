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

                                                                             ░██
                                                                             ░██
░█████████████  ░███████ ░█████████████  ░████████░██░████░██████  ░████████ ░████████
░██   ░██   ░██░██    ░██░██   ░██   ░██░██    ░██░███         ░██ ░██    ░██░██    ░██
░██   ░██   ░██░█████████░██   ░██   ░██░██    ░██░██     ░███████ ░██    ░██░██    ░██
░██   ░██   ░██░██       ░██   ░██   ░██░██   ░███░██    ░██   ░██ ░███   ░██░██    ░██
░██   ░██   ░██ ░███████ ░██   ░██   ░██ ░█████░██░██     ░█████░██░██░█████ ░██    ░██
                                               ░██                 ░██
                                         ░███████                  ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database
🟩 memgraph
🟩 cypher

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphdb-memgraph

The Memgraph driver of `@leyyo/graphdb`. Memgraph speaks Bolt and Cypher, so this package builds
on `@leyyo/graphdb-neo4j` and its `neo4j-driver` (a peer dependency): one copy of the library in
the process.

```ts
import { MemgraphDatabase } from '@leyyo/graphdb-memgraph';

const main = MemgraphDatabase.create().graph({ url: 'bolt://db:7687' }).attach();

await main.execute('CREATE CONSTRAINT ON (p:Person) ASSERT p.id IS UNIQUE');
await main.execute('CREATE (:Person {id: $id, name: $name})', { id: 7, name: 'Ada' });
```

`MemgraphDatabase` is a `Neo4jDatabase` of its own `tech`: the same options, `.neo4j(...)` for the
driver config, auto-commit queries (Memgraph allows schema changes only there) and Memgraph's
errors, which it tells apart by their messages.
