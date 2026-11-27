import { DeveloperError } from '@leyyo/core';
import type gremlinJs from 'gremlin';

/** The default export of gremlin. */
type GremlinModule = typeof gremlinJs;

/**
 * gremlin, loaded on its first use (when a connection opens): an application whose
 * connection never opens never loads it.
 */
export interface GremlinLibrary {
  /** Loads the library once; concurrent calls share one load. */
  load(): Promise<GremlinModule>;
  /**
   * The loaded library, for the code that runs on an open connection.
   * @throws {DeveloperError} `leyyo.graphdb.not-open` before a connection opened.
   */
  readonly module: GremlinModule;
}

class GremlinLibraryImpl implements GremlinLibrary {
  private _loading: Promise<GremlinModule> | undefined;
  private _module: GremlinModule | undefined;

  load(): Promise<GremlinModule> {
    this._loading ??= import('gremlin').then((m) => {
      this._module = m.default;
      return m.default;
    });
    return this._loading;
  }

  get module(): GremlinModule {
    if (this._module === undefined) {
      throw new DeveloperError(
        'leyyo.graphdb.not-open',
        'gremlin is loaded when a connection opens',
        {
          hint: 'The driver loads gremlin when its connection opens (on its first call, or at bootstrap for an eager one); nothing runs on the library before that.',
          fix: 'Await connect() of the connection, or make a call on it, before the code that needs the library.',
        },
      );
    }
    return this._module;
  }
}

/** gremlin, loaded on its first use. */
export const gremlinLibrary: GremlinLibrary = new GremlinLibraryImpl();
