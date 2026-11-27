import { DeveloperError } from '@leyyo/core';
import type dgraphJs from 'dgraph-js';

/** The default export of dgraph-js. */
type DgraphModule = typeof dgraphJs;

/**
 * dgraph-js, loaded on its first use (when a connection opens): an application whose
 * connection never opens never loads it.
 */
export interface DgraphLibrary {
  /** Loads the library once; concurrent calls share one load. */
  load(): Promise<DgraphModule>;
  /**
   * The loaded library, for the code that runs on an open connection.
   * @throws {DeveloperError} `leyyo.graphdb.not-open` before a connection opened.
   */
  readonly module: DgraphModule;
}

class DgraphLibraryImpl implements DgraphLibrary {
  private _loading: Promise<DgraphModule> | undefined;
  private _module: DgraphModule | undefined;

  load(): Promise<DgraphModule> {
    this._loading ??= import('dgraph-js').then((m) => {
      this._module = m.default;
      return m.default;
    });
    return this._loading;
  }

  get module(): DgraphModule {
    if (this._module === undefined) {
      throw new DeveloperError(
        'leyyo.graphdb.not-open',
        'dgraph-js is loaded when a connection opens',
        {
          hint: 'The driver loads dgraph-js when its connection opens (on its first call, or at bootstrap for an eager one); nothing runs on the library before that.',
          fix: 'Await connect() of the connection, or make a call on it, before the code that needs the library.',
        },
      );
    }
    return this._module;
  }
}

/** dgraph-js, loaded on its first use. */
export const dgraphLibrary: DgraphLibrary = new DgraphLibraryImpl();
