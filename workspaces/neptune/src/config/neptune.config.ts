import {
  Config,
  Field,
  Sealed,
  TransportInsecureConfig,
  type TransportInsecure,
} from '@leyyo/core';
import { awsCredentials, type AwsCredentialsOptions } from '@leyyo/cloud-aws';
import type { GraphdbOpenOptions } from '@leyyo/graphdb';
import type { NeptuneCredentialProvider } from '../client.ts';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `GraphdbNeptuneConfig`, its token in `.configure(...)`. */
export const GRAPHDB_NEPTUNE_CONFIG = FQN.of('GraphdbNeptuneConfig');

/**
 * The options of a Neptune connection as its config carries them: the region and the credentials
 * of `@leyyo/cloud-aws` (keys, profile, role, web identity; the default chain of the AWS SDK without
 * them), used with `isIam`. Requests are single HTTPS calls without a login, so there is no user,
 * password, pool or connect timeout.
 */
export interface GraphdbNeptuneConf extends AwsCredentialsOptions, GraphdbOpenOptions {
  /** The openCypher HTTPS endpoint of the cluster, e.g. `https://host:8182`. */
  readonly url: string;
  /** How long a query may run. */
  readonly queryTimeoutMs?: number | undefined;
  /** Signs every request with SigV4; the cluster has IAM authentication on. */
  readonly isIam?: boolean | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback the `url`
   * must be `https://` unless the connection has `insecure: { reason }`. The reason is required in
   * `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/** The options of a Neptune connection: those of the config, and a credential provider. */
export interface GraphdbNeptuneOptions extends GraphdbNeptuneConf {
  /**
   * A provider of the credentials with `isIam`; it wins over the credential options. Without it,
   * the credential options give them (`awsCredentials.providerOf`), the default chain of the AWS
   * SDK (environment, profile, web identity, container and instance roles) when they name none.
   */
  readonly credentials?: NeptuneCredentialProvider | undefined;
}

/**
 * The config of a Neptune connection, `GRAPHDB_NEPTUNE_*`, read only when a connection uses it
 * (`.configure(GRAPHDB_NEPTUNE_CONFIG)`). The credential fields come from `@leyyo/cloud-aws`
 * (`GRAPHDB_NEPTUNE_REGION` or `AWS_REGION`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY`,
 * `_SESSION_TOKEN`, `_PROFILE`, `_ROLE_ARN`, `_ROLE_SESSION_NAME`, `_EXTERNAL_ID`,
 * `_WEB_IDENTITY_TOKEN_FILE`); the region is required with `isIam`.
 */
@Config(GRAPHDB_NEPTUNE_CONFIG, { prefix: 'GRAPHDB_NEPTUNE', onDemand: true })
export class GraphdbNeptuneConfig
  extends awsCredentials.fieldsOf(Object)
  implements GraphdbNeptuneConf
{
  /** `GRAPHDB_NEPTUNE_URL`: the openCypher HTTPS endpoint. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  url!: string;
  /** `GRAPHDB_NEPTUNE_QUERY_TIMEOUT_MS`: how long a query may run. */
  @Field('leyyo.core.Integer | undefined')
  queryTimeoutMs: number | undefined;
  /** `GRAPHDB_NEPTUNE_IS_IAM`: sign every request with SigV4. */
  @Field('boolean | undefined')
  @Sealed()
  isIam: boolean | undefined;
  /**
   * `GRAPHDB_NEPTUNE_EAGER`: the connection opens at start; off when missing (it opens on its first
   * call). `GRAPHDB_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `GRAPHDB_NEPTUNE_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
