import { DeveloperError, type HookTransport, type HookAddOptions, testResets } from '@leyyo/core';
import { GRAPHDB_DEFAULT_NAME, type GraphdbBase } from './base.ts';
import { graphdbHooks, type GraphdbHook } from './hooks.ts';

/**
 * A class of graph connections, abstract ones included. Only its prototype and name are needed, so
 * classes with a protected constructor (every driver) fit too.
 */
export interface GraphdbBaseClass<D extends GraphdbBase> {
  /** The prototype every connection of the class has. */
  readonly prototype: D;
  /** The class name, for messages. */
  readonly name: string;
}

/** The graph connections of the process, by name. */
export interface GraphPool {
  /**
   * The connection of the name (`main` when none is given).
   * @throws {DeveloperError} `leyyo.graphdb.not-found` when there is none.
   */
  get(name?: string): GraphdbBase;
  /**
   * The connection of the name, typed by its class (`main` when no name is given).
   * @throws {DeveloperError} `leyyo.graphdb.not-found` when there is none, `leyyo.graphdb.wrong-class`
   * when it is of another class.
   */
  get<D extends GraphdbBase>(cls: GraphdbBaseClass<D>, name?: string): D;
  /** The connection of the name, or `undefined`. */
  find(name?: string): GraphdbBase | undefined;
  /** Every connection, in the order they were attached. */
  list(): GraphdbBase[];
  /**
   * Attaches a hook that is told when a connection opens and closes (`docs/hooks.md` of
   * leyyo/common-mono): a `GraphdbHook`, or a transport that sends its events on `graphdb.opened`
   * and `graphdb.closed`, for every connection that has no hooks of its own (`.hook(...)` of its
   * setup); with `options.override` also for those, and their own hooks are skipped then.
   * `options.digestKey` digests the secrets of the options; without it they are left out. Only the
   * application attaches.
   * @throws {DeveloperError} `leyyo.core.pool.attach-in-construction`,
   * `leyyo.core.pool.attach-from-package`.
   */
  hook(hookOrTransport: GraphdbHook | HookTransport, options?: HookAddOptions): void;
  /** Only for tests: forgets every connection, setup and hook without closing them. */
  $testReset(): void;
  /**
   * Members only leyyo packages use.
   * @internal
   */
  readonly $leyyo: GraphPoolLeyyo;
}

/**
 * The members of `GraphPool` only leyyo packages use: its `$leyyo` view.
 * @internal
 */
interface GraphPoolLeyyo {
  /** Remembers a setup until it is attached. */
  track(setup: object): void;

  /** Forgets a setup that was built outside the pool (`GraphdbSetup.$leyyo.build()`). */
  untrack(setup: object): void;

  /**
   * Adds an attached connection.
   * @throws {DeveloperError} `leyyo.graphdb.duplicate-name`.
   */
  add(setup: object, database: GraphdbBase): void;

  /**
   * Attaches every setup left without `.attach()`, in the order they were created; the host calls
   * it before it opens the connections.
   */
  verify(): void;
}

/** The pool with the methods the package uses itself; not exported from the package. */
class GraphPoolImpl implements GraphPool {
  private _view: GraphPoolLeyyo | undefined;

  /**
   * Members only leyyo packages use.
   * @internal
   */
  get $leyyo(): GraphPoolLeyyo {
    this._view ??= {
      track: (setup) => {
        this._track(setup);
      },
      untrack: (setup) => {
        this._untrack(setup);
      },
      add: (setup, database) => {
        this._add(setup, database);
      },
      verify: () => {
        this._verify();
      },
    };
    return this._view;
  }

  private readonly _databases = new Map<string, GraphdbBase>();
  private readonly _pending = new Set<object>();

  /** The connection of the name. */
  get(name?: string): GraphdbBase;
  /** The connection of the name, typed by its class. */
  get<D extends GraphdbBase>(cls: GraphdbBaseClass<D>, name?: string): D;
  get<D extends GraphdbBase>(
    clsOrName?: string | GraphdbBaseClass<D>,
    name?: string,
  ): GraphdbBase | D {
    const cls = typeof clsOrName === 'string' ? undefined : clsOrName;
    const given = (typeof clsOrName === 'string' ? clsOrName : name) ?? GRAPHDB_DEFAULT_NAME;
    const found = this._databases.get(given);
    if (found === undefined) {
      throw new DeveloperError('leyyo.graphdb.not-found', 'No graph connection of this name', {
        name: given,
        hint: 'graphs.get(name) and @InjectGraph(name) find only connections whose setup was created with that name; main is the one without a name.',
        fix: `Create the setup with this name, e.g. GraphdbNeo4j.named('${given}').configure({ ... }), or ask for the name a setup was given.`,
      });
    }
    if (cls !== undefined && !Object.prototype.isPrototypeOf.call(cls.prototype, found)) {
      throw new DeveloperError(
        'leyyo.graphdb.wrong-class',
        'The graph connection of this name is of another class',
        {
          name: given,
          expected: cls.name,
          actual: found.constructor.name,
          hint: `The connection ${given} was created by ${found.constructor.name}; the class asked for types native, so it must be the driver's own class or a base of it.`,
          fix: `Ask with its class, graphs.get(${found.constructor.name}, '${given}') or @InjectGraph(${found.constructor.name}, '${given}'), or with the name alone for a GraphdbBase.`,
        },
      );
    }
    return found;
  }

  find(name = GRAPHDB_DEFAULT_NAME): GraphdbBase | undefined {
    return this._databases.get(name);
  }

  list(): GraphdbBase[] {
    return [...this._databases.values()];
  }

  hook(hookOrTransport: GraphdbHook | HookTransport, options?: HookAddOptions): void {
    graphdbHooks.add(hookOrTransport, options);
  }

  $testReset(): void {
    this._databases.clear();
    this._pending.clear();
    graphdbHooks.$testReset();
  }

  /** Remembers a setup until it is attached. */
  private _track(setup: object): void {
    this._pending.add(setup);
  }

  /** Forgets a setup that was built outside the pool (`GraphdbSetup.$leyyo.build()`). */
  private _untrack(setup: object): void {
    this._pending.delete(setup);
  }

  /**
   * Adds an attached connection.
   * @throws {DeveloperError} `leyyo.graphdb.duplicate-name`.
   */
  private _add(setup: object, database: GraphdbBase): void {
    this._pending.delete(setup);
    if (this._databases.has(database.name)) {
      throw new DeveloperError(
        'leyyo.graphdb.duplicate-name',
        'A graph connection of this name is already attached',
        {
          name: database.name,
          hint: 'A name finds one connection (graphs.get(name), @InjectGraph, config keys <PREFIX>_<NAME>_*); two setups of one name would hide each other.',
          fix: "Give each setup its own name: GraphdbNeo4j.named('reports').configure({ ... }); a second setup of main needs a name too.",
        },
      );
    }
    this._databases.set(database.name, database);
  }

  /**
   * Attaches every setup left without `.attach()`, in the order they were created; the host calls
   * it before it opens the connections.
   */
  private _verify(): void {
    for (const setup of [...this._pending]) {
      (setup as { attach(): unknown }).attach();
    }
  }
}

/** The graph connections of the process: `graphs.get('reports')`. */
export const graphs: GraphPool = new GraphPoolImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.graphdb.graphs', () => {
  graphs.$testReset();
});
