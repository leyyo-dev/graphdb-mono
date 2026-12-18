import type { BaseError, TransportInsecure } from '@leyyo/core';
import {
  graphHttp,
  type GraphHttpAnswer,
  type GraphHttpClient,
  type GraphParams,
} from '@leyyo/graphdb';
import type { ArcadeLanguage } from './arcade-language.ts';

/** A failed answer of ArcadeDB's HTTP API, the cause of the error it is mapped to. */
export interface ArcadeFailure {
  /** The HTTP status. */
  readonly status: number;
  /** The Java class of the exception on the server, e.g. `com.arcadedb.exception.DuplicatedKeyException`. */
  readonly exception?: string;
  /** The message of the server. */
  readonly error?: string;
  /** More about the failure. */
  readonly detail?: string;
}

/** The options of one call of `ArcadeClient`. */
export interface ArcadeCallOptions {
  /** The language; the client's when missing. */
  readonly language?: ArcadeLanguage;
  /** The operation an error names; the method's name when missing. */
  readonly op?: string;
  /** Cancels this call, including its response body. */
  readonly signal?: AbortSignal | undefined;
  /** The session of a transaction (`begin`); every call of the transaction carries it. */
  readonly session?: string;
}

/** What `ArcadeClient` needs. */
export interface ArcadeClientOptions {
  /** The server, e.g. `http://db:2480`. */
  readonly url: string;
  /** The database on the server. */
  readonly database: string;
  /** The user. */
  readonly user?: string;
  /** The password. */
  readonly password?: string;
  /** The language of a command when none is given. */
  readonly language: ArcadeLanguage;
  /** How long a request may take. */
  readonly timeoutMs?: number;
  /** The name of the connection; the `HttpClient` of `@leyyo/http` is `graphdb-arcade.{name}`. */
  readonly name?: string;
  /** The exception of the connection from the transport policy (`insecure: { reason }`). */
  readonly insecure?: TransportInsecure | undefined;
  /** Turns a failure of a request (an `ArcadeFailure`, an error of `@leyyo/http`) into an error class. */
  readonly mapError: (e: unknown, op: string) => BaseError;
}

/**
 * The client of ArcadeDB's HTTP API for one database, the `native` of `GraphdbArcade`. It throws
 * the error classes of `@leyyo/graphdb` already.
 */
export class ArcadeClient {
  /** The server. */
  readonly url: string;
  /** The database on the server. */
  readonly database: string;
  /** The language of a command when none is given. */
  readonly language: ArcadeLanguage;
  private readonly _options: ArcadeClientOptions;
  private readonly _http: GraphHttpClient;

  /** Takes where the database is and how to log in; `GraphdbArcade` creates it. */
  constructor(options: ArcadeClientOptions) {
    this._options = options;
    this.url = options.url.replace(/\/+$/, '');
    this.database = options.database;
    this.language = options.language;
    this._http = graphHttp.client({
      name: `graphdb-arcade.${options.name ?? 'main'}`,
      baseUrl: this.url,
      insecure: options.insecure,
      timeoutMs: options.timeoutMs,
      // Basic credentials, sent by `HttpClient` (it reserves `Authorization`).
      basicAuth:
        options.user === undefined
          ? undefined
          : { user: options.user, password: options.password ?? '' },
    });
  }

  /**
   * Runs a command, reading or writing, and gives its `result` rows.
   * @throws {GraphQueryError} and the other error classes of `@leyyo/graphdb`.
   */
  async command<R = Record<string, unknown>>(
    command: string,
    params?: GraphParams,
    options: ArcadeCallOptions = {},
  ): Promise<R[]> {
    return this._post<R>('command', command, params, options);
  }

  /**
   * Runs a read-only query (ArcadeDB refuses one that writes) and gives its `result` rows.
   * @throws {GraphQueryError} and the other error classes of `@leyyo/graphdb`.
   */
  async query<R = Record<string, unknown>>(
    query: string,
    params?: GraphParams,
    options: ArcadeCallOptions = {},
  ): Promise<R[]> {
    return this._post<R>('query', query, params, options);
  }

  /**
   * Begins a transaction and gives its session; the commands that carry it (`{ session }`) run in
   * it until `commit` or `rollback`.
   * @throws {GraphUnavailableError} and the other error classes of `@leyyo/graphdb`.
   */
  async begin(): Promise<string> {
    const { headers } = await this._exchange(this._path('begin'), '', 'transaction', undefined);
    const session = headers['arcadedb-session-id'];
    if (session === undefined) {
      throw this._options.mapError(
        { status: 500, error: 'ArcadeDB began a transaction without a session id' },
        'transaction',
      );
    }
    return session;
  }

  /** Commits the transaction of a session. */
  async commit(session: string): Promise<void> {
    await this._exchange(this._path('commit'), '', 'transaction', session);
  }

  /** Rolls the transaction of a session back. */
  async rollback(session: string): Promise<void> {
    await this._exchange(this._path('rollback'), '', 'transaction', session);
  }

  /** The path of an endpoint of the database, below the server's address. */
  private _path(endpoint: string): string {
    return `/api/v1/${endpoint}/${encodeURIComponent(this.database)}`;
  }

  /** Sends a command or a query to the database. */
  private async _post<R>(
    endpoint: 'command' | 'query',
    command: string,
    params: GraphParams | undefined,
    options: ArcadeCallOptions,
  ): Promise<R[]> {
    const body = JSON.stringify({
      language: options.language ?? this.language,
      command,
      ...(params === undefined ? {} : { params }),
    });
    const { json: answer } = await this._exchange(
      this._path(endpoint),
      body,
      options.op ?? endpoint,
      options.session,
      options.signal,
    );
    const result = answer['result'];
    return Array.isArray(result) ? (result as R[]) : result === undefined ? [] : [result as R];
  }

  /** Sends one request and reads its JSON, throwing a mapped error for a failure. */
  private async _exchange(
    path: string,
    body: string,
    op: string,
    session: string | undefined,
    signal?: AbortSignal,
  ): Promise<GraphHttpAnswer> {
    return this._http.post({
      path,
      headers: {
        'content-type': 'application/json',
        ...(session === undefined ? {} : { 'arcadedb-session-id': session }),
      },
      body,
      signal,
      mapError: (e) => this._options.mapError(e, op),
      failureOf: (status, json, text) => {
        const { exception, error, detail } = json ?? { error: text };
        return {
          status,
          ...(typeof exception === 'string' ? { exception } : {}),
          ...(typeof error === 'string' ? { error } : {}),
          ...(typeof detail === 'string' ? { detail } : {}),
        } satisfies ArcadeFailure;
      },
    });
  }
}
