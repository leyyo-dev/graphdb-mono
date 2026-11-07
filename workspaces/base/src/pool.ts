import { DeveloperError } from '@leyyo/core';
import type { GraphDatabase } from './database.ts';

/**
 * A class of graph connections, abstract ones included. Only its prototype and name are needed, so
 * classes with a protected constructor (every driver) fit too.
 */
export interface GraphDatabaseClass<D extends GraphDatabase> {
  /** The prototype every connection of the class has. */
  readonly prototype: D;
  /** The class name, for messages. */
  readonly name: string;
}

/** The graph connections of the process, by name. */
export interface GraphPool {
  /**
   * The connection of the name (`default` when none is given).
   * @throws {DeveloperError} `leyyo.graphdb.not-found` when there is none.
   */
  get(name?: string): GraphDatabase;
  /**
   * The connection of the name, typed by its class (`default` when no name is given).
   * @throws {DeveloperError} `leyyo.graphdb.not-found` when there is none, `leyyo.graphdb.wrong-class`
   * when it is of another class.
   */
  get<D extends GraphDatabase>(cls: GraphDatabaseClass<D>, name?: string): D;
  /** The connection of the name, or `undefined`. */
  find(name?: string): GraphDatabase | undefined;
  /** Every connection, in the order they were attached. */
  list(): GraphDatabase[];
  /** Only for tests: forgets every connection and setup without closing them. */
  $testReset(): void;
}

/** The pool with the methods the package uses itself; not exported from the package. */
export class GraphPoolImpl implements GraphPool {
  private readonly _databases = new Map<string, GraphDatabase>();
  private readonly _pending = new Set<object>();

  /** The connection of the name. */
  get(name?: string): GraphDatabase;
  /** The connection of the name, typed by its class. */
  get<D extends GraphDatabase>(cls: GraphDatabaseClass<D>, name?: string): D;
  get<D extends GraphDatabase>(
    clsOrName?: string | GraphDatabaseClass<D>,
    name?: string,
  ): GraphDatabase | D {
    const cls = typeof clsOrName === 'string' ? undefined : clsOrName;
    const given = (typeof clsOrName === 'string' ? clsOrName : name) ?? 'default';
    const found = this._databases.get(given);
    if (found === undefined) {
      throw new DeveloperError('leyyo.graphdb.not-found', 'No graph connection of this name', {
        name: given,
      });
    }
    if (cls !== undefined && !Object.prototype.isPrototypeOf.call(cls.prototype, found)) {
      throw new DeveloperError(
        'leyyo.graphdb.wrong-class',
        'The graph connection of this name is of another class',
        { name: given, expected: cls.name, actual: found.constructor.name },
      );
    }
    return found;
  }

  find(name = 'default'): GraphDatabase | undefined {
    return this._databases.get(name);
  }

  list(): GraphDatabase[] {
    return [...this._databases.values()];
  }

  $testReset(): void {
    this._databases.clear();
    this._pending.clear();
  }

  /** Remembers a setup until it is attached. */
  track(setup: object): void {
    this._pending.add(setup);
  }

  /**
   * Adds an attached connection.
   * @throws {DeveloperError} `leyyo.graphdb.duplicate-name`.
   */
  add(setup: object, database: GraphDatabase): void {
    this._pending.delete(setup);
    if (this._databases.has(database.name)) {
      throw new DeveloperError(
        'leyyo.graphdb.duplicate-name',
        'A graph connection of this name is already attached',
        { name: database.name },
      );
    }
    this._databases.set(database.name, database);
  }

  /**
   * Stops the start when a setup was created and never attached.
   * @throws {DeveloperError} `leyyo.graphdb.not-attached`.
   */
  verify(): void {
    if (this._pending.size > 0) {
      throw new DeveloperError(
        'leyyo.graphdb.not-attached',
        'A graph setup was created but never attached',
        { count: this._pending.size },
      );
    }
  }
}

/** The graph connections of the process: `graphs.get('reports')`. */
export const graphs: GraphPool = new GraphPoolImpl();
