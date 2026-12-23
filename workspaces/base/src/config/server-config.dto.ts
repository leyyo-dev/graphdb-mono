import { Field, Sealed, Secret, TransportInsecureConfig } from '@leyyo/core';
import type { GraphdbPoolOptions, GraphdbServerOptions } from '../server.ts';

/** The pool part of a driver's config (`<PREFIX>_POOL_MAX`, `_POOL_IDLE_TIMEOUT_MS`). */
export class GraphdbPoolConfig implements GraphdbPoolOptions {
  /** The most connections open at once. */
  @Field('leyyo.core.Integer | undefined')
  max: number | undefined;
  /** How long an unused connection stays open. */
  @Field('leyyo.core.Integer | undefined')
  idleTimeoutMs: number | undefined;
}

/**
 * The fields of a graph server's config, `<PREFIX>_URL`, `_DATABASE`, `_USER`, `_PASSWORD`,
 * `_POOL_*`, `_CONNECT_TIMEOUT_MS`, `_QUERY_TIMEOUT_MS`, `_STREAM_BATCH_ROWS`, `_STREAM_IDLE_TIMEOUT_MS`, `_EAGER`, `_INSECURE_REASON`. A driver's config class extends it under
 * its own `@Config`.
 */
export class GraphdbServerConfig implements GraphdbServerOptions {
  /** Where the server is, in the driver's scheme. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  url!: string;
  /** The database on the server; the server's default when missing. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  database: string | undefined;
  /** The user. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  user: string | undefined;
  /** The password. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** The pool of connections. */
  @Field(GraphdbPoolConfig)
  pool!: GraphdbPoolConfig;
  /** How long opening a connection may take. */
  @Field('leyyo.core.Integer | undefined')
  connectTimeoutMs: number | undefined;
  /** How long a query may run. */
  @Field('leyyo.core.Integer | undefined')
  queryTimeoutMs: number | undefined;
  /**
   * `<PREFIX>_STREAM_BATCH_ROWS`: how many rows a stream reads from the server at a time; 1000 when
   * missing, `0` leaves it to the library.
   */
  @Field('leyyo.core.Integer | undefined')
  streamBatchRows: number | undefined;
  /**
   * `<PREFIX>_STREAM_IDLE_TIMEOUT_MS`: how long a stream waits for its reader to take the next
   * row; 60000 when missing, `0` turns it off.
   */
  @Field('leyyo.core.Integer | undefined')
  streamIdleTimeoutMs: number | undefined;
  /**
   * `<PREFIX>_EAGER`: the connection opens at start; off when missing (it opens on its first
   * call). `GRAPHDB_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /**
   * `<PREFIX>_INSECURE_REASON`: the exception from the transport policy of `@leyyo/core`, with its
   * reason (common-1660).
   */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
