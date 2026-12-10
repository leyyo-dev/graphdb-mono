import { config, DeveloperError, provider, type BaseError } from '@leyyo/core';
import type { HttpClientDefaultConfig, HttpClientProvider, HttpClientReply } from '@leyyo/http';
import type { GraphErrorClass } from './base.ts';
import { GraphTimeoutError } from './graph-timeout.error.ts';
import { GraphUnavailableError } from './graph-unavailable.error.ts';

/** The third argument of a `JSON.parse` reviver: the source text of a primitive value. */
interface JsonContext {
  readonly source?: string;
}

/** A JSON number literal without a fraction or an exponent. */
const INTEGER_LITERAL = /^-?(0|[1-9]\d*)$/;

/** One JSON request of a driver whose client speaks HTTP itself (ArcadeDB, Neptune). */
export interface GraphHttpRequest {
  /** Where the request goes. */
  readonly url: string | URL;
  /** Its headers, the content type and the authorization included. */
  readonly headers: Readonly<Record<string, string>>;
  /** Its body. */
  readonly body: string;
  /** Cancels the request and its response body. */
  readonly signal?: AbortSignal | undefined;
  /**
   * How long the request, its body included, may take; the default of the `http-client` provider
   * (`.client({ timeoutMs })`, `HTTP_CLIENT_TIMEOUT_MS`) when missing, else no limit.
   */
  readonly timeoutMs?: number | undefined;
  /**
   * Turns what failed into the error to throw: an error of the `http-client` provider
   * (`HttpClientTimeoutError`, `HttpClientNetworkError`, `HttpClientCanceledError` of
   * `@leyyo/http`), or the failure that `failureOf` made of an answer that is not ok.
   */
  readonly mapError: (e: unknown) => BaseError;
  /**
   * The failure of an answer that is not ok, from its status and its JSON, or from its text when
   * it is not JSON (`json` is then `undefined`); also of an ok answer (2xx) that is not a JSON
   * object.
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

/**
 * Sends the JSON requests of the drivers with a client of their own, all the same way: through the
 * provider of the `http-client` area of `@leyyo/http` that the application attached
 * (`FetchProvider.create().attach()`, `AxiosProvider...`), never through `fetch` itself.
 */
export interface GraphHttp {
  /**
   * Posts a request and reads its JSON. Everything that fails, the body read included, is thrown
   * through `request.mapError`; an ok answer whose body is not a JSON object (nor empty) is given
   * to `request.failureOf` like an answer that is not ok.
   * @throws {DeveloperError} `leyyo.graphdb.http.missing-provider` when the application attached no
   * provider of the `http-client` area.
   */
  post(request: GraphHttpRequest): Promise<GraphHttpAnswer>;
  /**
   * The error class of `@leyyo/graphdb` for a failure of the `http-client` provider: a timeout is
   * `GraphTimeoutError`, a connection that failed or broke and a canceled request
   * `GraphUnavailableError`; `undefined` for anything else.
   */
  errorClassOf(e: unknown): GraphErrorClass | undefined;
}

/**
 * The longest time `setTimeout` waits (about 24.8 days); a request without a time limit uses it,
 * since a provider always takes one.
 */
const NO_LIMIT_MS = 2_147_483_647;

/** The errors of the `http-client` provider, by their class name, and the class they map to. */
const TRANSPORT_ERRORS: Readonly<Record<string, GraphErrorClass>> = {
  HttpClientTimeoutError: GraphTimeoutError,
  HttpClientNetworkError: GraphUnavailableError,
  HttpClientCanceledError: GraphUnavailableError,
};

/** The most of a failed answer's text that reaches its error (64 Ki characters). */
const MAX_FAILURE_TEXT_LENGTH = 65_536;

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

/** Sends through the `http-client` provider; `@leyyo/http` is loaded only on the first request. */
class GraphHttpImpl implements GraphHttp {
  async post(request: GraphHttpRequest): Promise<GraphHttpAnswer> {
    const http = await import('@leyyo/http');
    const sender = this._sender(http.HttpClientProvider);
    const url = String(request.url);
    const timeoutMs =
      request.timeoutMs ??
      this._defaultTimeoutMs(sender, http.HttpClientDefaultConfig) ??
      NO_LIMIT_MS;
    // One deadline for the headers and the body, whatever the library limits by its own timeout.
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
    let reply: HttpClientReply;
    try {
      const sending = Promise.resolve().then(() => {
        if (signal.aborted) {
          throw errorOfAbort();
        }
        return sender.send({
          method: 'POST',
          url,
          headers: request.headers,
          body: ENCODER.encode(request.body),
          timeoutMs,
          signal,
          // A graph query may answer with much; only a limit the application set applies.
          maxResponseBytes: sender.maxResponseBytes ?? Number.MAX_SAFE_INTEGER,
        });
      });
      reply = await Promise.race([sending, canceled.promise]);
    } catch (e) {
      // The provider saw the deadline as a cancel; it is the time limit.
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

  errorClassOf(e: unknown): GraphErrorClass | undefined {
    return e instanceof Error ? TRANSPORT_ERRORS[e.name] : undefined;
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
          hint: 'The drivers of ArcadeDB and Neptune send their requests through the http-client provider of @leyyo/http that the application chose; they never call fetch themselves.',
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

/**
 * The class behind `graphHttp`, kept under its old name so code written against the former class
 * export still compiles and runs. New code uses the instance `graphHttp` and the interface
 * `GraphHttp`; the value goes away in the next major.
 */
export const GraphHttp: new () => GraphHttp = GraphHttpImpl;

/** The HTTP requests of the drivers with a client of their own. */
export const graphHttp: GraphHttp = new GraphHttpImpl();
