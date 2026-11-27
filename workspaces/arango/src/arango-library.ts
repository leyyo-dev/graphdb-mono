import type * as ArangoMain from 'arangojs';
import type * as ArangoErrors from 'arangojs/errors';

/** The main entry of arangojs. */
type ArangoModule = typeof ArangoMain;
/** `arangojs/errors`. */
type ArangoErrorsModule = typeof ArangoErrors;

/**
 * arangojs, loaded on its first use (when a connection opens): an application whose connection
 * never opens never loads it.
 */
export interface ArangoLibrary {
  /** Loads the library and its errors once; concurrent calls share one load. */
  load(): Promise<ArangoModule>;
  /**
   * The error classes of the library once it is loaded; `undefined` before, when no error can be
   * one of them.
   */
  readonly errors: ArangoErrorsModule | undefined;
}

class ArangoLibraryImpl implements ArangoLibrary {
  private _loading: Promise<ArangoModule> | undefined;
  private _errors: ArangoErrorsModule | undefined;

  load(): Promise<ArangoModule> {
    this._loading ??= Promise.all([import('arangojs'), import('arangojs/errors')]).then(
      ([main, errors]) => {
        this._errors = errors;
        return main;
      },
    );
    return this._loading;
  }

  get errors(): ArangoErrorsModule | undefined {
    return this._errors;
  }
}

/** arangojs, loaded on its first use. */
export const arangoLibrary: ArangoLibrary = new ArangoLibraryImpl();
