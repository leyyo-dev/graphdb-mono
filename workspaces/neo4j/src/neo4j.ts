import type { HookSet } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphdbBase,
  GraphQueryError,
  GraphdbSetup,
  GraphQuotaError,
  GraphTimeoutError,
  GraphUnavailableError,
  type GraphErrorClass,
  type GraphNativeTransaction,
  type GraphdbServerOptions,
  type GraphdbSettings,
  type GraphParams,
  type GraphdbHook,
} from '@leyyo/graphdb';
import neo4j from 'neo4j-driver';
import type { Config, Driver } from 'neo4j-driver';
import { GraphdbNeo4jConfig, type GraphdbNeo4jOptions } from './config/neo4j.config.ts';

/**
 * The setup of `GraphdbNeo4j` (and of a driver on its protocol): `.configure(...)`, `.native(...)`
 * with the config of neo4j-driver (`encrypted`, `trust`, `logging`, ...; the pool and the connect
 * timeout of the options win), `.attach()`.
 */
export class GraphdbNeo4jSetup<D extends GraphdbNeo4j = GraphdbNeo4j> extends GraphdbSetup<
  D,
  GraphdbNeo4jOptions,
  GraphdbNeo4jOptions,
  Config
> {}

/** Error codes of the driver itself, for a server it cannot reach or lost. */
const DRIVER_CODES: Readonly<Record<string, GraphErrorClass>> = {
  ServiceUnavailable: GraphUnavailableError,
  SessionExpired: GraphUnavailableError,
};

/** Codes of the server that win over the rules of their prefix. */
const CODES: Readonly<Record<string, GraphErrorClass>> = {
  'Neo.ClientError.Schema.ConstraintValidationFailed': GraphConstraintError,
  'Neo.ClientError.Transaction.TransactionTimedOut': GraphTimeoutError,
  'Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration': GraphTimeoutError,
  'Neo.TransientError.General.DatabaseUnavailable': GraphUnavailableError,
  'Neo.ClientError.Security.Unauthorized': GraphAuthenticationError,
  'Neo.ClientError.Security.CredentialsExpired': GraphAuthenticationError,
  'Neo.ClientError.Security.TokenExpired': GraphAuthenticationError,
  'Neo.ClientError.Security.AuthenticationRateLimit': GraphAuthenticationError,
  'Neo.ClientError.Database.DatabaseNotFound': GraphQueryError,
  // A limit of the server's resources stopped the query: throttling, a 429 (2026-11-15).
  'Neo.TransientError.General.MemoryPoolOutOfMemoryError': GraphQuotaError,
  'Neo.TransientError.General.OutOfMemoryError': GraphQuotaError,
  'Neo.TransientError.Request.ResourceExhaustion': GraphQuotaError,
};

/**
 * Prefixes of the codes of the server: `Neo.<classification>.<category>.`. Another transient error
 * of one query is `GraphTimeoutError` (out of memory and resources exhausted are
 * `GraphQuotaError` in `CODES`), never unavailable: only a lost connection or a database that is
 * down marks the connection down.
 */
const PREFIXES: readonly (readonly [string, GraphErrorClass])[] = [
  ['Neo.TransientError.Transaction.', GraphConflictError],
  ['Neo.TransientError.', GraphTimeoutError],
  ['Neo.ClientError.Security.', GraphAuthenticationError],
  ['Neo.ClientError.Statement.', GraphQueryError],
  ['Neo.ClientError.Procedure.', GraphQueryError],
  ['Neo.ClientError.Schema.', GraphQueryError],
];

/**
 * A Neo4j database through neo4j-driver:
 * `GraphdbNeo4j.create('main').configure({ url: 'neo4j://db:7687', user, password }).attach()`.
 * Queries are Cypher with `$name` parameters, each run as an auto-commit query; every row is a
 * record as an object. The driver
 * keeps no idle timeout, so `pool.idleTimeoutMs` is not used.
 */
export class GraphdbNeo4j extends GraphdbBase<Driver, GraphdbNeo4jOptions> {
  protected readonly pingQuery: string = 'RETURN 1';
  private readonly _library: Config;

  /** The setup of a Neo4j database. */
  static create(name?: string): GraphdbNeo4jSetup {
    return new GraphdbNeo4jSetup(
      name,
      (settings, n, library, hooks) => new GraphdbNeo4j('neo4j', n, settings, library, hooks),
      GraphdbNeo4jConfig,
    );
  }

  /** Takes the options of the setup; a driver on the same protocol passes its own `tech`. */
  protected constructor(
    tech: string,
    name: string,
    settings: GraphdbSettings<GraphdbNeo4jOptions, GraphdbNeo4jOptions>,
    library: Config | undefined,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super(tech, name, settings, library, hooks);
    this._library = library ?? {};
  }

  protected async open(): Promise<Driver> {
    const options = this.resolved();
    const { url, user, password, database } = options;
    const auth = user === undefined ? undefined : neo4j.auth.basic(user, password ?? '');
    const driver = neo4j.driver(url, auth, this._configOf(options, this._library));
    try {
      await driver.verifyConnectivity(database === undefined ? {} : { database });
    } catch (e) {
      await driver.close().catch(() => undefined);
      throw e;
    }
    return driver;
  }

  protected async shut(native: Driver): Promise<void> {
    await native.close();
  }

  protected async run<R>(native: Driver, query: string, params?: GraphParams): Promise<R[]> {
    const { database } = this.resolved();
    const queryTimeoutMs = this.queryTimeoutOf(this.resolved());
    // An auto-commit query: schema changes and `CALL { ... } IN TRANSACTIONS` need one.
    const session = native.session({
      defaultAccessMode: neo4j.session.WRITE,
      ...(database === undefined ? {} : { database }),
    });
    try {
      const result = await session.run(
        query,
        this._paramsOf(params),
        queryTimeoutMs === undefined ? undefined : { timeout: queryTimeoutMs },
      );
      return result.records.map((r) => r.toObject() as R);
    } finally {
      await session.close();
    }
  }

  /** A transaction of a session of its own, closed when it is committed or rolled back. */
  protected override async begin(native: Driver): Promise<GraphNativeTransaction> {
    const { database } = this.resolved();
    const queryTimeoutMs = this.queryTimeoutOf(this.resolved());
    const session = native.session({
      defaultAccessMode: neo4j.session.WRITE,
      ...(database === undefined ? {} : { database }),
    });
    let tx;
    try {
      tx = await session.beginTransaction(
        queryTimeoutMs === undefined ? undefined : { timeout: queryTimeoutMs },
      );
    } catch (e) {
      await session.close();
      throw e;
    }
    const open = tx;
    return {
      run: async <R>(query: string, params?: GraphParams): Promise<R[]> =>
        (await open.run(query, this._paramsOf(params))).records.map((r) => r.toObject() as R),
      commit: async () => {
        try {
          await open.commit();
        } finally {
          await session.close();
        }
      },
      rollback: async () => {
        try {
          if (open.isOpen()) {
            await open.rollback();
          }
        } finally {
          await session.close();
        }
      },
    };
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    const code = this.codeOf(e);
    if (code === undefined) {
      return undefined;
    }
    return (
      DRIVER_CODES[code] ?? CODES[code] ?? PREFIXES.find(([prefix]) => code.startsWith(prefix))?.[1]
    );
  }

  /** The `code` of an error of neo4j-driver: a code of the server or of the driver. */
  protected codeOf(e: unknown): string | undefined {
    if (typeof e !== 'object' || e === null || !('code' in e)) {
      return undefined;
    }
    return typeof e.code === 'string' ? e.code : undefined;
  }

  /**
   * The parameters as Bolt needs them: a JS number is sent as a Float, which `LIMIT $n`, `SKIP $n`,
   * `range(...)` and integer properties refuse, so every safe integer becomes an Integer of
   * neo4j-driver, in arrays and plain objects too. Other numbers stay Floats.
   */
  private _paramsOf(params: GraphParams | undefined): Record<string, unknown> {
    return params === undefined ? {} : (this._valueOf(params) as Record<string, unknown>);
  }

  /** One parameter value with its safe integers turned into Integers. */
  private _valueOf(value: unknown): unknown {
    if (typeof value === 'number') {
      return Number.isSafeInteger(value) ? neo4j.int(value) : value;
    }
    if (Array.isArray(value)) {
      return value.map((v) => this._valueOf(v));
    }
    if (typeof value === 'object' && value !== null) {
      const proto: unknown = Object.getPrototypeOf(value);
      if (proto === Object.prototype || proto === null) {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this._valueOf(v)]));
      }
    }
    return value;
  }

  /**
   * The driver config: `.native(...)` with the options over it. Integers come back
   * as numbers unless `.native(...)` says otherwise.
   */
  private _configOf(options: GraphdbServerOptions, own: Config): Config {
    const leyyo: Config = {
      ...(options.pool?.max === undefined ? {} : { maxConnectionPoolSize: options.pool.max }),
      ...(options.connectTimeoutMs === undefined
        ? {}
        : { connectionTimeout: options.connectTimeoutMs }),
    };
    this.warnOverridden(own, leyyo);
    // Config is a class in neo4j-driver's types; its fields are plain values.
    return Object.assign({ disableLosslessIntegers: true }, own, leyyo);
  }
}
