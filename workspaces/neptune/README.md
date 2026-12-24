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
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/graphdb-neptune

The AWS Neptune driver of `@leyyo/graphdb`: openCypher over Neptune's HTTPS endpoint, signed
with SigV4 when IAM authentication is on, sent through the `http-client` provider of
`@leyyo/http`. Gremlin on Neptune goes through `@leyyo/graphdb-gremlin`.

**Breaking (2026-11-16):** requests go through the provider of the `http-client` area of
`@leyyo/http`, never through `fetch` itself (the leyyo `htp.2.2` rule; graphdb-t148). The application installs
`@leyyo/http` (a peer dependency now) and one provider package, and attaches the provider once at
startup, before the graph connections open:

```ts
import { FetchProvider } from '@leyyo/http-fetch'; // or -axios, -undici, -got, -ky, -superagent

FetchProvider.create().attach();
```

Without one, `connect` fails with the `DeveloperError` `leyyo.graphdb.http.missing-provider`. The
query timeout (`queryTimeoutMs`) still bounds every request, its body included; without it the
provider's `timeoutMs` (`.client({ timeoutMs })`, `HTTP_CLIENT_TIMEOUT_MS`) applies. Only a
`maxResponseBytes` the provider was given limits an answer (graphdb-t212).

**Since 2026-12-18 (graphdb-207):** each connection sends through an `HttpClient` of `@leyyo/http`
(2.0.64 or later), named `graphdb-neptune.{connection}` in the `http_client_*` metrics. The
database is a third party (`audience: 'external'`): it gets none of the call's context (no
correlation id, `baggage`, `Request-Timeout`), and an error status comes back to the driver as it
is (`shouldReturnErrorStatus`), so the driver maps the database's own answer, never the status
alone (graphdb-t214). A plain `http://` address off loopback needs the connection's `insecure: { reason }`
(`GRAPHDB_NEPTUNE_INSECURE_REASON`), which the client takes too: the health output lists the
exception twice, for the connection (`neptune`) and for its client (`http`). The SigV4 signature
is the client's `signer`: `awsCredentials.signerOf` of `@leyyo/cloud-aws`, which reads the
credentials once per request and signs with `awsSigV4Signer` of `@leyyo/http-signers`, over the
headers as `HttpClient` sends them (`accept` and `content-type` included; graphdb-t152).

```ts
import { GRAPHDB_NEPTUNE_CONFIG, GraphdbNeptune } from '@leyyo/graphdb-neptune';

GraphdbNeptune.configure(GRAPHDB_NEPTUNE_CONFIG); // GRAPHDB_NEPTUNE_*, AWS_REGION
const kg = GraphdbNeptune.create('kg')
  .configure({
    url: 'https://kg.cluster-xyz.eu-west-1.neptune.amazonaws.com:8182',
    isIam: true,
    region: 'eu-west-1',
  })
  .attach();

await kg.execute('MATCH (p:Person {id: $id}) RETURN p.name AS name', { id: 7 });
```

A connection opens on its first call (see "When a connection opens" of `@leyyo/graphdb`); its
config is still read and checked at start. `GRAPHDB_NEPTUNE_EAGER=true` (or `eager: true`) opens
it at bootstrap, and `GRAPHDB_EAGER` wins over both. `.native` before the open throws
`leyyo.graphdb.not-open`.

`stream(query, params?)` reads the answer whole (one HTTPS answer, no cursor) and gives its rows
one by one.

Queries are openCypher with `$name` parameters; the rows are the `results` of the answer. With
`isIam` every request is signed for `neptune-db` by `awsCredentials.signerOf` of
`@leyyo/cloud-aws` (`awsSigV4Signer` of `@leyyo/http-signers`), the credentials read once per
request (graphdb-t191). They come from a `credentials` provider of the options when given; else from the
credential fields of `@leyyo/cloud-aws` (keys and session token, a profile, a role with a session
name and an external id, a web identity token file: `GRAPHDB_NEPTUNE_ACCESS_KEY_ID`,
`_PROFILE`, `_ROLE_ARN`, ...); else from the AWS SDK's default chain (environment, profile,
web identity, container and instance roles), loaded only then. Credential options that don't fit
together (half a key pair, two sources) fail at `connect` with a `DeveloperError`
`leyyo.cloud.aws.*`. `native` is a
`NeptuneClient` and throws the error classes of `@leyyo/graphdb` itself. Requests are single
HTTPS calls without a login, so there is no user, password, pool or connect timeout.

<!-- lists:start -->

**Behaviour change (2026-12-02, common-1660):** off loopback the `url` must be `https://`, in every
environment, through the transport policy of `@leyyo/core` (`transportPolicy`); before, its
scheme was not checked. SigV4 keeps the secret key, but the queries and their answers would go
plain. `http://` off loopback is refused at attach (or when the config is read) with
`leyyo.core.transport.refused` (graphdb-t188..t190). On loopback nothing changes. Only when something else protects the path (a service mesh doing mTLS, a closed
network), give the connection an exception with its reason, `insecure: { reason: 'mTLS by the
mesh' }` in the options or `GRAPHDB_NEPTUNE_INSECURE_REASON`. The reason is required in `staging` and
`production`; every exception is warned about once and listed in the health output
(`transport-exceptions`).

## Environment variables

| Key                                       | Type                 | Default    | Secret | Aliases      |
| ----------------------------------------- | -------------------- | ---------- | ------ | ------------ |
| `GRAPHDB_NEPTUNE_REGION`                  | text \| undefined    | (optional) |        | `AWS_REGION` |
| `GRAPHDB_NEPTUNE_ACCESS_KEY_ID`           | text \| undefined    | (optional) | secret |              |
| `GRAPHDB_NEPTUNE_SECRET_ACCESS_KEY`       | text \| undefined    | (optional) | secret |              |
| `GRAPHDB_NEPTUNE_SESSION_TOKEN`           | text \| undefined    | (optional) | secret |              |
| `GRAPHDB_NEPTUNE_PROFILE`                 | text \| undefined    | (optional) |        |              |
| `GRAPHDB_NEPTUNE_ROLE_ARN`                | text \| undefined    | (optional) |        |              |
| `GRAPHDB_NEPTUNE_ROLE_SESSION_NAME`       | text \| undefined    | (optional) |        |              |
| `GRAPHDB_NEPTUNE_EXTERNAL_ID`             | text \| undefined    | (optional) |        |              |
| `GRAPHDB_NEPTUNE_WEB_IDENTITY_TOKEN_FILE` | text \| undefined    | (optional) |        |              |
| `GRAPHDB_NEPTUNE_URL`                     | text                 | (required) |        |              |
| `GRAPHDB_NEPTUNE_QUERY_TIMEOUT_MS`        | integer \| undefined | (optional) |        |              |
| `GRAPHDB_NEPTUNE_IS_IAM`                  | boolean \| undefined | (optional) |        |              |
| `GRAPHDB_NEPTUNE_EAGER`                   | boolean \| undefined | (optional) |        |              |
| `GRAPHDB_NEPTUNE_INSECURE_REASON`         | text \| undefined    | (optional) |        |              |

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
