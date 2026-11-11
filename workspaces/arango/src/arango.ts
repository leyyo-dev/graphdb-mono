import { logger, type HookSet } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphdbBase,
  GraphQueryError,
  GraphdbSetup,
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
import { isArangoError, isNetworkError } from 'arangojs/errors';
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

/** The timeout option of a query, when the options give one. */
const queryTimeoutOf = (ms: number | undefined): { timeout?: number } =>
  ms === undefined ? {} : { timeout: ms };

/**
 * An ArangoDB database through arangojs:
 * `GraphdbArango.create().configure(GRAPHDB_ARANGO_CONFIG).attach()` reads `GRAPHDB_ARANGO_*`,
 * `.configure({ url, database: 'social', user, password })` takes the options.
 * Queries are AQL with `@name` parameters (`@@name` for a collection); the rows are the items of
 * the cursor. arangojs opens no connection of its own, so `connectTimeoutMs` is not used.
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
    const cursor = await native.query<R>(
      query,
      { ...params },
      queryTimeoutOf(this.resolved().queryTimeoutMs),
    );
    return cursor.all();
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
    const timeout = queryTimeoutOf(this.resolved().queryTimeoutMs);
    return {
      run: <R>(query: string, params?: GraphParams): Promise<R[]> =>
        trx.step(async () => (await native.query<R>(query, { ...params }, timeout)).all()),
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
    if (isNetworkError(e)) {
      const status = 'code' in e && typeof e.code === 'number' ? e.code : undefined;
      return status === undefined ? GraphUnavailableError : STATUSES[status];
    }
    return undefined;
  }

  /** The arangojs config: `.arango(...)` with the options of `.graph(...)` over it. */
  private _configOf(graph: GraphdbServerOptions, own: ConfigOptions): ConfigOptions {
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
      logger.named(this).warn('Options of .native(...) are overridden by the options', {
        database: this.name,
        options: overridden,
      });
    }
    return { ...own, ...leyyo };
  }
}
