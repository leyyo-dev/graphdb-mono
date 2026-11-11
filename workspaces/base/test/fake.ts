import {
  GraphConflictError,
  GraphConstraintError,
  GraphdbBase,
  GraphdbSetup,
  GraphUnavailableError,
  type GraphdbServerOptions,
  type GraphdbSettings,
  type GraphErrorClass,
  type GraphParams,
} from '@leyyo/graphdb';

/** A fake native client: what was run, and what the next call gives or throws. */
export interface FakeClient {
  readonly calls: { query: string; params?: GraphParams }[];
  next?: unknown[] | Error | undefined;
  isClosed: boolean;
}

/** An error of the fake library, with the kind the fake maps it by. */
export class FakeLibraryError extends Error {
  readonly kind: 'constraint' | 'conflict' | 'unavailable' | 'other';
  readonly constraint: string | undefined;

  constructor(
    kind: 'constraint' | 'conflict' | 'unavailable' | 'other',
    message = '',
    constraint?: string,
  ) {
    super(message);
    this.kind = kind;
    this.constraint = constraint;
  }
}

/** A graph driver over the fake client, for the tests of the base. */
export class FakeDatabase extends GraphdbBase<FakeClient, GraphdbServerOptions> {
  /** When set, `open` fails with it. */
  failOpen: Error | undefined;

  protected readonly pingQuery = 'PING';

  static create(name?: string): GraphdbSetup<FakeDatabase, GraphdbServerOptions> {
    return new GraphdbSetup<FakeDatabase, GraphdbServerOptions>(
      name,
      (settings, n) => new FakeDatabase(n, settings),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbServerOptions, GraphdbServerOptions>,
  ) {
    super('fake', name, settings);
  }

  protected open(): Promise<FakeClient> {
    if (this.failOpen !== undefined) {
      return Promise.reject(this.failOpen);
    }
    return Promise.resolve({ calls: [], isClosed: false });
  }

  protected shut(native: FakeClient): Promise<void> {
    native.isClosed = true;
    return Promise.resolve();
  }

  protected run<R>(native: FakeClient, query: string, params?: GraphParams): Promise<R[]> {
    native.calls.push(params === undefined ? { query } : { query, params });
    const next = native.next;
    native.next = undefined;
    if (next instanceof Error) {
      return Promise.reject(next);
    }
    return Promise.resolve((next ?? []) as R[]);
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (!(e instanceof FakeLibraryError)) {
      return undefined;
    }
    return e.kind === 'constraint'
      ? GraphConstraintError
      : e.kind === 'conflict'
        ? GraphConflictError
        : e.kind === 'unavailable'
          ? GraphUnavailableError
          : undefined;
  }

  protected override constraintOf(e: unknown): string | undefined {
    return e instanceof FakeLibraryError ? e.constraint : undefined;
  }
}

/** Another driver class, for the class checks of the pool. */
export class OtherDatabase extends FakeDatabase {
  static override create(name?: string): GraphdbSetup<FakeDatabase, GraphdbServerOptions> {
    return new GraphdbSetup<FakeDatabase, GraphdbServerOptions>(
      name,
      (settings, n) => new OtherDatabase(n, settings),
      undefined,
    );
  }
}
