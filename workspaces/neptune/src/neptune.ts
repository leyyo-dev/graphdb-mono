import { DeveloperError, type HookSet } from '@leyyo/core';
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
  type GraphParams,
  type GraphdbSettings,
  type GraphdbHook,
} from '@leyyo/graphdb';
import {
  GraphdbNeptuneConfig,
  type GraphdbNeptuneConf,
  type GraphdbNeptuneOptions,
} from './config/neptune.config.ts';
import { NeptuneClient, type NeptuneCredentialProvider, type NeptuneFailure } from './client.ts';

/** The setup of `GraphdbNeptune`: `.configure(...)` and `.attach()`; it takes no `.native(...)`. */
export class GraphdbNeptuneSetup extends GraphdbSetup<
  GraphdbNeptune,
  GraphdbNeptuneOptions,
  GraphdbNeptuneConf
> {}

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
  TimeLimitExceededException: GraphTimeoutError,
  ThrottlingException: GraphQuotaError,
  TooManyRequestsException: GraphQuotaError,
  ServerShutdownException: GraphUnavailableError,
};

/** HTTP statuses of an answer whose code tells nothing. */
const STATUSES: Readonly<Record<number, GraphErrorClass>> = {
  401: GraphAuthenticationError,
  403: GraphAuthenticationError,
  408: GraphTimeoutError,
  429: GraphQuotaError,
  502: GraphUnavailableError,
  503: GraphUnavailableError,
  504: GraphTimeoutError,
};

/**
 * An AWS Neptune cluster through its openCypher HTTPS endpoint:
 * `GraphdbNeptune.create().configure(GRAPHDB_NEPTUNE_CONFIG).attach()` reads `GRAPHDB_NEPTUNE_*`,
 * `.configure({ url, isIam: true, region })` takes the options.
 * Queries are openCypher with `$name` parameters; the rows are the `results` of the answer.
 * `native` is a `NeptuneClient`. Requests are single HTTPS calls without a login, so there is no
 * user, password, pool or connect timeout.
 */
export class GraphdbNeptune extends GraphdbBase<
  NeptuneClient,
  GraphdbNeptuneOptions,
  GraphdbNeptuneConf
> {
  protected readonly pingQuery: string = 'RETURN 1';

  /** The setup of a Neptune cluster. */
  static create(name?: string): GraphdbNeptuneSetup {
    return new GraphdbNeptuneSetup(
      name,
      (settings, n, _native, hooks) => new GraphdbNeptune(n, settings, hooks),
      GraphdbNeptuneConfig,
    );
  }

  /** @throws {DeveloperError} `leyyo.graphdb.neptune.missing-region` with `isIam` and no region. */
  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbNeptuneOptions, GraphdbNeptuneConf>,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super('neptune', name, settings, undefined, hooks);
    if ('options' in settings) {
      this._checkRegion(settings.options);
    }
  }

  protected async open(): Promise<NeptuneClient> {
    const options = this.resolved();
    this._checkRegion(options);
    const { url, isIam, region } = options;
    const queryTimeoutMs = this.queryTimeoutOf(options);
    const client = new NeptuneClient({
      url,
      ...(region === undefined ? {} : { region }),
      ...(isIam === true ? { credentials: await this._credentialsOf() } : {}),
      ...(queryTimeoutMs === undefined ? {} : { timeoutMs: queryTimeoutMs }),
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
      // AbortSignal.timeout fails one request with a TimeoutError; fetch fails with a TypeError for
      // a network failure ('fetch failed'), and so does reading a body whose connection broke
      // ('terminated').
      return e.name === 'TimeoutError'
        ? GraphTimeoutError
        : e.name === 'AbortError' || e.message === 'fetch failed' || e.message === 'terminated'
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
    const { credentials } = this.resolved();
    if (credentials !== undefined) {
      return credentials;
    }
    const { defaultProvider } = await import('@aws-sdk/credential-provider-node');
    return defaultProvider();
  }

  /** Whether a value is a failed answer of Neptune. */
  private _isFailure(e: unknown): e is NeptuneFailure {
    return typeof e === 'object' && e !== null && !(e instanceof Error) && 'status' in e;
  }

  /** @throws {DeveloperError} `leyyo.graphdb.neptune.missing-region` with `isIam` and no region. */
  private _checkRegion(options: GraphdbNeptuneConf): void {
    if (options.isIam === true && options.region === undefined) {
      throw new DeveloperError(
        'leyyo.graphdb.neptune.missing-region',
        'Neptune with IAM authentication needs a region',
        {
          database: this.name,
          hint: 'With isIam every request is signed with SigV4, and the signature names the AWS region of the cluster.',
          fix: "Give the region in the options, GraphdbNeptune.configure({ url, isIam: true, region: 'eu-west-1' }), or set GRAPHDB_NEPTUNE_REGION (or AWS_REGION) for the config.",
        },
      );
    }
  }
}
