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
import { GRAPHDB_NEPTUNE_CONFIG, GraphdbNeptune } from '@leyyo/graphdb-neptune';

GraphdbNeptune.create().configure(GRAPHDB_NEPTUNE_CONFIG).attach(); // GRAPHDB_NEPTUNE_*, AWS_REGION
const kg = GraphdbNeptune.create('kg')
  .configure({
    url: 'https://kg.cluster-xyz.eu-west-1.neptune.amazonaws.com:8182',
    isIam: true,
    region: 'eu-west-1',
  })
  .attach();

await kg.execute('MATCH (p:Person {id: $id}) RETURN p.name AS name', { id: 7 });
```

Queries are openCypher with `$name` parameters; the rows are the `results` of the answer. With
`isIam` every request is signed for `neptune-db`, with the credentials of the AWS SDK's default
chain (environment, profile, web identity, container and instance roles), loaded only then; a
provider of its own goes to the options (`credentials`), never keys in the config, which has no
field for it (`GraphdbNeptuneConf`). `native` is a
`NeptuneClient` and throws the error classes of `@leyyo/graphdb` itself. Requests are single
HTTPS calls without a login, so there is no user, password, pool or connect timeout.

<!-- lists:start -->

## Environment variables

| Key                                | Type                 | Default    | Secret | Aliases      |
| ---------------------------------- | -------------------- | ---------- | ------ | ------------ |
| `GRAPHDB_NEPTUNE_URL`              | text                 | (required) |        |              |
| `GRAPHDB_NEPTUNE_QUERY_TIMEOUT_MS` | integer \| undefined | (optional) |        |              |
| `GRAPHDB_NEPTUNE_IS_IAM`           | boolean \| undefined | (optional) |        |              |
| `GRAPHDB_NEPTUNE_REGION`           | text \| undefined    | (optional) |        | `AWS_REGION` |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                                   | Message                                        |
| -------------------------------------- | ---------------------------------------------- |
| `leyyo.graphdb.neptune.missing-region` | Neptune with IAM authentication needs a region |

## Literals

The package defines no literals.

<!-- lists:end -->
