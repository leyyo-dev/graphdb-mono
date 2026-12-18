import {
  config,
  DeveloperError,
  provider,
  type BaseError,
  type TransportInsecure,
} from '@leyyo/core';
import type {
  BasicCredentials,
  HttpClient,
  HttpClientDefaultConfig,
  HttpClientProvider,
  RequestSigner,
} from '@leyyo/http';
import type * as HttpModuleShape from '@leyyo/http';
import type { GraphErrorClass } from './base.ts';
import { GraphTimeoutError } from './graph-timeout.error.ts';
import { GraphUnavailableError } from './graph-unavailable.error.ts';

/** The third argument of a `JSON.parse` reviver: the source text of a primitive value. */
interface JsonContext {
  readonly source?: string;
}

/** A JSON number literal without a fraction or an exponent. */
const INTEGER_LITERAL = /^-?(0|[1-9]\d*)$/;

/** How a driver reaches its database over HTTP; `graphHttp.client(...)` takes it, once per connection. */
export interface GraphHttpClientOptions {
  /** The name of the `HttpClient` in the metrics of `@leyyo/http`, e.g. `graphdb-arcade.main`. */
  readonly name: string;
  /** The server, `http(s)://host[:port][/base-path]`, without a query and without credentials. */
  readonly baseUrl: string;
  /** The exception of the connection from the transport policy (`insecure: { reason }`). */
  readonly insecure?: TransportInsecure | undefined;
  /** The user and password sent as `Authorization: Basic` (ArcadeDB). */
  readonly basicAuth?: BasicCredentials | undefined;
  /** Signs every request (the SigV4 of Neptune); not together with `basicAuth`. */
  readonly signer?: RequestSigner | undefined;
  /**
   * How long a request, its body included, may take; the default of the `http-client` provider
   * (`.client({ timeoutMs })`, `HTTP_CLIENT_TIMEOUT_MS`) when missing, else no limit.
   */
  readonly timeoutMs?: number | undefined;
}

/** One JSON request of a driver whose client speaks HTTP itself (ArcadeDB, Neptune). */
export interface GraphHttpRequest {
  /** The path below `baseUrl`, its values encoded (`/api/v1/command/kg`). */
  readonly path: string;
  /** Its headers, the content type included; never `Authorization`, which the client gives. */
  readonly headers: Readonly<Record<string, string>>;
  /** Its body. */
  readonly body: string;
  /** Cancels the request and its response body. */
  readonly signal?: AbortSignal | undefined;
  /**
   * Turns what failed into the error to throw: an error of `@leyyo/http`
   * (`HttpClientTimeoutError`, `HttpClientNetworkError`, `HttpClientCanceledError`, ...), or the
   * failure that `failureOf` made of an answer that is not ok.
   */
  readonly mapError: (e: unknown) => BaseError;
  /**
   * The failure of an answer that is not ok, from its status and its JSON, or from its text when
   * it is not JSON (`json` is then `undefined`); also of an ok answer (2xx) that is not a JSON
   * object. The database's own answer: `HttpClient` gives an error status back as it is
   * (`shouldReturnErrorStatus`), so the driver maps the vendor's code, never the status alone.
   */
  readonly failureOf: (
    status: number,
    json: Record<string, unknown> | undefined,
    text: string,
  ) => unknown;
}

/** An answer that is ok: its JSON (`{}` when empty), its status and its headers. */
export interface GraphHttpAnswer {
  readonly json: Record<string, unknown>;
  /** The HTTP status, below 300. */
  readonly status: number;
  /** The headers of the answer, their names in lowercase. */
  readonly headers: Readonly<Record<string, string>>;
}

/** The client of one connection: posts its JSON requests through an `HttpClient` of `@leyyo/http`. */
export interface GraphHttpClient {
  /**
   * Posts a request and reads its JSON. Everything that fails, the body read included, is thrown
   * through `request.mapError`; an answer of an error status, and an ok answer whose body is not a
   * JSON object (nor empty), is given to `request.failureOf`.
   * @throws {DeveloperError} `leyyo.graphdb.http.missing-provider` when the application attached no
   * provider of the `http-client` area; the developer errors of `HttpClient` for its options
   * (`leyyo.core.transport.refused`, ...).
   */
  post(request: GraphHttpRequest): Promise<GraphHttpAnswer>;
}

/**
 * Sends the JSON requests of the drivers with a client of their own, all the same way: through an
 * `HttpClient` of `@leyyo/http` on the provider of the `http-client` area that the application
 * attached (`FetchProvider.create().attach()`, `AxiosProvider...`), never through `fetch` itself.
 */
export interface GraphHttp {
  /**
   * The client of a connection; its `HttpClient` is made on the first request, so `@leyyo/http`
   * is loaded only by a connection that sends one.
   */
  client(options: GraphHttpClientOptions): GraphHttpClient;
  /**
   * The error class of `@leyyo/graphdb` for a failure of `@leyyo/http`: a timeout is
   * `GraphTimeoutError`, a connection that failed or broke and a canceled request
   * `GraphUnavailableError`; `undefined` for anything else.
   */
  errorClassOf(e: unknown): GraphErrorClass | undefined;
}

/**
 * The longest time `setTimeout` waits (about 24.8 days); a request without a time limit uses it,
 * since `HttpClient` always takes one.
 */
const NO_LIMIT_MS = 2_147_483_647;

/** The errors of `@leyyo/http`, by their class name, and the class they map to. */
const TRANSPORT_ERRORS: Readonly<Record<string, GraphErrorClass>> = {
  HttpClientTimeoutError: GraphTimeoutError,
  HttpClientNetworkError: GraphUnavailableError,
  HttpClientCanceledError: GraphUnavailableError,
};

/** The most of a failed answer's text that reaches its error (64 Ki characters). */
const MAX_FAILURE_TEXT_LENGTH = 65_536;

const DECODER = new TextDecoder();

/** The module of `@leyyo/http`, loaded on the first request. */
type HttpModule = typeof HttpModuleShape;

/** A whole answer: its status, its headers and its body. */
interface GraphHttpReply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/**
 * The client of a connection on an `HttpClient`. The answer is read as it comes (`stream`) and
 * parsed here, since `HttpClient` parses JSON with `JSON.parse` and would round integers beyond
 * 2^53; an error status comes back as it is (`shouldReturnErrorStatus`, http-10), so the driver
 * maps the database's own answer (htp.6.2).
 */
class GraphHttpClientImpl implements GraphHttpClient {
  private readonly _options: GraphHttpClientOptions;
  private _client: HttpClient | undefined;

  constructor(options: GraphHttpClientOptions) {
    this._options = options;
  }

  async post(request: GraphHttpRequest): Promise<GraphHttpAnswer> {
    const http = await import('@leyyo/http');
    const sender = this._sender(http.HttpClientProvider);
    const client = this._clientOf(http);
    const url = `${client.baseUrl}${request.path}`;
    const timeoutMs =
      this._options.timeoutMs ??
      this._defaultTimeoutMs(sender, http.HttpClientDefaultConfig) ??
      NO_LIMIT_MS;
    // A graph query may answer with much; only a limit the application set applies.
    const maxBytes = sender.maxResponseBytes ?? Number.MAX_SAFE_INTEGER;
    // One deadline for the headers and the body: `timeoutMs` of `stream` holds the headers only.
    const deadline = new AbortController();
    const signal =
      request.signal === undefined
        ? deadline.signal
        : AbortSignal.any([request.signal, deadline.signal]);
    const canceled = Promise.withResolvers<never>();
    const errorOfAbort = (): BaseError =>
      deadline.signal.aborted
        ? new http.HttpClientTimeoutError({ method: 'POST', url, timeoutMs })
        : new http.HttpClientCanceledError({ method: 'POST', url });
    const onAbort = (): void => {
      canceled.reject(errorOfAbort());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      deadline.abort();
    }, timeoutMs);
    let reply: GraphHttpReply;
    try {
      const sending = Promise.resolve().then(async () => {
        if (signal.aborted) {
          throw errorOfAbort();
        }
        const answer = await client.stream('POST', request.path, {
          headers: request.headers,
          body: request.body,
          timeoutMs,
          // The deadline above holds the body; no wait of its own between two chunks.
          streamIdleTimeoutMs: 0,
          signal,
          shouldReturnErrorStatus: true,
        });
        const body = await this._read(answer.body, maxBytes, http, url);
        return { status: answer.status, headers: answer.headers, body };
      });
      reply = await Promise.race([sending, canceled.promise]);
    } catch (e) {
      // The client saw the deadline as a cancel; it is the time limit.
      const error =
        deadline.signal.aborted && !(e instanceof http.HttpClientTimeoutError)
          ? http.HttpClientTimeoutError.from(e, { method: 'POST', url, timeoutMs })
          : e;
      throw request.mapError(error);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
    const text = DECODER.decode(reply.body);
    const json = this._jsonOf(text);
    // An ok answer that is not a JSON object (a page of a proxy, a cut body) is a failure too,
    // never an empty answer: its rows would silently be none.
    if (reply.status < 200 || reply.status >= 300 || json === undefined) {
      throw request.mapError(
        request.failureOf(reply.status, json, text.slice(0, MAX_FAILURE_TEXT_LENGTH)),
      );
    }
    return { json, status: reply.status, headers: reply.headers };
  }

  /** The `HttpClient` of the connection, made on the first request. */
  private _clientOf(http: HttpModule): HttpClient {
    if (this._client === undefined) {
      const { name, baseUrl, insecure, basicAuth, signer } = this._options;
      this._client = new http.HttpClient({
        name,
        baseUrl,
        // A database is a third party: it gets none of the call's context.
        audience: 'external',
        ...(insecure === undefined ? {} : { insecure }),
        ...(basicAuth === undefined ? {} : { basicAuth }),
        ...(signer === undefined ? {} : { signer }),
      });
    }
    return this._client;
  }

  /**
   * The whole body of an answer.
   * @throws {HttpClientResponseTooLargeError} when it is longer than `maxBytes`.
   */
  private async _read(
    chunks: AsyncIterable<Uint8Array>,
    maxBytes: number,
    http: HttpModule,
    url: string,
  ): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of chunks) {
      length += chunk.byteLength;
      if (length > maxBytes) {
        // Leaving the loop ends the request: the rest is never read.
        throw new http.HttpClientResponseTooLargeError({
          method: 'POST',
          url,
          limitBytes: maxBytes,
        });
      }
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  }

  /**
   * The provider of the `http-client` area.
   * @throws {DeveloperError} `leyyo.graphdb.http.missing-provider` when none is attached.
   */
  private _sender(cls: typeof HttpClientProvider): HttpClientProvider {
    const found = provider.find(cls);
    if (found === undefined) {
      throw new DeveloperError(
        'leyyo.graphdb.http.missing-provider',
        'The graph database speaks HTTP, but no provider of the http-client area is attached',
        {
          provider: cls.name,
          hint: 'The drivers of ArcadeDB and Neptune send their requests through an HttpClient of @leyyo/http, on the http-client provider the application chose; they never call fetch themselves.',
          fix: "Install @leyyo/http and one provider package, and attach the provider once at startup, before the graph connections open:\nnpm install @leyyo/http @leyyo/http-fetch\nimport { FetchProvider } from '@leyyo/http-fetch';\nFetchProvider.create().attach();\n(@leyyo/http-axios, -undici, -got, -ky and -superagent work the same way.)",
        },
      );
    }
    return found;
  }

  /** The timeout of the provider, else `HTTP_CLIENT_TIMEOUT_MS`; none when neither is set. */
  private _defaultTimeoutMs(
    sender: HttpClientProvider,
    defaults: typeof HttpClientDefaultConfig,
  ): number | undefined {
    if (sender.timeoutMs !== undefined) {
      return sender.timeoutMs;
    }
    return config.isLoaded ? config.get(defaults).timeoutMs : undefined;
  }

  /**
   * The JSON object of a body; `{}` when it is empty, `undefined` when it is not an object.
   * Integers beyond 2^53 come as decimal strings, as the neo4j driver gives them, never rounded.
   */
  private _jsonOf(text: string): Record<string, unknown> | undefined {
    if (text === '') {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(text, (_key, value: unknown, context?: JsonContext) =>
        this._exactOf(value, context),
      );
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** A parsed value, an integer literal outside the safe range as its decimal source text. */
  private _exactOf(value: unknown, context: JsonContext | undefined): unknown {
    if (
      typeof value === 'number' &&
      !Number.isSafeInteger(value) &&
      context?.source !== undefined &&
      INTEGER_LITERAL.test(context.source)
    ) {
      return context.source;
    }
    return value;
  }
}

/** Makes the clients of the connections. */
class GraphHttpImpl implements GraphHttp {
  client(options: GraphHttpClientOptions): GraphHttpClient {
    return new GraphHttpClientImpl(options);
  }

  errorClassOf(e: unknown): GraphErrorClass | undefined {
    return e instanceof Error ? TRANSPORT_ERRORS[e.name] : undefined;
  }
}

/** The HTTP requests of the drivers with a client of their own. */
export const graphHttp: GraphHttp = new GraphHttpImpl();
