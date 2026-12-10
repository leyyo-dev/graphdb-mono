import type { BaseError } from '@leyyo/core';
import { graphHttp, type GraphParams } from '@leyyo/graphdb';
import type { RequestSigner } from '@leyyo/http';
import { awsCredentials } from '@leyyo/cloud-aws';

const ENCODER = new TextEncoder();

/** AWS credentials, as the providers of the AWS SDK give them. */
export interface NeptuneCredentials {
  /** The access key id. */
  readonly accessKeyId: string;
  /** The secret access key. */
  readonly secretAccessKey: string;
  /** The session token of temporary credentials. */
  readonly sessionToken?: string;
}

/** Gives the credentials of a request; the AWS SDK's providers fit. */
export type NeptuneCredentialProvider = () => Promise<NeptuneCredentials>;

/** A failed answer of Neptune, the cause of the error it is mapped to. */
export interface NeptuneFailure {
  /** The HTTP status. */
  readonly status: number;
  /** The code of Neptune, e.g. `ConstraintViolationException`. */
  readonly code?: string;
  /** The message of Neptune. */
  readonly detailedMessage?: string;
  /** The id of the request, for AWS support. */
  readonly requestId?: string;
}

/** The options of one call of `NeptuneClient`. */
export interface NeptuneCallOptions {
  /** The operation an error names; the method's name when missing. */
  readonly op?: string;
  /** Cancels this call, including its response body. */
  readonly signal?: AbortSignal | undefined;
}

/** What `NeptuneClient` needs. */
export interface NeptuneClientOptions {
  /** The endpoint, e.g. `https://kg.cluster-xyz.eu-west-1.neptune.amazonaws.com:8182`. */
  readonly url: string;
  /** The region; signing with SigV4 needs it. */
  readonly region?: string;
  /** The credentials of SigV4; requests are not signed without them. */
  readonly credentials?: NeptuneCredentialProvider;
  /** How long a request may take. */
  readonly timeoutMs?: number;
  /** Turns a failure of a request (a `NeptuneFailure`, an error of the `http-client` provider) into an error class. */
  readonly mapError: (e: unknown, op: string) => BaseError;
}

/**
 * The client of Neptune's openCypher HTTPS endpoint, the `native` of `GraphdbNeptune`. It signs
 * its requests with SigV4 (`awsCredentials.signerOf` of `@leyyo/cloud-aws`) when it has
 * credentials, and throws the error classes of `@leyyo/graphdb` already.
 */
export class NeptuneClient {
  /** The endpoint. */
  readonly url: string;
  private readonly _options: NeptuneClientOptions;
  private readonly _signer: RequestSigner | undefined;

  /** Takes the endpoint and how to sign; `GraphdbNeptune` creates it. */
  constructor(options: NeptuneClientOptions) {
    this._options = options;
    this.url = options.url.replace(/\/+$/, '');
    this._signer =
      options.credentials === undefined || options.region === undefined
        ? undefined
        : awsCredentials.signerOf({
            credentials: options.credentials,
            region: options.region,
            service: 'neptune-db',
          });
  }

  /**
   * Runs an openCypher query with `$name` parameters and gives its `results`.
   * @throws {GraphQueryError} and the other error classes of `@leyyo/graphdb`.
   */
  async openCypher<R = Record<string, unknown>>(
    query: string,
    params?: GraphParams,
    options: NeptuneCallOptions = {},
  ): Promise<R[]> {
    const form = new URLSearchParams({ query });
    if (params !== undefined) {
      form.set('parameters', JSON.stringify(params));
    }
    const answer = await this._send(
      '/openCypher',
      form.toString(),
      options.op ?? 'openCypher',
      options.signal,
    );
    const results = answer['results'];
    return Array.isArray(results) ? (results as R[]) : [];
  }

  /** Sends one request, signed when there are credentials, throwing a mapped error for a failure. */
  private async _send(
    path: string,
    body: string,
    op: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    let target: URL;
    let headers: Record<string, string>;
    try {
      signal?.throwIfAborted();
      target = new URL(`${this.url}${path}`);
      headers = await this._headersOf(target, body);
    } catch (e) {
      throw this._options.mapError(e, op);
    }
    const { json } = await graphHttp.post({
      url: target,
      headers,
      body,
      timeoutMs: this._options.timeoutMs,
      signal,
      mapError: (e) => this._options.mapError(e, op),
      failureOf: (status, found, text) => {
        const { code, detailedMessage, requestId } = found ?? { detailedMessage: text };
        return {
          status,
          ...(typeof code === 'string' ? { code } : {}),
          ...(typeof detailedMessage === 'string' ? { detailedMessage } : {}),
          ...(typeof requestId === 'string' ? { requestId } : {}),
        } satisfies NeptuneFailure;
      },
    });
    return json;
  }

  /** The headers of a request, with the SigV4 signature when there are credentials. */
  private async _headersOf(target: URL, body: string): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      host: target.host,
    };
    if (this._signer === undefined) {
      return headers;
    }
    const signed = await this._signer({
      method: 'POST',
      url: target.href,
      headers,
      body: ENCODER.encode(body),
      isStreamBody: false,
    });
    return { ...headers, ...signed };
  }
}
