import { DeveloperError } from '@leyyo/core';
import type neo4jDriver from 'neo4j-driver';

/** The default export of neo4j-driver. */
export type Neo4jModule = typeof neo4jDriver;

/**
 * neo4j-driver, loaded on its first use (when a connection opens): an application whose
 * connection never opens never loads it.
 */
export interface Neo4jLibrary {
  /** Loads the library once; concurrent calls share one load. */
  load(): Promise<Neo4jModule>;
  /**
   * The loaded library, for the code that runs on an open connection.
   * @throws {DeveloperError} `leyyo.graphdb.not-open` before a connection opened.
   */
  readonly module: Neo4jModule;
}

class Neo4jLibraryImpl implements Neo4jLibrary {
  private _loading: Promise<Neo4jModule> | undefined;
  private _module: Neo4jModule | undefined;

  load(): Promise<Neo4jModule> {
    this._loading ??= import('neo4j-driver').then((m) => {
      this._module = m.default;
      return m.default;
    });
    return this._loading;
  }

  get module(): Neo4jModule {
    if (this._module === undefined) {
      throw new DeveloperError(
        'leyyo.graphdb.not-open',
        'neo4j-driver is loaded when a connection opens',
        {
          hint: 'The driver loads neo4j-driver when its connection opens (on its first call, or at bootstrap for an eager one); nothing runs on the library before that.',
          fix: 'Await connect() of the connection, or make a call on it, before the code that needs the library.',
        },
      );
    }
    return this._module;
  }
}

/** neo4j-driver, loaded on its first use. */
export const neo4jLibrary: Neo4jLibrary = new Neo4jLibraryImpl();
