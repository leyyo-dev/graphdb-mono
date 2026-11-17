import { Alias, Config, Field, Sealed } from '@leyyo/core';
import type { NeptuneCredentialProvider } from '../client.ts';

/** The FQN of `GraphdbNeptuneConfig`, its token in `.configure(...)`. */
export const GRAPHDB_NEPTUNE_CONFIG = 'leyyo.graphdb.neptune.GraphdbNeptuneConfig';

/**
 * The options of a Neptune connection as its config carries them. Requests are single HTTPS calls
 * without a login, so there is no user, password, pool or connect timeout.
 */
export interface GraphdbNeptuneConf {
  /** The openCypher HTTPS endpoint of the cluster, e.g. `https://host:8182`. */
  readonly url: string;
  /** How long a query may run. */
  readonly queryTimeoutMs?: number | undefined;
  /** Signs every request with SigV4; the cluster has IAM authentication on. */
  readonly isIam?: boolean | undefined;
  /** The region of the cluster; required with `isIam`. */
  readonly region?: string | undefined;
}

/** The options of a Neptune connection: those of the config, and a credential provider. */
export interface GraphdbNeptuneOptions extends GraphdbNeptuneConf {
  /**
   * Where the credentials come from with `isIam`; the default chain of the AWS SDK (environment,
   * profile, web identity, container and instance roles) when missing. Never a key in the config.
   */
  readonly credentials?: NeptuneCredentialProvider | undefined;
}

/**
 * The config of a Neptune connection, `GRAPHDB_NEPTUNE_*`, read only when a connection uses it
 * (`.configure(GRAPHDB_NEPTUNE_CONFIG)`). The region falls back to the AWS SDK's `AWS_REGION`.
 */
@Config(GRAPHDB_NEPTUNE_CONFIG, { prefix: 'GRAPHDB_NEPTUNE', onDemand: true })
export class GraphdbNeptuneConfig implements GraphdbNeptuneConf {
  /** `GRAPHDB_NEPTUNE_URL`: the openCypher HTTPS endpoint. */
  @Field('leyyo.core.PlainText') @Sealed() url!: string;
  /** `GRAPHDB_NEPTUNE_QUERY_TIMEOUT_MS`: how long a query may run. */
  @Field('leyyo.core.Integer | undefined') queryTimeoutMs: number | undefined;
  /** `GRAPHDB_NEPTUNE_IS_IAM`: sign every request with SigV4. */
  @Field('boolean | undefined') @Sealed() isIam: boolean | undefined;
  /** `GRAPHDB_NEPTUNE_REGION`, or `AWS_REGION`. */
  @Field('leyyo.core.PlainText | undefined') @Alias('AWS_REGION') @Sealed() region:
    string | undefined;
}
