import { attachGuard, DeveloperError } from '@leyyo/core';
import type { GraphDatabase } from './database.ts';
import { graphs, type GraphPoolImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const databasePool = graphs as GraphPoolImpl;

/** The pool of connections; the driver's defaults when missing. */
export interface GraphPoolOptions {
  /** The most connections open at once. */
  readonly max?: number;
  /** How long an unused connection stays open. */
  readonly idleTimeoutMs?: number;
}

/** The options of `.graph(...)`, the same for every driver; each driver narrows what it needs. */
export interface GraphOptions {
  /**
   * Where the server is, in the driver's scheme: `neo4j://`, `bolt://`, `http(s)://`, `ws(s)://`,
   * `dgraph://`. Credentials never go into the URL; they are `user` and `password`.
   */
  readonly url: string;
  /** The database on the server (Neo4j, ArangoDB, ArcadeDB); the server's default when missing. */
  readonly database?: string;
  /** The user. */
  readonly user?: string;
  /** The password. */
  readonly password?: string;
  /** The pool of connections. */
  readonly pool?: GraphPoolOptions;
  /** How long opening a connection may take. */
  readonly connectTimeoutMs?: number;
  /** How long a query may run. */
  readonly queryTimeoutMs?: number;
}

/** Options a setup collects, by setup method; a driver adds its own method's. */
export interface GraphSetupOptions<C extends GraphOptions = GraphOptions> {
  /** The options of `.graph(...)`. */
  readonly graph?: C;
}

/** Creates the connection from the collected options; a driver passes a closure over its constructor. */
export type GraphFactory<D extends GraphDatabase, O extends object> = (
  options: Readonly<O>,
  name: string | undefined,
) => D;

/**
 * The setup of a graph connection: `.graph(...)`, the driver's own method, `.attach()`. Each method
 * is called at most once; a setup is attached once, and one never attached stops the start.
 */
export class GraphSetup<
  D extends GraphDatabase,
  C extends GraphOptions = GraphOptions,
  O extends GraphSetupOptions<C> = GraphSetupOptions<C>,
> {
  private readonly _name: string | undefined;
  private readonly _create: GraphFactory<D, O>;
  private readonly _options: Partial<O> = {};
  private _isUsed = false;

  /** Takes the name given to `create` and how the connection is made. */
  constructor(name: string | undefined, create: GraphFactory<D, O>) {
    this._name = name;
    this._create = create;
    databasePool.track(this);
  }

  /**
   * The Leyyo options: where the server is and how to log in, the same for every driver.
   * @throws {DeveloperError} `leyyo.graphdb.repeated-option`, `leyyo.graphdb.attached`.
   */
  graph(options: C): this {
    return this.set('graph', options);
  }

  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package` (`attachGuard`), `leyyo.graphdb.missing-options` without
   * `.graph(...)`, `leyyo.graphdb.attached`, `leyyo.graphdb.duplicate-name` and the checks of the
   * connection.
   */
  attach(): D {
    this._assertOpen();
    attachGuard.check({
      kind: 'graph connection',
      name: this._name ?? 'default',
      owner: '@leyyo/graphdb',
    });
    if (this.isGraphRequired && this._options.graph === undefined) {
      throw new DeveloperError(
        'leyyo.graphdb.missing-options',
        'A graph setup needs .graph(...) before .attach()',
        { name: this._name ?? 'default', method: 'graph' },
      );
    }
    this._isUsed = true;
    const database = this._create(this._options as O, this._name);
    databasePool.add(this, database);
    return database;
  }

  /** Whether `.attach()` needs `.graph(...)`; a database without a server says no. */
  protected readonly isGraphRequired: boolean = true;

  /**
   * Stores the options of one setup method.
   * @throws {DeveloperError} `leyyo.graphdb.repeated-option`, `leyyo.graphdb.attached`.
   */
  protected set<K extends keyof O>(key: K, value: O[K]): this {
    this._assertOpen();
    if (Object.hasOwn(this._options, key)) {
      throw new DeveloperError(
        'leyyo.graphdb.repeated-option',
        `.${String(key)}() can be called once on a graph setup`,
        { method: String(key) },
      );
    }
    this._options[key] = value;
    return this;
  }

  private _assertOpen(): void {
    if (this._isUsed) {
      throw new DeveloperError(
        'leyyo.graphdb.attached',
        'This graph setup is already attached; create a new one',
      );
    }
  }
}
