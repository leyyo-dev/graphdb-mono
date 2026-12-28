import { Config, Field, Sealed, Secret, TransportInsecureConfig } from '@leyyo/core';
import type { GraphdbServerOptions } from '@leyyo/graphdb';
import type { ArcadeLanguage } from '../arcade-language.ts';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `GraphdbArcadeConfig`, its token in `.configure(...)`. */
export const GRAPHDB_ARCADE_CONFIG = FQN.of('GraphdbArcadeConfig');

/**
 * The options of an ArcadeDB connection: the server's (`http://host:2480`; the database is
 * required, the pool and the connect timeout are not used), and the language of `execute`.
 */
export interface GraphdbArcadeOptions extends GraphdbServerOptions {
  /** The database on the server. */
  readonly database: string;
  /** The language of `execute`; `sql` when missing. */
  readonly language?: ArcadeLanguage | undefined;
}

/**
 * The config of an ArcadeDB connection, `GRAPHDB_ARCADE_*`, read only when a connection uses it
 * (`.configure(GRAPHDB_ARCADE_CONFIG)`). ArcadeDB has no client library, so there are no aliases.
 * It holds only what ArcadeDB uses: requests are single HTTP calls, so there is no pool and no
 * connect timeout, and the database is required.
 */
@Config(GRAPHDB_ARCADE_CONFIG, { prefix: 'GRAPHDB_ARCADE', onDemand: true })
export class GraphdbArcadeConfig implements GraphdbArcadeOptions {
  /** `GRAPHDB_ARCADE_URL`: `http://host:2480`. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  url!: string;
  /** `GRAPHDB_ARCADE_DATABASE`: the database on the server. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  database!: string;
  /** `GRAPHDB_ARCADE_USER`: the user. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  user: string | undefined;
  /** `GRAPHDB_ARCADE_PASSWORD`: the password. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** `GRAPHDB_ARCADE_QUERY_TIMEOUT_MS`: how long a query may run. */
  @Field('leyyo.core.Integer | undefined')
  queryTimeoutMs: number | undefined;
  /** `GRAPHDB_ARCADE_LANGUAGE`: the language of `execute`; `sql` when missing. */
  @Field('leyyo.graphdb.arcade.ArcadeLanguage | undefined')
  language: ArcadeLanguage | undefined;
  /**
   * `GRAPHDB_ARCADE_EAGER`: the connection opens at start; off when missing (it opens on its first
   * call). `GRAPHDB_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `GRAPHDB_ARCADE_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
