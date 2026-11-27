import type { GraphdbOpenOptions } from './base.ts';

/** The pool of connections; the driver's defaults when missing. */
export interface GraphdbPoolOptions {
  /** The most connections open at once. */
  readonly max?: number | undefined;
  /** How long an unused connection stays open. */
  readonly idleTimeoutMs?: number | undefined;
}

/**
 * The options of a graph server, the same for every driver that has one; each driver's options
 * extend them and narrow what it needs.
 */
export interface GraphdbServerOptions extends GraphdbOpenOptions {
  /**
   * Where the server is, in the driver's scheme: `neo4j://`, `bolt://`, `http(s)://`, `ws(s)://`,
   * `dgraph://`. Credentials never go into the URL; they are `user` and `password`.
   */
  readonly url: string;
  /** The database on the server (Neo4j, ArangoDB, ArcadeDB); the server's default when missing. */
  readonly database?: string | undefined;
  /** The user. */
  readonly user?: string | undefined;
  /** The password. */
  readonly password?: string | undefined;
  /** The pool of connections. */
  readonly pool?: GraphdbPoolOptions | undefined;
  /** How long opening a connection may take. */
  readonly connectTimeoutMs?: number | undefined;
  /**
   * How long a query may run, in milliseconds; `GRAPHDB_DEFAULT_QUERY_TIMEOUT_MS` (5 minutes)
   * when missing, `0` turns it off.
   */
  readonly queryTimeoutMs?: number | undefined;
}
