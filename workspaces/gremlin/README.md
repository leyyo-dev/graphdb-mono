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
import { GremlinDatabase } from '@leyyo/graphdb-gremlin';

const kg = GremlinDatabase.create('kg')
  .graph({ url: 'wss://db:8182/gremlin', user, password }) // plain-text SASL with a user
  .gremlin({ traversalSource: 'g', mimeType: 'application/vnd.graphbinary-v1.0' })
  .attach();

await kg.execute("g.V().has('person', 'id', id).values('name')", { id: 7 });
```

`execute` submits a Gremlin script with its parameters as bindings; the rows are the items of the
result set as gremlin gives them (a `Map` for `valueMap()` and `project()`). `native` is gremlin's
`Client`; bytecode traversals use `gremlin.driver.DriverRemoteConnection` of their own, and
`kg.mapError(e)` turns their errors into the error classes of `@leyyo/graphdb`. The client has one
WebSocket connection, so `pool` and `connectTimeoutMs` are not used. Neptune's IAM signing of the
WebSocket handshake is not there yet (`docs/todo.md`).
