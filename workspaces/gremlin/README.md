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

                                          ░██░██
                                          ░██
 ░████████░██░████░███████ ░█████████████ ░██░██░████████
░██    ░██░███   ░██    ░██░██   ░██   ░██░██░██░██    ░██
░██    ░██░██    ░█████████░██   ░██   ░██░██░██░██    ░██
░██   ░███░██    ░██       ░██   ░██   ░██░██░██░██    ░██
 ░█████░██░██     ░███████ ░██   ░██   ░██░██░██░██    ░██
       ░██
 ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database
🟩 gremlin
🟩 tinkerpop

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphdb-gremlin

The Gremlin driver of `@leyyo/graphdb`, on `gremlin`: any database behind a Gremlin Server
(JanusGraph, TinkerGraph, Cosmos DB, Neptune). Applications import `gremlin` from here and never
install it themselves.

```ts
import { GRAPHDB_GREMLIN_CONFIG, GraphdbGremlin } from '@leyyo/graphdb-gremlin';

GraphdbGremlin.configure(GRAPHDB_GREMLIN_CONFIG); // GRAPHDB_GREMLIN_*
const kg = GraphdbGremlin.create('kg')
  .configure({ url: 'wss://db:8182/gremlin', user, password, traversalSource: 'g' }) // SASL with a user
  .native({ mimeType: 'application/vnd.graphbinary-v1.0' }) // gremlin's Client options
  .attach();

await kg.execute("g.V().has('person', 'id', id).values('name')", { id: 7 });
```

`execute` submits a Gremlin script with its parameters as bindings; the rows are the items of the
result set as gremlin gives them (a `Map` for `valueMap()` and `project()`). `native` is gremlin's
`Client`; bytecode traversals use `gremlin.driver.DriverRemoteConnection` of their own, and
`kg.mapError(e)` turns their errors into the error classes of `@leyyo/graphdb`. The client has one
WebSocket connection, so `pool` and `connectTimeoutMs` are not used. Neptune's IAM signing of the
WebSocket handshake is not there yet (`docs/todo.md`).

`transaction(work)` runs the work in a session of its own (a second `Client` with a session id):
its scripts share one transaction of the graph, ended with `g.tx().commit()` or
`g.tx().rollback()`, and the session is closed. It needs a graph with transactions (JanusGraph,
Neptune, TinkerTransactionGraph); on one without (the plain TinkerGraph, asked once per connection
with `graph.features().graph().supportsTransactions()`) it refuses with
`leyyo.graphdb.no-transactions`. A network failure of that question fails the transaction and is
asked again next time; only an answer is kept.

<!-- lists:start -->

## Environment variables

| Key                                    | Type                 | Default    | Secret | Aliases |
| -------------------------------------- | -------------------- | ---------- | ------ | ------- |
| `GRAPHDB_GREMLIN_URL`                  | text                 | (required) |        |         |
| `GRAPHDB_GREMLIN_DATABASE`             | text \| undefined    | (optional) |        |         |
| `GRAPHDB_GREMLIN_USER`                 | text \| undefined    | (optional) |        |         |
| `GRAPHDB_GREMLIN_PASSWORD`             | text \| undefined    | (optional) | secret |         |
| `GRAPHDB_GREMLIN_POOL_MAX`             | integer \| undefined | (optional) |        |         |
| `GRAPHDB_GREMLIN_POOL_IDLE_TIMEOUT_MS` | integer \| undefined | (optional) |        |         |
| `GRAPHDB_GREMLIN_CONNECT_TIMEOUT_MS`   | integer \| undefined | (optional) |        |         |
| `GRAPHDB_GREMLIN_QUERY_TIMEOUT_MS`     | integer \| undefined | (optional) |        |         |
| `GRAPHDB_GREMLIN_TRAVERSAL_SOURCE`     | text \| undefined    | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The package defines no developer error codes.

## Literals

The package defines no literals.

<!-- lists:end -->
