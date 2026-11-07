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

       ░██                                     ░██
       ░██                                     ░██
 ░████████ ░████████░██░████░██████  ░████████ ░████████
░██    ░██░██    ░██░███         ░██ ░██    ░██░██    ░██
░██    ░██░██    ░██░██     ░███████ ░██    ░██░██    ░██
░██   ░███░██   ░███░██    ░██   ░██ ░███   ░██░██    ░██
 ░█████░██ ░█████░██░██     ░█████░██░██░█████ ░██    ░██
                 ░██                 ░██
           ░███████                  ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database
🟩 dgraph
🟩 dql

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphdb-dgraph

The Dgraph driver of `@leyyo/graphdb`, on `dgraph-js` (gRPC). Applications import `dgraph` from
here and never install it themselves.

```ts
import { DgraphDatabase, dgraph } from '@leyyo/graphdb-dgraph';

const kg = DgraphDatabase.create('kg')
  .graph({ url: 'dgraph://db:9080', user, password }) // user and password log in with ACLs
  .dgraph({ sslmode: 'verify-ca' }) // the options of dgraph-js's connection string
  .attach();

const { rows } = await kg.execute('query q($name: string) { q(func: eq(name, $name)) { uid } }', {
  name: 'Ada',
});
// rows[0] is the answer: { q: [{ uid: '0x1' }] }
```

`execute` runs a read-only DQL query; its parameters are declared in the query and sent as
strings (the `$` is added when missing), and its one row is the JSON of the answer. Mutations,
upserts and schema changes go through `native`, dgraph-js's `DgraphClient`
(`kg.native.newTxn().doRequest(...)`, `kg.native.alter(...)`); `kg.mapError(e)` turns their
errors into the error classes of `@leyyo/graphdb`, a `@unique` violation into
`GraphConstraintError`. The connections are gRPC's own, so `pool` and `connectTimeoutMs` are not
used.
