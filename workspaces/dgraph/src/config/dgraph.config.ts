import { Config, Field, Sealed, Secret } from '@leyyo/core';
import { GraphdbServerConfig, type GraphdbServerOptions } from '@leyyo/graphdb';
import type { DgraphSslMode } from '../dgraph-ssl-mode.ts';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `GraphdbDgraphConfig`, its token in `.configure(...)`. */
export const GRAPHDB_DGRAPH_CONFIG = FQN.of('GraphdbDgraphConfig');

/**
 * The options of a Dgraph connection: the server's (`dgraph://host:9080`; the pool and the connect
 * timeout are gRPC's own and not used), and the connection options of dgraph-js.
 */
export interface GraphdbDgraphOptions extends GraphdbServerOptions {
  /**
   * `disable`, `require` (TLS, any certificate: `unverified`, refused off loopback without
   * `insecure`) or `verify-ca`; when missing, `verify-ca` off loopback and `disable` on loopback.
   */
  readonly sslmode?: DgraphSslMode | undefined;
  /** An API key of Dgraph Cloud. */
  readonly apiKey?: string | undefined;
  /** A bearer token. */
  readonly bearerToken?: string | undefined;
}

/**
 * The config of a Dgraph connection, `GRAPHDB_DGRAPH_*`, read only when a connection uses it
 * (`.configure(GRAPHDB_DGRAPH_CONFIG)`). dgraph-js reads no environment variable of its own, so there
 * are no aliases.
 */
@Config(GRAPHDB_DGRAPH_CONFIG, { prefix: 'GRAPHDB_DGRAPH', onDemand: true })
export class GraphdbDgraphConfig extends GraphdbServerConfig implements GraphdbDgraphOptions {
  /** `GRAPHDB_DGRAPH_SSLMODE`: `disable`, `require` or `verify-ca`; `verify-ca` off loopback when missing. */
  @Field('leyyo.graphdb.dgraph.DgraphSslMode | undefined')
  @Sealed()
  sslmode: DgraphSslMode | undefined;
  /** `GRAPHDB_DGRAPH_API_KEY`: an API key of Dgraph Cloud. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  apiKey: string | undefined;
  /** `GRAPHDB_DGRAPH_BEARER_TOKEN`: a bearer token. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  bearerToken: string | undefined;
}
