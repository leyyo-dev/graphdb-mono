import { DeveloperError } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabase,
  GraphQueryError,
  GraphSetup,
  GraphUnavailableError,
  type GraphErrorClass,
  type GraphOptions,
  type GraphParams,
  type GraphSetupOptions,
} from '@leyyo/graphdb';
import { NeptuneClient, type NeptuneCredentialProvider, type NeptuneFailure } from './client.ts';

/** The options of `.neptune(...)`. */
export interface NeptuneOptions {
  /** Signs every request with SigV4; the cluster has IAM authentication on. */
  readonly isIam?: boolean;
  /** The region of the cluster; required with `isIam`. */
  readonly region?: string;
  /**
   * Where the credentials come from with `isIam`; the default chain of the AWS SDK (environment,
   * profile, web identity, container and instance roles) when missing. Never a key in the config.
   */
  readonly credentials?: NeptuneCredentialProvider;
}

/** Options a Neptune setup collects, by setup method. */
export interface NeptuneSetupOptions extends GraphSetupOptions {
  readonly neptune?: NeptuneOptions;
}

/** The setup of `NeptuneDatabase`: `.graph(...)`, `.neptune(...)`, `.attach()`. */
export class NeptuneSetup extends GraphSetup<NeptuneDatabase, GraphOptions, NeptuneSetupOptions> {
  /** The options of Neptune: IAM authentication and its region. */
  neptune(options: NeptuneOptions): this {
    return this.set('neptune', options);
  }
}

/** Codes of Neptune's answers. */
const CODES: Readonly<Record<string, GraphErrorClass>> = {
  ConstraintViolationException: GraphConstraintError,
  ConcurrentModificationException: GraphConflictError,
  AccessDeniedException: GraphAuthenticationError,
  MissingAuthenticationTokenException: GraphAuthenticationError,
  InvalidAccessKeyIdException: GraphAuthenticationError,
  ExpiredTokenException: GraphAuthenticationError,
  MalformedQueryException: GraphQueryError,
  BadRequestException: GraphQueryError,
  InvalidParameterException: GraphQueryError,
  MissingParameterException: GraphQueryError,
  InvalidArgumentException: GraphQueryError,
  UnsupportedOperationException: GraphQueryError,
  TimeLimitExceededException: GraphUnavailableError,
  ThrottlingException: GraphUnavailableError,
  TooManyRequestsException: GraphUnavailableError,
  ServerShutdownException: GraphUnavailableError,
};

/** HTTP statuses of an answer whose code tells nothing. */
const STATUSES: Readonly<Record<number, GraphErrorClass>> = {
  401: GraphAuthenticationError,
  403: GraphAuthenticationError,
  408: GraphUnavailableError,
  429: GraphUnavailableError,
  502: GraphUnavailableError,
  503: GraphUnavailableError,
  504: GraphUnavailableError,
};

/**
 * An AWS Neptune cluster through its openCypher HTTPS endpoint:
 * `NeptuneDatabase.create('kg').graph({ url }).neptune({ isIam: true, region }).attach()`.
 * Queries are openCypher with `$name` parameters; the rows are the `results` of the answer.
 * `native` is a `NeptuneClient`. Requests are single HTTPS calls without a login, so `pool`,
 * `connectTimeoutMs`, `user` and `password` are not used.
 */
export class NeptuneDatabase extends GraphDatabase<NeptuneClient> {
  protected readonly pingQuery: string = 'RETURN 1';
  private readonly _graph: GraphOptions;
  private readonly _neptune: NeptuneOptions;

  /** The setup of a Neptune cluster. */
  static create(name?: string): NeptuneSetup {
    return new NeptuneSetup(name, (o, n) => new NeptuneDatabase(n, o));
  }

  /** @throws {DeveloperError} `leyyo.graphdb.neptune.missing-region` with `isIam` and no region. */
  protected constructor(name: string | undefined, options: Readonly<NeptuneSetupOptions>) {
    super('neptune', name);
    // attach() checks that .graph(...) was called.
    this._graph = options.graph ?? { url: '' };
    this._neptune = options.neptune ?? {};
    if (this._neptune.isIam === true && this._neptune.region === undefined) {
      throw new DeveloperError(
        'leyyo.graphdb.neptune.missing-region',
        'Neptune with IAM authentication needs .neptune({ region })',
        { database: this.name },
      );
    }
  }

  protected async open(): Promise<NeptuneClient> {
    const { isIam, region } = this._neptune;
    const client = new NeptuneClient({
      url: this._graph.url,
      ...(region === undefined ? {} : { region }),
      ...(isIam === true ? { credentials: await this._credentialsOf() } : {}),
      ...(this._graph.queryTimeoutMs === undefined
        ? {}
        : { timeoutMs: this._graph.queryTimeoutMs }),
      mapError: (e, op) => this.mapError(e, op),
    });
    await client.openCypher(this.pingQuery, undefined, { op: 'connect' });
    return client;
  }

  protected shut(): Promise<void> {
    return Promise.resolve();
  }

  protected run<R>(native: NeptuneClient, query: string, params?: GraphParams): Promise<R[]> {
    return native.openCypher<R>(query, params, { op: 'execute' });
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (this._isFailure(e)) {
      return (e.code === undefined ? undefined : CODES[e.code]) ?? STATUSES[e.status];
    }
    if (e instanceof Error) {
      // fetch fails with a TypeError for a network failure; AbortSignal.timeout with a TimeoutError.
      return e.name === 'TimeoutError' || e.name === 'AbortError' || e.message === 'fetch failed'
        ? GraphUnavailableError
        : e.name === 'CredentialsProviderError'
          ? GraphAuthenticationError
          : undefined;
    }
    return undefined;
  }

  /**
   * The credentials of SigV4: the given provider, or the default chain of the AWS SDK, loaded only
   * then (it is large).
   */
  private async _credentialsOf(): Promise<NeptuneCredentialProvider> {
    if (this._neptune.credentials !== undefined) {
      return this._neptune.credentials;
    }
    const { defaultProvider } = await import('@aws-sdk/credential-provider-node');
    return defaultProvider();
  }

  /** Whether a value is a failed answer of Neptune. */
  private _isFailure(e: unknown): e is NeptuneFailure {
    return typeof e === 'object' && e !== null && !(e instanceof Error) && 'status' in e;
  }
}
