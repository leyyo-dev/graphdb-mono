import type { BaseError } from '@leyyo/core';

/** One JSON request of a driver whose client speaks HTTP itself (ArcadeDB, Neptune). */
export interface GraphHttpRequest {
  /** Where the request goes. */
  readonly url: string | URL;
  /** Its headers, the content type and the authorization included. */
  readonly headers: Readonly<Record<string, string>>;
  /** Its body. */
  readonly body: string;
  /** How long the request, its body included, may take. */
  readonly timeoutMs?: number | undefined;
  /**
   * Turns what failed into the error to throw: an error of `fetch` (the connection, the timeout),
   * or the failure that `failureOf` made of an answer that is not ok.
   */
  readonly mapError: (e: unknown) => BaseError;
  /**
   * The failure of an answer that is not ok, from its status and its JSON, or from its text when
   * it is not JSON (`json` is then `undefined`).
   */
  readonly failureOf: (
    status: number,
    json: Record<string, unknown> | undefined,
    text: string,
  ) => unknown;
}

/** An answer that is ok: its JSON (`{}` when empty or not JSON) and the response. */
export interface GraphHttpAnswer {
  readonly json: Record<string, unknown>;
  readonly response: Response;
}

/** Sends the JSON requests of the drivers with a client of their own, all the same way. */
export interface GraphHttp {
  /**
   * Posts a request and reads its JSON. Everything that fails, the body read included, is thrown
   * through `request.mapError`.
   */
  post(request: GraphHttpRequest): Promise<GraphHttpAnswer>;
}

/**
 *
 */
class GraphHttpImpl implements GraphHttp {
  async post(request: GraphHttpRequest): Promise<GraphHttpAnswer> {
    let response: Response;
    let text: string;
    try {
      response = await fetch(request.url, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        ...(request.timeoutMs === undefined
          ? {}
          : { signal: AbortSignal.timeout(request.timeoutMs) }),
      });
      // The body may fail too: the connection breaks or the timeout ends while it is read.
      text = await response.text();
    } catch (e) {
      throw request.mapError(e);
    }
    const json = this._jsonOf(text);
    if (!response.ok) {
      throw request.mapError(request.failureOf(response.status, json, text));
    }
    return { json: json ?? {}, response };
  }

  /** The JSON object of a body; `{}` when it is empty, `undefined` when it is not an object. */
  private _jsonOf(text: string): Record<string, unknown> | undefined {
    if (text === '') {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(text);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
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
