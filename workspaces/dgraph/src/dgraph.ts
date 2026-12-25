import { DeveloperError, transportPolicy, type HookSet } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphdbBase,
  GraphQueryError,
  GraphdbSetup,
  GraphQuotaError,
  GraphTimeoutError,
  GraphUnavailableError,
  type GraphErrorClass,
  type GraphNativeTransaction,
  type GraphParams,
  type GraphdbSettings,
  type GraphdbHook,
} from '@leyyo/graphdb';
import type { DgraphClient, DgraphClientStub, Request, Txn } from 'dgraph-js';
import { GraphdbDgraphConfig, type GraphdbDgraphOptions } from './config/dgraph.config.ts';
import { dgraphBlocks, type DgraphWrite } from './dgraph-block.ts';
import { dgraphNquads } from './dgraph-nquads.ts';
import { dgraphLibrary } from './dgraph-library.ts';
import type { DgraphSslMode } from './dgraph-ssl-mode.ts';

/** The setup of `GraphdbDgraph`: `.configure(...)` and `.attach()`; it takes no `.native(...)`. */
export class GraphdbDgraphSetup extends GraphdbSetup<GraphdbDgraph, GraphdbDgraphOptions> {}

/**
 * gRPC status codes, fixed by the gRPC protocol (`grpc/doc/statuscodes.md`); written here, so
 * mapping an error needs no library loaded.
 */
const STATUSES: Readonly<Record<number, GraphErrorClass>> = {
  10: GraphConflictError, // ABORTED
  4: GraphTimeoutError, // DEADLINE_EXCEEDED
  14: GraphUnavailableError, // UNAVAILABLE
  8: GraphQuotaError, // RESOURCE_EXHAUSTED
  16: GraphAuthenticationError, // UNAUTHENTICATED
  7: GraphAuthenticationError, // PERMISSION_DENIED
  3: GraphQueryError, // INVALID_ARGUMENT
};

const DECODER = new TextDecoder();
const ENCODER = new TextEncoder();

/** The variables of a `Request`: the one method of its protobuf map that is used. */
interface VarsRequest {
  getVarsMap(): { set(key: string, value: string): unknown };
}

/** The uids of a write's blank nodes: the one method of its protobuf map that is used. */
interface UidsResponse {
  getUidsMap(): { toArray(): [string, string][] };
}

/** The predicate of a record's key (`getRecord`, `setRecordIf`). */
const RECORD_KEY = 'leyyo.record.key';
/** The predicate of a record's value. */
const RECORD_VALUE = 'leyyo.record.value';

/** The gRPC status UNKNOWN, which Dgraph gives most of its errors. */
const UNKNOWN = 2;

type DgraphCallOptions = NonNullable<Parameters<DgraphClientStub['checkVersion']>[2]>;

/**
 * Messages of Dgraph, which gives most of its errors the status UNKNOWN; read only for that status
 * (or an error without one), never for a transport failure, which carries a status of its own.
 */
const MESSAGES: readonly (readonly [RegExp, GraphErrorClass])[] = [
  [/could not insert duplicate value|unique constraint/i, GraphConstraintError],
  [/transaction has been aborted|transaction conflict/i, GraphConflictError],
  [/failed to sign in|invalid username or password/i, GraphAuthenticationError],
  [
    /while lexing|while parsing|line \d+ column \d+:|unrecognized|not defined|\binvalid (use|function|argument|value|query|variable)\b/i,
    GraphQueryError,
  ],
];

/**
 * A Dgraph database through dgraph-js, on gRPC:
 * `GraphdbDgraph.create().configure(GRAPHDB_DGRAPH_CONFIG).attach()` reads `GRAPHDB_DGRAPH_*`,
 * `.configure({ url: 'dgraph://db:9080' })` takes the options. `execute` runs a
 * DQL query with `$name` parameters, declared in the query and sent as strings; its one row is the
 * JSON of the answer. An upsert block (`upsert { query { ... } mutation @if(...) { set { ... } } }`)
 * or a mutation block (`{ set { ... } delete { ... } }`) of N-Quads runs as a write, committed at
 * once, its `$name` parameters bound in the N-Quads too, as escaped literals; `transaction` runs
 * them together in a transaction of Dgraph. Schema changes go through `native`.
 * The pool and the connect timeout are gRPC's own, so `pool` and `connectTimeoutMs` are not used.
 */
export class GraphdbDgraph extends GraphdbBase<DgraphClient, GraphdbDgraphOptions> {
  protected readonly pingQuery: string = '{ q(func: uid(0x1)) { uid } }';
  /** The setup of a Dgraph database. */
  static create(name?: string): GraphdbDgraphSetup {
    return new GraphdbDgraphSetup(
      name,
      (settings, n, _native, hooks) => new GraphdbDgraph(n, settings, hooks),
      GraphdbDgraphConfig,
    );
  }

  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbDgraphOptions, GraphdbDgraphOptions>,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super('dgraph', name, settings, undefined, hooks);
    // Options given in code are checked at attach; a config section when it is read.
    if ('options' in settings) {
      this._checkTransport(settings.options);
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: GraphdbDgraphOptions): GraphdbDgraphOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Loads dgraph-js (an application whose connection never opens never loads it), opens the client
   * and checks that the server answers.
   */
  protected async open(signal?: AbortSignal): Promise<DgraphClient> {
    signal?.throwIfAborted();
    const dgraph = await dgraphLibrary.load();
    signal?.throwIfAborted();
    const graph = this.resolved();
    const login = this.loginOf(graph);
    const { url, urlLogin } = this._connectionOf(graph);
    const client = await dgraph.open(url);
    let isClosed = false;
    const close = (): void => {
      if (!isClosed) {
        isClosed = true;
        client.close();
      }
    };
    let cancelRequest: (() => void) | undefined;
    const onAbort = (): void => {
      cancelRequest?.();
      close();
    };
    const openOptions = (): DgraphCallOptions | undefined => {
      if (signal === undefined) {
        return this._callOptions();
      }
      return {
        ...this._callOptions(),
        interceptors: [
          (options, nextCall) => {
            const call = new dgraph.grpc.InterceptingCall(nextCall(options));
            cancelRequest = () => {
              call.cancelWithStatus(
                dgraph.grpc.status.CANCELLED,
                'Dgraph connection opening was cancelled',
              );
            };
            return call;
          },
        ],
      };
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      signal?.throwIfAborted();
      const stub = client.anyClient();
      if (urlLogin !== undefined) {
        await stub.login(urlLogin.user, urlLogin.password, undefined, undefined, openOptions());
      }
      signal?.throwIfAborted();
      if (login !== undefined) {
        // Preserve the explicit credentials as supplied, including URL metacharacters.
        await stub.login(login.user, login.password, undefined, undefined, openOptions());
      }
      signal?.throwIfAborted();
      await stub.checkVersion(new dgraph.Check(), undefined, openOptions());
      signal?.throwIfAborted();
      return client;
    } catch (e) {
      close();
      throw e;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  protected shut(native: DgraphClient): Promise<void> {
    native.close();
    return Promise.resolve();
  }

  protected async run<R>(native: DgraphClient, query: string, params?: GraphParams): Promise<R[]> {
    const write = dgraphBlocks.writeOf(query);
    if (write !== undefined) {
      // A write runs in a transaction of its own, committed with it.
      return [await this._writeIn<R>(native.newTxn(), write, params, true)];
    }
    const response = await native
      .newTxn({ readOnly: true })
      .queryWithVars(query, this._varsOf(params), undefined, this._callOptions());
    return [this._jsonOf(response.getJson_asU8()) as R];
  }

  /**
   * A read-write transaction of Dgraph (`newTxn()`): its queries and writes see each other, and
   * its writes are committed together; `discard` rolls them back. Dgraph aborts one that conflicts
   * at its commit (`GraphConflictError`).
   */
  protected override begin(native: DgraphClient): Promise<GraphNativeTransaction> {
    const txn = native.newTxn();
    const tx: GraphNativeTransaction = {
      run: async <R>(query: string, params?: GraphParams): Promise<R[]> => {
        const write = dgraphBlocks.writeOf(query);
        if (write !== undefined) {
          return [await this._writeIn<R>(txn, write, params, false)];
        }
        const response = await txn.queryWithVars(
          query,
          this._varsOf(params),
          undefined,
          this._callOptions(),
        );
        return [this._jsonOf(response.getJson_asU8()) as R];
      },
      commit: () => txn.commit(undefined, this._callOptions()),
      rollback: () => txn.discard(undefined, this._callOptions()),
    };
    return Promise.resolve(tx);
  }

  /**
   * Runs a write (an upsert block or a mutation block) in `txn`; its row is the JSON of the
   * upsert's query and, under `uids`, the uids of the blank nodes it created (`_:n`).
   */
  private async _writeIn<R>(
    txn: Txn,
    write: DgraphWrite,
    params: GraphParams | undefined,
    isCommitNow: boolean,
  ): Promise<R> {
    const dgraph = dgraphLibrary.module;
    const request: Request = new dgraph.Request();
    // Dgraph binds variables in the query only, so the values of the N-Quads go into their text.
    const mutations = write.mutations.map((m) => ({
      cond: m.cond,
      set: m.set === undefined ? undefined : dgraphNquads.bind(m.set, params, this.name),
      delete: m.delete === undefined ? undefined : dgraphNquads.bind(m.delete, params, this.name),
    }));
    const written = new Set(
      mutations.flatMap((m) => [...(m.set?.names ?? []), ...(m.delete?.names ?? [])]),
    );
    const vars = (request as unknown as VarsRequest).getVarsMap();
    for (const [key, value] of Object.entries(this._varsOf(params))) {
      // Dgraph refuses a variable its query does not declare.
      if (!written.has(key.slice(1)) || this._isNamed(write.query, key)) {
        vars.set(key, value);
      }
    }
    if (write.query !== undefined) {
      request.setQuery(write.query);
    }
    request.setMutationsList(
      mutations.map((m) => {
        const mutation = new dgraph.Mutation();
        if (m.cond !== undefined) {
          mutation.setCond(m.cond);
        }
        if (m.set !== undefined) {
          mutation.setSetNquads(m.set.text);
        }
        if (m.delete !== undefined) {
          mutation.setDelNquads(m.delete.text);
        }
        return mutation;
      }),
    );
    request.setCommitNow(isCommitNow);
    const response = await txn.doRequest(request, undefined, this._callOptions());
    const json = this._jsonOf(response.getJson_asU8()) as Record<string, unknown>;
    // The map's type comes from google-protobuf, which the lint's type service does not resolve.
    const uids = Object.fromEntries((response as unknown as UidsResponse).getUidsMap().toArray());
    return { ...json, uids } as R;
  }

  /** Whether the query of a write names a variable (`$name`). */
  private _isNamed(query: string | undefined, key: string): boolean {
    return [...(query ?? '').matchAll(/\$\w+/g)].some(([name]) => name === key);
  }

  /** The parameters of a DQL query: `$name` keys, string values. */
  private _varsOf(params: GraphParams | undefined): Record<string, string> {
    return Object.fromEntries(
      Object.entries(params ?? {}).map(([k, v]) => [k.startsWith('$') ? k : `$${k}`, String(v)]),
    );
  }

  /**
   * The predicates of the records: the key with an exact index and `@upsert`, so two writers that
   * look up the same key in one moment conflict and one of them is aborted.
   */
  protected override async prepareRecords(native: DgraphClient): Promise<void> {
    const op = new dgraphLibrary.module.Operation();
    op.setSchema(`${RECORD_KEY}: string @index(exact) @upsert .\n${RECORD_VALUE}: string .`);
    await native.alter(op);
  }

  protected async readRecord(native: DgraphClient, key: string): Promise<string | undefined> {
    const response = await native
      .newTxn({ readOnly: true })
      .queryWithVars(
        `query q($key: string) { q(func: eq(${RECORD_KEY}, $key), first: 1) { v: ${RECORD_VALUE} } }`,
        { $key: key },
        undefined,
        this._callOptions(),
      );
    const json = this._jsonOf(response.getJson_asU8()) as { q?: { v?: unknown }[] };
    const value = json.q?.[0]?.v;
    return typeof value === 'string' ? value : undefined;
  }

  /**
   * One upsert block, committed at once: a query finds the node of the key (with `expected`, only
   * while it holds that value) and a conditional mutation writes or removes it. The block `q`
   * gives the nodes the query found, so whether the condition held is read from the answer. A
   * writer at the same time conflicts on the `@upsert` index or on the value and is aborted.
   */
  protected async writeRecordIf(
    native: DgraphClient,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    if (expected === undefined && next === undefined) {
      // Removing a missing record: nothing to write, only to check.
      return (await this.readRecord(native, key)) === undefined;
    }
    const dgraph = dgraphLibrary.module;
    const request = new dgraph.Request();
    // The map's type comes from google-protobuf, which the lint's type service does not resolve.
    const vars = (request as unknown as VarsRequest).getVarsMap();
    vars.set('$key', key);
    const mutation = new dgraph.Mutation();
    if (expected === undefined) {
      request.setQuery(
        `query q($key: string) { r as var(func: eq(${RECORD_KEY}, $key)) q(func: uid(r)) { uid } }`,
      );
      mutation.setCond('@if(eq(len(r), 0))');
      mutation.setSetJson(
        this._bytesOf({ uid: '_:record', [RECORD_KEY]: key, [RECORD_VALUE]: next }),
      );
    } else {
      vars.set('$expected', expected);
      request.setQuery(
        `query q($key: string, $expected: string) { r as var(func: eq(${RECORD_KEY}, $key)) @filter(eq(${RECORD_VALUE}, $expected)) q(func: uid(r)) { uid } }`,
      );
      mutation.setCond('@if(eq(len(r), 1))');
      if (next === undefined) {
        mutation.setDeleteJson(
          this._bytesOf({ uid: 'uid(r)', [RECORD_KEY]: null, [RECORD_VALUE]: null }),
        );
      } else {
        mutation.setSetJson(this._bytesOf({ uid: 'uid(r)', [RECORD_VALUE]: next }));
      }
    }
    request.setMutationsList([mutation]);
    request.setCommitNow(true);
    const response = await native.newTxn().doRequest(request, undefined, this._callOptions());
    const found = (this._jsonOf(response.getJson_asU8()) as { q?: unknown[] }).q?.length ?? 0;
    return expected === undefined ? found === 0 : found === 1;
  }

  /** The JSON of a mutation as bytes; dgraph-js reads a string as base64. */
  private _bytesOf(value: Readonly<Record<string, unknown>>): Uint8Array {
    return ENCODER.encode(JSON.stringify(value));
  }

  /**
   * The deadline of a call: the query ceiling from now, which gRPC sends to Dgraph too, so the
   * server stops the work when the client gives up; none when `0` turns it off.
   */
  private _callOptions(): { deadline: number } | undefined {
    const queryTimeoutMs = this.queryTimeoutOf(this.resolved());
    return queryTimeoutMs === undefined ? undefined : { deadline: Date.now() + queryTimeoutMs };
  }

  /**
   * The JSON of an answer. An integer beyond `Number.MAX_SAFE_INTEGER` (an `int` of Dgraph is 64
   * bits) comes back as the string of its digits, never as a number that lost them; every other
   * value as `JSON.parse` gives it.
   */
  private _jsonOf(bytes: Uint8Array): unknown {
    const text = DECODER.decode(bytes);
    if (text === '') {
      return {};
    }
    return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
      typeof value === 'number' &&
      !Number.isSafeInteger(value) &&
      context?.source !== undefined &&
      /^-?\d+$/.test(context.source)
        ? context.source
        : value,
    );
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    // dgraph-js's ERR_ABORTED ("Transaction has been aborted") is read by MESSAGES below.
    const status =
      typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'number'
        ? e.code
        : undefined;
    const byStatus = status === undefined ? undefined : STATUSES[status];
    if (byStatus !== undefined) {
      return byStatus;
    }
    if (e instanceof Error && (status === undefined || status === UNKNOWN)) {
      return MESSAGES.find(([pattern]) => pattern.test(e.message))?.[1];
    }
    return undefined;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback it
   * goes with `sslmode=verify-ca` (the default there), unless it has an exception (`insecure`);
   * `require` takes any certificate, so it counts as `unverified`.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(graph: GraphdbDgraphOptions): void {
    const mode = this._sslModeOf(graph);
    this.checkTransport(graph, {
      tls: mode === 'verify-ca' ? 'verified' : mode === 'require' ? 'unverified' : 'none',
      hasCredentials:
        graph.user !== undefined || graph.apiKey !== undefined || graph.bearerToken !== undefined,
      setting: 'GRAPHDB_DGRAPH_SSLMODE (verify-ca), or GRAPHDB_DGRAPH_INSECURE_REASON',
    });
  }

  /**
   * The TLS mode: the one of the options; when missing, `verify-ca` off loopback and none on
   * loopback (dgraph-js's `disable`).
   */
  private _sslModeOf(graph: GraphdbDgraphOptions): DgraphSslMode | undefined {
    if (graph.sslmode !== undefined) {
      return graph.sslmode;
    }
    return transportPolicy.isLoopback(graph.url) ? undefined : 'verify-ca';
  }

  /**
   * The connection string of dgraph-js: the URL of the options with its TLS mode and keys as
   * query parameters, without the credentials.
   */
  private _connectionOf(graph: GraphdbDgraphOptions): {
    url: string;
    urlLogin?: { user: string; password: string };
  } {
    let parsed: URL;
    try {
      parsed = new URL(graph.url);
    } catch {
      return { url: graph.url };
    }
    // The query parameters of dgraph-js's connection string.
    for (const [key, value] of [
      ['sslmode', this._sslModeOf(graph)],
      ['apikey', graph.apiKey],
      ['bearertoken', graph.bearerToken],
    ] as const) {
      if (value !== undefined) {
        parsed.searchParams.set(key, value);
      }
    }
    const urlLogin =
      parsed.username === '' ? undefined : { user: parsed.username, password: parsed.password };
    if (urlLogin?.password === '') {
      throw new DeveloperError(
        'leyyo.graphdb.dgraph.missing-url-password',
        'The Dgraph connection URL includes a username without a password',
        {
          connection: this.name,
          driver: this.tech,
          fix: 'Supply the password in the connection URL or configure user and password separately.',
        },
      );
    }
    parsed.username = '';
    parsed.password = '';
    this.warnPoolUnused(graph);
    return urlLogin === undefined ? { url: parsed.href } : { url: parsed.href, urlLogin };
  }
}
