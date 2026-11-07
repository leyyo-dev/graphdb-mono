import { logger } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabase,
  GraphQueryError,
  GraphSetup,
  GraphUnavailableError,
  type GraphErrorClass,
  type GraphOptions,
  type GraphParams,
  type GraphSetupOptions,
} from '@leyyo/graphdb';
import neo4j from 'neo4j-driver';
import type { Config, Driver } from 'neo4j-driver';

/** Options a Neo4j setup collects, by setup method. */
export interface Neo4jSetupOptions extends GraphSetupOptions {
  readonly neo4j?: Config;
}

/**
 * The setup of `Neo4jDatabase`, and of every database on neo4j-driver (Memgraph): `.graph(...)`,
 * `.neo4j(...)`, `.attach()`.
 */
export class Neo4jSetup<D extends Neo4jDatabase = Neo4jDatabase> extends GraphSetup<
  D,
  GraphOptions,
  Neo4jSetupOptions
> {
  /**
   * The config of neo4j-driver (`encrypted`, `trust`, `logging`, ...). Where `.graph(...)` sets the
   * same thing, `.graph(...)` wins and a warning is logged at attach.
   */
  neo4j(config: Config): this {
    return this.set('neo4j', config);
  }
}

/** Error codes of the driver itself, for a server it cannot reach or lost. */
const DRIVER_CODES: Readonly<Record<string, GraphErrorClass>> = {
  ServiceUnavailable: GraphUnavailableError,
  SessionExpired: GraphUnavailableError,
};

/** Codes of the server that win over the rules of their prefix. */
const CODES: Readonly<Record<string, GraphErrorClass>> = {
  'Neo.ClientError.Schema.ConstraintValidationFailed': GraphConstraintError,
  'Neo.ClientError.Transaction.TransactionTimedOut': GraphUnavailableError,
  'Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration': GraphUnavailableError,
  'Neo.ClientError.Security.Unauthorized': GraphAuthenticationError,
  'Neo.ClientError.Security.CredentialsExpired': GraphAuthenticationError,
  'Neo.ClientError.Security.TokenExpired': GraphAuthenticationError,
  'Neo.ClientError.Security.AuthenticationRateLimit': GraphAuthenticationError,
  'Neo.ClientError.Database.DatabaseNotFound': GraphQueryError,
};

/** Prefixes of the codes of the server: `Neo.<classification>.<category>.`. */
const PREFIXES: readonly (readonly [string, GraphErrorClass])[] = [
  ['Neo.TransientError.Transaction.', GraphConflictError],
  ['Neo.TransientError.', GraphUnavailableError],
  ['Neo.ClientError.Statement.', GraphQueryError],
  ['Neo.ClientError.Procedure.', GraphQueryError],
  ['Neo.ClientError.Schema.', GraphQueryError],
];

/**
 * A Neo4j database through neo4j-driver:
 * `Neo4jDatabase.create('main').graph({ url: 'neo4j://db:7687', user, password }).attach()`.
 * Queries are Cypher with `$name` parameters, each run as an auto-commit query; every row is a
 * record as an object. The driver
 * keeps no idle timeout, so `pool.idleTimeoutMs` is not used.
 */
export class Neo4jDatabase extends GraphDatabase<Driver> {
  protected readonly pingQuery: string = 'RETURN 1';
  private readonly _url: string;
  private readonly _auth: { user?: string; password?: string };
  private readonly _database: string | undefined;
  private readonly _queryTimeoutMs: number | undefined;
  private readonly _config: Config;

  /** The setup of a Neo4j database. */
  static create(name?: string): Neo4jSetup {
    return new Neo4jSetup(name, (o, n) => new Neo4jDatabase(n, o.graph, o.neo4j));
  }

  /** Takes the options of the setup; a driver on the same protocol passes its own `tech`. */
  protected constructor(
    name: string | undefined,
    graph: GraphOptions | undefined,
    config: Config | undefined,
    tech = 'neo4j',
  ) {
    super(tech, name);
    // attach() checks that .graph(...) was called.
    const options = graph ?? { url: '' };
    this._url = options.url;
    this._auth = {
      ...(options.user === undefined ? {} : { user: options.user }),
      ...(options.password === undefined ? {} : { password: options.password }),
    };
    this._database = options.database;
    this._queryTimeoutMs = options.queryTimeoutMs;
    this._config = this._configOf(options, config ?? {});
  }

  protected async open(): Promise<Driver> {
    const { user, password } = this._auth;
    const auth = user === undefined ? undefined : neo4j.auth.basic(user, password ?? '');
    const driver = neo4j.driver(this._url, auth, this._config);
    try {
      await driver.verifyConnectivity(
        this._database === undefined ? {} : { database: this._database },
      );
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
    // An auto-commit query: schema changes and `CALL { ... } IN TRANSACTIONS` need one.
    const session = native.session({
      defaultAccessMode: neo4j.session.WRITE,
      ...(this._database === undefined ? {} : { database: this._database }),
    });
    try {
      const result = await session.run(
        query,
        params ?? {},
        this._queryTimeoutMs === undefined ? undefined : { timeout: this._queryTimeoutMs },
      );
      return result.records.map((r) => r.toObject() as R);
    } finally {
      await session.close();
    }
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
   * The driver config: `.neo4j(...)` with the options of `.graph(...)` over it. Integers come back
   * as numbers unless `.neo4j(...)` says otherwise.
   */
  private _configOf(options: GraphOptions, own: Config): Config {
    const leyyo: Config = {
      ...(options.pool?.max === undefined ? {} : { maxConnectionPoolSize: options.pool.max }),
      ...(options.connectTimeoutMs === undefined
        ? {}
        : { connectionTimeout: options.connectTimeoutMs }),
    };
    const overridden = Object.keys(leyyo).filter((k) => own[k as keyof Config] !== undefined);
    if (overridden.length > 0) {
      logger.named(this).warn('Options of the driver config are overridden by .graph(...)', {
        database: this.name,
        options: overridden,
      });
    }
    // Config is a class in neo4j-driver's types; its fields are plain values.
    return Object.assign({ disableLosslessIntegers: true }, own, leyyo);
  }
}
