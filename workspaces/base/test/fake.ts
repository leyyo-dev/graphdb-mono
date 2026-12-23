import type { HookSet } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphdbBase,
  GraphdbSetup,
  GraphQuotaError,
  GraphTimeoutError,
  GraphUnavailableError,
  type GraphdbHook,
  type GraphdbServerOptions,
  type GraphNativeTransaction,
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

/** A cursor of the fake library, as a stream left it. */
export interface FakeCursor {
  /** The batch size the stream asked for. */
  readonly batchRows: number | undefined;
  /** How many rows were read from it. */
  read: number;
  /** Whether it was given back. */
  isReleased: boolean;
}

/** The kinds of the fake library's errors. */
type FakeKind = 'constraint' | 'conflict' | 'unavailable' | 'auth' | 'timeout' | 'quota' | 'other';

/** An error of the fake library, with the kind the fake maps it by. */
export type FakeLibraryError = Error & {
  readonly fakeKind: FakeKind;
  readonly constraint: string | undefined;
};

/** A new error of the fake library (tests may create native errors, never extend them). */
export function fakeLibraryError(
  kind: FakeKind,
  message = '',
  constraint?: string,
): FakeLibraryError {
  return Object.assign(new Error(message), { fakeKind: kind, constraint });
}

/** Whether `e` is an error of the fake library. */
function isFakeLibraryError(e: unknown): e is FakeLibraryError {
  return e instanceof Error && 'fakeKind' in e;
}

/** A graph driver over the fake client, for the tests of the base. */
export class FakeDatabase extends GraphdbBase<FakeClient, GraphdbServerOptions> {
  /** When set, `open` fails with it. */
  failOpen: Error | undefined;
  /** When set, `open` waits for it. */
  openGate: Promise<void> | undefined;
  shutGate: Promise<void> | undefined;
  /** When set, the open client's server does not answer, as after a network cut or a restart. */
  isDropped = false;
  /** Every client `open` made, in order. */
  readonly opened: FakeClient[] = [];

  protected readonly pingQuery = 'PING';

  static create(name?: string): GraphdbSetup<FakeDatabase, GraphdbServerOptions> {
    return new GraphdbSetup<FakeDatabase, GraphdbServerOptions>(
      name,
      (settings, n, _library, hooks) => new FakeDatabase(n, settings, hooks),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbServerOptions, GraphdbServerOptions>,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super('fake', name, settings, undefined, hooks);
  }

  protected async open(): Promise<FakeClient> {
    if (this.failOpen !== undefined) {
      throw this.failOpen;
    }
    await this.openGate;
    const client: FakeClient = { calls: [], isClosed: false };
    this.opened.push(client);
    return client;
  }

  protected async shut(native: FakeClient): Promise<void> {
    await this.shutGate;
    native.isClosed = true;
  }

  /** The records, by key; a record whose value is an Error makes the next write throw it. */
  readonly records = new Map<string, string>();
  /** When set, the next write of a record fails with it. */
  failRecord: Error | undefined;

  protected readRecord(_native: FakeClient, key: string): Promise<string | undefined> {
    return Promise.resolve(this.records.get(key));
  }

  protected writeRecordIf(
    _native: FakeClient,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    const failure = this.failRecord;
    this.failRecord = undefined;
    if (failure !== undefined) {
      return Promise.reject(failure);
    }
    if (this.records.get(key) !== expected) {
      return Promise.resolve(false);
    }
    if (next === undefined) {
      this.records.delete(key);
    } else {
      this.records.set(key, next);
    }
    return Promise.resolve(true);
  }

  protected run<R>(native: FakeClient, query: string, params?: GraphParams): Promise<R[]> {
    if (this.isDropped) {
      return Promise.reject(fakeLibraryError('unavailable', 'dropped'));
    }
    native.calls.push(params === undefined ? { query } : { query, params });
    const next = native.next;
    native.next = undefined;
    if (next instanceof Error) {
      return Promise.reject(next);
    }
    return Promise.resolve((next ?? []) as R[]);
  }

  /** When set, `stream` reads these rows from a cursor of the fake library, never through `run`. */
  streamSource: unknown[] | undefined;
  /** When set, the cursor fails with it after its rows. */
  streamFailure: Error | undefined;
  /** Every cursor the fake library opened, in order. */
  readonly cursors: FakeCursor[] = [];

  protected override async *streamRows<R>(
    native: FakeClient,
    query: string,
    params?: GraphParams,
  ): AsyncGenerator<R, void, undefined> {
    if (this.streamSource === undefined) {
      yield* super.streamRows<R>(native, query, params);
      return;
    }
    yield* this.cursorRows<R>(this.streamSource);
  }

  /** The rows of a cursor of the fake library: released when it ends, is left or fails. */
  protected async *cursorRows<R>(rows: unknown[]): AsyncGenerator<R, void, undefined> {
    const cursor: FakeCursor = {
      batchRows: this.streamBatchRowsOf(this.resolved()),
      read: 0,
      isReleased: false,
    };
    this.cursors.push(cursor);
    try {
      for (const row of rows) {
        await Promise.resolve();
        cursor.read += 1;
        yield row as R;
      }
      if (this.streamFailure !== undefined) {
        throw this.streamFailure;
      }
    } finally {
      cursor.isReleased = true;
    }
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (!isFakeLibraryError(e)) {
      return undefined;
    }
    return e.fakeKind === 'constraint'
      ? GraphConstraintError
      : e.fakeKind === 'conflict'
        ? GraphConflictError
        : e.fakeKind === 'unavailable'
          ? GraphUnavailableError
          : e.fakeKind === 'auth'
            ? GraphAuthenticationError
            : e.fakeKind === 'timeout'
              ? GraphTimeoutError
              : e.fakeKind === 'quota'
                ? GraphQuotaError
                : undefined;
  }

  protected override begin(native: FakeClient): Promise<GraphNativeTransaction> {
    return Promise.resolve({
      run: <R>(query: string, params?: GraphParams) => this.run<R>(native, query, params),
      ...(this.streamSource === undefined
        ? {}
        : {
            stream: <R>(): AsyncIterable<R> => this.cursorRows<R>(this.streamSource ?? []),
          }),
      commit: () => Promise.resolve(),
      rollback: () => Promise.resolve(),
    });
  }

  protected override constraintOf(e: unknown): string | undefined {
    return isFakeLibraryError(e) ? e.constraint : undefined;
  }
}

/** Another driver class, for the class checks of the pool. */
export class OtherDatabase extends FakeDatabase {
  static override create(name?: string): GraphdbSetup<FakeDatabase, GraphdbServerOptions> {
    return new GraphdbSetup<FakeDatabase, GraphdbServerOptions>(
      name,
      (settings, n, _library, hooks) => new OtherDatabase(n, settings, hooks),
      undefined,
    );
  }
}
