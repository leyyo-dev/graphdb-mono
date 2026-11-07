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
import { Database } from 'arangojs';
import type { ConfigOptions } from 'arangojs/configuration';
import { isArangoError, isNetworkError } from 'arangojs/errors';

/** Options an ArangoDB setup collects, by setup method. */
export interface ArangoSetupOptions extends GraphSetupOptions {
  readonly arango?: ConfigOptions;
}

/** The setup of `ArangoDatabase`: `.graph(...)`, `.arango(...)`, `.attach()`. */
export class ArangoSetup extends GraphSetup<ArangoDatabase, GraphOptions, ArangoSetupOptions> {
  /**
   * The config of arangojs (`loadBalancingStrategy`, `agentOptions`, `precaptureStackTraces`,
   * ...). Where `.graph(...)` sets the same thing, `.graph(...)` wins and a warning is logged at
   * attach.
   */
  arango(config: ConfigOptions): this {
    return this.set('arango', config);
  }
}

/** Error numbers of ArangoDB (`errorNum`). */
const ERROR_NUMS: Readonly<Record<number, GraphErrorClass>> = {
  11: GraphAuthenticationError, // forbidden
  18: GraphConflictError, // lock timeout
  21: GraphUnavailableError, // request timeout
  29: GraphConflictError, // deadlock
  503: GraphUnavailableError, // shutting down
  1200: GraphConflictError, // write-write conflict
  1203: GraphQueryError, // collection or view not found
  1210: GraphConstraintError, // unique constraint violated
  1228: GraphQueryError, // database not found
  1500: GraphUnavailableError, // query killed (max runtime)
};

/** HTTP statuses of a response without an error number of ArangoDB. */
const STATUSES: Readonly<Record<number, GraphErrorClass>> = {
  401: GraphAuthenticationError,
  408: GraphUnavailableError,
  502: GraphUnavailableError,
  503: GraphUnavailableError,
  504: GraphUnavailableError,
};

/**
 * An ArangoDB database through arangojs:
 * `ArangoDatabase.create('social').graph({ url, database: 'social', user, password }).attach()`.
 * Queries are AQL with `@name` parameters (`@@name` for a collection); the rows are the items of
 * the cursor. arangojs opens no connection of its own, so `connectTimeoutMs` is not used.
 */
export class ArangoDatabase extends GraphDatabase<Database> {
  protected readonly pingQuery: string = 'RETURN 1';
  private readonly _config: ConfigOptions;
  private readonly _queryTimeoutMs: number | undefined;

  /** The setup of an ArangoDB database. */
  static create(name?: string): ArangoSetup {
    return new ArangoSetup(name, (o, n) => new ArangoDatabase(n, o));
  }

  protected constructor(name: string | undefined, options: Readonly<ArangoSetupOptions>) {
    super('arango', name);
    // attach() checks that .graph(...) was called.
    const graph = options.graph ?? { url: '' };
    this._queryTimeoutMs = graph.queryTimeoutMs;
    this._config = this._configOf(graph, options.arango ?? {});
  }

  protected async open(): Promise<Database> {
    const db = new Database(this._config);
    try {
      await db.version();
    } catch (e) {
      db.close();
      throw e;
    }
    return db;
  }

  protected shut(native: Database): Promise<void> {
    native.close();
    return Promise.resolve();
  }

  protected async run<R>(native: Database, query: string, params?: GraphParams): Promise<R[]> {
    const cursor = await native.query<R>(
      query,
      { ...params },
      this._queryTimeoutMs === undefined ? {} : { timeout: this._queryTimeoutMs },
    );
    return cursor.all();
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (isArangoError(e)) {
      return (
        ERROR_NUMS[e.errorNum] ??
        (e.errorNum >= 1501 && e.errorNum <= 1599 ? GraphQueryError : undefined) ??
        STATUSES[e.code ?? 0]
      );
    }
    if (isNetworkError(e)) {
      const status = 'code' in e && typeof e.code === 'number' ? e.code : undefined;
      return status === undefined ? GraphUnavailableError : STATUSES[status];
    }
    return undefined;
  }

  /** The arangojs config: `.arango(...)` with the options of `.graph(...)` over it. */
  private _configOf(graph: GraphOptions, own: ConfigOptions): ConfigOptions {
    const leyyo: ConfigOptions = {
      url: graph.url,
      ...(graph.database === undefined ? {} : { databaseName: graph.database }),
      ...(graph.user === undefined
        ? {}
        : { auth: { username: graph.user, password: graph.password ?? '' } }),
      ...(graph.pool?.max === undefined ? {} : { poolSize: graph.pool.max }),
    };
    const overridden = Object.keys(leyyo).filter(
      (k) => own[k as keyof ConfigOptions] !== undefined,
    );
    if (overridden.length > 0) {
      logger.named(this).warn('Options of .arango(...) are overridden by .graph(...)', {
        database: this.name,
        options: overridden,
      });
    }
    return { ...own, ...leyyo };
  }
}
