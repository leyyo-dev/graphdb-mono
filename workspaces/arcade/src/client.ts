import type { BaseError } from '@leyyo/core';
import type { GraphParams } from '@leyyo/graphdb';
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
  /** Turns a failure of a request (an `ArcadeFailure`, an error of `fetch`) into an error class. */
  readonly mapError: (e: unknown, op: string) => BaseError;
}

/**
 * The client of ArcadeDB's HTTP API for one database, the `native` of `ArcadeDatabase`. It throws
 * the error classes of `@leyyo/graphdb` already.
 */
export class ArcadeClient {
  /** The server. */
  readonly url: string;
  /** The database on the server. */
  readonly database: string;
  /** The language of a command when none is given. */
  readonly language: ArcadeLanguage;
  private readonly _authorization: string | undefined;
  private readonly _options: ArcadeClientOptions;

  /** Takes where the database is and how to log in; `ArcadeDatabase` creates it. */
  constructor(options: ArcadeClientOptions) {
    this._options = options;
    this.url = options.url.replace(/\/+$/, '');
    this.database = options.database;
    this.language = options.language;
    this._authorization =
      options.user === undefined
        ? undefined
        : `Basic ${Buffer.from(`${options.user}:${options.password ?? ''}`).toString('base64')}`;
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
    const answer = await this._send(
      `${this.url}/api/v1/${endpoint}/${encodeURIComponent(this.database)}`,
      body,
      options.op ?? endpoint,
    );
    const result = (answer as { result?: unknown }).result;
    return Array.isArray(result) ? (result as R[]) : result === undefined ? [] : [result as R];
  }

  /** Sends one request and reads its JSON, throwing a mapped error for a failure. */
  private async _send(url: string, body: string, op: string): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this._authorization === undefined ? {} : { authorization: this._authorization }),
        },
        body,
        ...(this._options.timeoutMs === undefined
          ? {}
          : { signal: AbortSignal.timeout(this._options.timeoutMs) }),
      });
    } catch (e) {
      throw this._options.mapError(e, op);
    }
    const text = await response.text();
    let json: unknown;
    try {
      json = text === '' ? {} : JSON.parse(text);
    } catch {
      json = { error: text };
    }
    if (!response.ok) {
      const { exception, error, detail } = json as Omit<ArcadeFailure, 'status'>;
      const failure: ArcadeFailure = {
        status: response.status,
        ...(typeof exception === 'string' ? { exception } : {}),
        ...(typeof error === 'string' ? { error } : {}),
        ...(typeof detail === 'string' ? { detail } : {}),
      };
      throw this._options.mapError(failure, op);
    }
    return json;
  }
}
