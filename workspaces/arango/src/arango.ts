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
  type GraphTransactionOptions,
  type GraphdbServerOptions,
  type GraphParams,
  type GraphdbSettings,
  type GraphdbHook,
} from '@leyyo/graphdb';
import { Database } from 'arangojs';
import type { ConfigOptions } from 'arangojs/configuration';
import { isArangoError, isNetworkError, ResponseTimeoutError } from 'arangojs/errors';
import { GraphdbArangoConfig, type GraphdbArangoOptions } from './config/arango.config.ts';

/**
 * The setup of `GraphdbArango`: `.configure(...)`, `.native(...)` with the config of arangojs
 * (`loadBalancingStrategy`, `agentOptions`, ...; where the options set the same thing, they win),
 * `.attach()`.
 */
export class GraphdbArangoSetup extends GraphdbSetup<
  GraphdbArango,
  GraphdbArangoOptions,
  GraphdbArangoOptions,
  ConfigOptions
> {}

/** Error numbers of ArangoDB (`errorNum`). */
const ERROR_NUMS: Readonly<Record<number, GraphErrorClass>> = {
  11: GraphAuthenticationError, // forbidden
  18: GraphConflictError, // lock timeout
  21: GraphTimeoutError, // request timeout
  29: GraphConflictError, // deadlock
  503: GraphUnavailableError, // shutting down
  1200: GraphConflictError, // write-write conflict
  1203: GraphQueryError, // collection or view not found
  1210: GraphConstraintError, // unique constraint violated
  1228: GraphQueryError, // database not found
  1500: GraphTimeoutError, // query killed (max runtime)
};

/** HTTP statuses of a response without an error number of ArangoDB. */
const STATUSES: Readonly<Record<number, GraphErrorClass>> = {
  401: GraphAuthenticationError,
  403: GraphAuthenticationError,
  408: GraphTimeoutError,
  429: GraphQuotaError,
  502: GraphUnavailableError,
  503: GraphUnavailableError,
  504: GraphTimeoutError,
};

/**
 * An ArangoDB database through arangojs:
 * `GraphdbArango.create().configure(GRAPHDB_ARANGO_CONFIG).attach()` reads `GRAPHDB_ARANGO_*`,
 * `.configure({ url, database: 'social', user, password })` takes the options.
 * Queries are AQL with `@name` parameters (`@@name` for a collection); the rows are the items of
 * the cursor. arangojs opens no connection of its own, so `connectTimeoutMs` is not used.
 * Integers beyond 2^53 lose digits: arangojs parses answers with `Response.json()` and has no
 * parse hook; store them as strings or return `TO_STRING(...)` from the query.
 */
export class GraphdbArango extends GraphdbBase<Database, GraphdbArangoOptions> {
  protected readonly pingQuery: string = 'RETURN 1';
  private readonly _library: ConfigOptions;

  /** The setup of an ArangoDB database. */
  static create(name?: string): GraphdbArangoSetup {
    return new GraphdbArangoSetup(
      name,
      (settings, n, library, hooks) => new GraphdbArango(n, settings, library, hooks),
      GraphdbArangoConfig,
    );
  }

  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbArangoOptions, GraphdbArangoOptions>,
    library: ConfigOptions | undefined,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super('arango', name, settings, library, hooks);
    this._library = library ?? {};
  }

  protected async open(): Promise<Database> {
    const db = new Database(this._configOf(this.resolved(), this._library));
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
    const cursor = await native.query<R>(query, { ...params }, this._queryOptions());
    return cursor.all();
  }

  /**
   * The limits of a query: ArangoDB kills it after `queryTimeoutMs` itself (`maxRuntime`, in whole
   * seconds; error 1500), and arangojs waits that long and a grace for the answer (`timeout`), so
   * a query is never left running on the server after the client gave up on it.
   */
  private _queryOptions(): { timeout?: number; maxRuntime?: number } {
    const queryTimeoutMs = this.queryTimeoutOf(this.resolved());
    return queryTimeoutMs === undefined
      ? {}
      : {
          maxRuntime: Math.ceil(queryTimeoutMs / 1000),
          timeout: this.clientTimeoutOf(Math.ceil(queryTimeoutMs / 1000) * 1000),
        };
  }

  /**
   * A stream transaction: ArangoDB locks the collections it writes when it begins, so they are
   * given (`transaction(work, { write: ['orders'] })`); others are read implicitly.
   */
  protected override async begin(
    native: Database,
    options: GraphTransactionOptions,
  ): Promise<GraphNativeTransaction> {
    const trx = await native.beginTransaction(
      { write: [...(options.write ?? [])], read: [...(options.read ?? [])] },
      { allowImplicit: true },
    );
    const queryOptions = this._queryOptions();
    return {
      run: <R>(query: string, params?: GraphParams): Promise<R[]> =>
        trx.step(async () => (await native.query<R>(query, { ...params }, queryOptions)).all()),
      commit: async () => {
        await trx.commit();
      },
      rollback: async () => {
        await trx.abort();
      },
    };
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (isArangoError(e)) {
      return (
        ERROR_NUMS[e.errorNum] ??
        (e.errorNum >= 1501 && e.errorNum <= 1599 ? GraphQueryError : undefined) ??
        STATUSES[e.code ?? 0]
      );
    }
    if (e instanceof ResponseTimeoutError) {
      // The timeout of one query (queryTimeoutMs), not a broken connection.
      return GraphTimeoutError;
    }
    if (isNetworkError(e)) {
      const status = 'code' in e && typeof e.code === 'number' ? e.code : undefined;
      return status === undefined ? GraphUnavailableError : STATUSES[status];
    }
    return undefined;
  }

  /** The arangojs config: `.native(...)` with the options over it. */
  private _configOf(graph: GraphdbServerOptions, own: ConfigOptions): ConfigOptions {
    const leyyo: ConfigOptions = {
      url: graph.url,
      ...(graph.database === undefined ? {} : { databaseName: graph.database }),
      ...(graph.user === undefined
        ? {}
        : { auth: { username: graph.user, password: graph.password ?? '' } }),
      ...(graph.pool?.max === undefined ? {} : { poolSize: graph.pool.max }),
    };
    this.warnOverridden(own, leyyo);
    // Every other request (the version of the open, begin, commit, abort, the next batch of a
    // cursor) waits at most the query ceiling and its grace, unless `.native(...)` says otherwise.
    const queryTimeoutMs = this.queryTimeoutOf(graph);
    const ceiling =
      own.timeout !== undefined || queryTimeoutMs === undefined
        ? {}
        : { timeout: this.clientTimeoutOf(queryTimeoutMs) };
    return { ...ceiling, ...own, ...leyyo };
  }
}
