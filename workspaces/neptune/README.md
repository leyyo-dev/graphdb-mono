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
░████████  ░███████ ░████████░████████░██    ░██░████████  ░███████
░██    ░██░██    ░██░██    ░██  ░██   ░██    ░██░██    ░██░██    ░██
░██    ░██░█████████░██    ░██  ░██   ░██    ░██░██    ░██░█████████
░██    ░██░██       ░███   ░██  ░██   ░██   ░███░██    ░██░██
░██    ░██ ░███████ ░██░█████    ░████ ░█████░██░██    ░██ ░███████
                    ░██
                    ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database
🟩 neptune
🟩 aws
🟩 opencypher

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphdb-neptune

The AWS Neptune driver of `@leyyo/graphdb`: openCypher over Neptune's HTTPS endpoint, signed
with SigV4 when IAM authentication is on. Gremlin on Neptune goes through
`@leyyo/graphdb-gremlin`.

```ts
import { NeptuneDatabase } from '@leyyo/graphdb-neptune';

const kg = NeptuneDatabase.create('kg')
  .graph({ url: 'https://kg.cluster-xyz.eu-west-1.neptune.amazonaws.com:8182' })
  .neptune({ isIam: true, region: 'eu-west-1' })
  .attach();

await kg.execute('MATCH (p:Person {id: $id}) RETURN p.name AS name', { id: 7 });
```

Queries are openCypher with `$name` parameters; the rows are the `results` of the answer. With
`isIam` every request is signed for `neptune-db`, with the credentials of the AWS SDK's default
chain (environment, profile, web identity, container and instance roles), loaded only then; a
provider of its own goes to `.neptune({ credentials })`, never keys in the config. `native` is a
`NeptuneClient` and throws the error classes of `@leyyo/graphdb` itself. Requests are single
HTTPS calls without a login, so `pool`, `connectTimeoutMs`, `user` and `password` are not used.
