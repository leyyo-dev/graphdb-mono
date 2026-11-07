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
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphdb

The graph database base of the Leyyo platform for Node.js. A driver (`@leyyo/graphdb-neo4j`,
`@leyyo/graphdb-arango`, ...) creates a named connection; this package gives every connection the
same setup, the same `execute` and the same errors, and puts them into the lifecycle and DI.

```ts
import { Injectable } from '@leyyo/core';
import { InjectGraph, type GraphDatabase } from '@leyyo/graphdb';
import { ArangoDatabase } from '@leyyo/graphdb-arango';

ArangoDatabase.create('social')
  .graph({ url: 'http://db:8529', database: 'social', user, password }) // the same for every driver
  .arango({ loadBalancingStrategy: 'ROUND_ROBIN' }) // the library's own options
  .attach(); // opens at bootstrap, closes at shutdown

@Injectable()
class FriendService {
  @InjectGraph('social') accessor db!: GraphDatabase;
  @InjectGraph(ArangoDatabase, 'social') accessor arango!: ArangoDatabase; // typed `native`

  async friends(id: string): Promise<unknown[]> {
    const { rows } = await this.db.execute('FOR v IN 1..1 OUTBOUND @id GRAPH "social" RETURN v', {
      id,
    });
    return rows;
  }
}
```

| Member                                          | What it does                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------- |
| `execute(query, params?)`                       | one query in the database's own language, named parameters; `{ rows }` |
| `ping()`                                        | a trivial query, the health check                                      |
| `native`                                        | the library's client, for everything else                              |
| `mapError(e, op?)`                              | turns an error of `native` into the classes below                      |
| `graphs.get(name?)`, `graphs.get(Class, name?)` | the connection of a name, typed by its class                           |

Errors: `GraphUnavailableError` and `GraphAuthenticationError` (503), `GraphConstraintError` and
`GraphConflictError` (409), `GraphQueryError` and `GraphDatabaseError` for anything else. The
original error is the cause.

## Health and metrics

When the application has imported `@leyyo/app-infra`, `GraphHost` gives every connection a
non-critical health check, `graphdb-<name>` (`ping()`), and `graphdbMetrics` measures the
operations on the metrics endpoint:

| Metric                               | Labels                       |
| ------------------------------------ | ---------------------------- |
| `graphdb_operations_total`           | `connection`, `op`, `result` |
| `graphdb_operation_duration_seconds` | `connection`, `op`           |

`op` is `connect`, `execute` or `ping` (the health check, kept apart from `execute`); `result` is
`ok`, `conflict` (`GraphConflictError` or `GraphConstraintError`) or `error`. They are measured in
the base, so every driver has them. The labels never hold the query, its parameters, node ids or
graph labels. Without `@leyyo/app-infra` nothing is measured.

## Testing

`@leyyo/graphdb/testing` has `MemoryGraphDatabase` (for tests of code that uses a graph database)
and `graphSuite`, the tests every driver passes; the memory graph passes them too.

```ts
import { MemoryGraphDatabase } from '@leyyo/graphdb/testing';

const social = MemoryGraphDatabase.create('social').attach(); // no .graph(...): no server
await social.connect(); // or GraphHost at bootstrap

const graph = social.native; // a MemoryGraph
graph.addUnique('Person', 'email');
const ada = graph.addNode('Person', { name: 'Ada', email: 'ada@example.com' });
const bob = graph.addNode(['Person', 'Admin'], { name: 'Bob' });
graph.addEdge('KNOWS', ada.id, bob.id, { since: 2020 });

graph.findNodes({ label: 'Person', where: { name: 'Ada' } });
graph.neighbors(ada.id, { type: 'KNOWS', direction: 'out' }); // 'out', 'in' or 'both'
graph.traverse(ada.id, { maxDepth: 3 }); // nearest first, each node once
graph.shortestPath(ada.id, bob.id); // the nodes of the path, or undefined
```

What the memory graph covers: nodes with labels and properties, edges with a type and properties
(add, find, update, remove; removing a node removes its edges), unique constraints of a label and
a property (`GraphConstraintError`), neighbors, traversals to a depth and shortest paths over
edge types and directions. Properties are matched by deep equality; every node and edge it gives
is a copy. It runs **no query language**: `execute` refuses every query with a `DeveloperError`
(`leyyo.graphdb.memory.no-query`), so code under test that runs Cypher, AQL or Gremlin needs the
real database (the URLs in `CONTRIBUTING.md`). No transactions, indexes other than unique ones,
or persistence: the graph lives as long as the connection object.
