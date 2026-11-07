import type { BaseError } from '@leyyo/core';
import type { GraphParams } from '@leyyo/graphdb';
import { Sha256 } from '@aws-crypto/sha256-js';
import { SignatureV4 } from '@smithy/signature-v4';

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
  /** Turns a failure of a request (a `NeptuneFailure`, an error of `fetch`) into an error class. */
  readonly mapError: (e: unknown, op: string) => BaseError;
}

/**
 * The client of Neptune's openCypher HTTPS endpoint, the `native` of `NeptuneDatabase`. It signs
 * its requests with SigV4 when it has credentials, and throws the error classes of
 * `@leyyo/graphdb` already.
 */
export class NeptuneClient {
  /** The endpoint. */
  readonly url: string;
  private readonly _options: NeptuneClientOptions;
  private readonly _signer: SignatureV4 | undefined;

  /** Takes the endpoint and how to sign; `NeptuneDatabase` creates it. */
  constructor(options: NeptuneClientOptions) {
    this._options = options;
    this.url = options.url.replace(/\/+$/, '');
    this._signer =
      options.credentials === undefined || options.region === undefined
        ? undefined
        : new SignatureV4({
            service: 'neptune-db',
            region: options.region,
            credentials: options.credentials,
            sha256: Sha256,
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
    const answer = await this._send('/openCypher', form.toString(), options.op ?? 'openCypher');
    const results = (answer as { results?: unknown }).results;
    return Array.isArray(results) ? (results as R[]) : [];
  }

  /** Sends one request, signed when there are credentials, throwing a mapped error for a failure. */
  private async _send(path: string, body: string, op: string): Promise<unknown> {
    let response: Response;
    try {
      const target = new URL(`${this.url}${path}`);
      const headers = await this._headersOf(target, body);
      response = await fetch(target, {
        method: 'POST',
        headers,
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
      json = { detailedMessage: text };
    }
    if (!response.ok) {
      const { code, detailedMessage, requestId } = json as Omit<NeptuneFailure, 'status'>;
      const failure: NeptuneFailure = {
        status: response.status,
        ...(typeof code === 'string' ? { code } : {}),
        ...(typeof detailedMessage === 'string' ? { detailedMessage } : {}),
        ...(typeof requestId === 'string' ? { requestId } : {}),
      };
      throw this._options.mapError(failure, op);
    }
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
    const signed = await this._signer.sign({
      method: 'POST',
      protocol: target.protocol,
      hostname: target.hostname,
      ...(target.port === '' ? {} : { port: Number(target.port) }),
      path: target.pathname,
      query: {},
      headers,
      body,
    });
    return signed.headers;
  }
}
