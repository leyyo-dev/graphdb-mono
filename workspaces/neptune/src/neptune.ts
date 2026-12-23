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
import { awsCredentials } from '@leyyo/cloud-aws';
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
 * The openCypher queries of the records (`getRecord`, `setRecordIf`): a `(:LeyyoRecord {key, value})`
 * node per key. Neptune has no unique constraints, so each write checks and writes in one request,
 * which is one transaction: Neptune runs a mutation query with locks on what it reads (serializable,
 * range locks against phantoms), so of two requests that read the same record (or its absence) and
 * write it, one waits or fails with `ConcurrentModificationException` (`false`).
 */
const RECORD_QUERIES = {
  read: 'MATCH (r:LeyyoRecord {key: $key}) RETURN r.value AS value',
  create:
    'OPTIONAL MATCH (e:LeyyoRecord {key: $key}) WITH e WHERE e IS NULL ' +
    'CREATE (r:LeyyoRecord {key: $key, value: $next}) RETURN count(r) AS written',
  update:
    'MATCH (r:LeyyoRecord {key: $key}) WHERE r.value = $expected ' +
    'SET r.value = $next RETURN count(r) AS written',
  remove:
    'MATCH (r:LeyyoRecord {key: $key}) WHERE r.value = $expected ' +
    'DELETE r RETURN count(*) AS written',
} as const;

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
      // Options given in code are checked at attach; a config section when it is read.
      this._checkTransport(settings.options);
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: GraphdbNeptuneConf): GraphdbNeptuneOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660): off loopback the
   * `url` must be `https://` (or `wss://`) with the certificate verified, unless the connection has
   * an exception (`insecure`). SigV4 keeps the secret key, but the queries and their answers would
   * go plain.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  private _checkTransport(options: GraphdbNeptuneConf): void {
    this.checkTransport(options, {
      tls: /^(https|wss):/i.test(options.url) ? 'verified' : 'none',
      hasCredentials: options.isIam === true,
      setting: 'GRAPHDB_NEPTUNE_URL (https://), or GRAPHDB_NEPTUNE_INSECURE_REASON',
    });
  }

  protected async open(signal?: AbortSignal): Promise<NeptuneClient> {
    const options = this.resolved();
    this._checkRegion(options);
    const { url, isIam, region, insecure } = options;
    const queryTimeoutMs = this.queryTimeoutOf(options);
    const client = new NeptuneClient({
      url,
      name: this.name,
      insecure,
      ...(region === undefined ? {} : { region }),
      ...(isIam === true ? { credentials: this._credentialsOf(options) } : {}),
      ...(queryTimeoutMs === undefined ? {} : { timeoutMs: queryTimeoutMs }),
      mapError: (e, op) => this.mapError(e, op),
    });
    await client.openCypher(this.pingQuery, undefined, { op: 'connect', signal });
    return client;
  }

  protected shut(): Promise<void> {
    return Promise.resolve();
  }

  protected run<R>(native: NeptuneClient, query: string, params?: GraphParams): Promise<R[]> {
    return native.openCypher<R>(query, params, { op: 'execute' });
  }

  /**
   * Neptune answers an openCypher query whole over HTTPS (no cursor): the answer is read whole and
   * its rows given one by one; the errors of the client name the operation `stream`.
   * @yields {R} Each row of the answer.
   */
  protected override async *streamRows<R>(
    native: NeptuneClient,
    query: string,
    params?: GraphParams,
  ): AsyncGenerator<R, void, undefined> {
    yield* await native.openCypher<R>(query, params, { op: 'stream' });
  }

  protected async readRecord(native: NeptuneClient, key: string): Promise<string | undefined> {
    const rows = await native.openCypher<{ value: unknown }>(
      RECORD_QUERIES.read,
      { key },
      { op: 'get-record' },
    );
    const value = rows[0]?.value;
    return typeof value === 'string' ? value : undefined;
  }

  /** Checks and writes in one request (`RECORD_QUERIES`); a concurrent writer is a conflict. */
  protected async writeRecordIf(
    native: NeptuneClient,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    if (expected === undefined && next === undefined) {
      // Removing a missing record: nothing to write, true while it is still missing.
      return (await this.readRecord(native, key)) === undefined;
    }
    const query =
      expected === undefined
        ? RECORD_QUERIES.create
        : next === undefined
          ? RECORD_QUERIES.remove
          : RECORD_QUERIES.update;
    const rows = await native.openCypher<{ written: unknown }>(
      query,
      {
        key,
        ...(expected === undefined ? {} : { expected }),
        ...(next === undefined ? {} : { next }),
      },
      { op: 'set-record' },
    );
    const written = rows[0]?.written;
    return typeof written === 'number' && written > 0;
  }

  protected errorClassOf(e: unknown): GraphErrorClass | undefined {
    if (this._isFailure(e)) {
      return (e.code === undefined ? undefined : CODES[e.code]) ?? STATUSES[e.status];
    }
    // A timeout or a broken connection of @leyyo/http is mapped in the base.
    if (e instanceof Error && e.name === 'CredentialsProviderError') {
      return GraphAuthenticationError;
    }
    return undefined;
  }

  /**
   * The credentials of SigV4: the given provider, else those the credential options name
   * (`@leyyo/cloud-aws`), the default chain of the AWS SDK without any; the SDK's providers are
   * loaded on the first request.
   * @throws {DeveloperError} `leyyo.cloud.aws.*` when the credential options don't fit together.
   */
  private _credentialsOf(options: GraphdbNeptuneOptions): NeptuneCredentialProvider {
    return options.credentials ?? awsCredentials.providerOf(options);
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
          connection: this.name,
          driver: this.tech,
          hint: 'With isIam every request is signed with SigV4, and the signature names the AWS region of the cluster.',
          fix: "Give the region in the options, GraphdbNeptune.configure({ url, isIam: true, region: 'eu-west-1' }), or set GRAPHDB_NEPTUNE_REGION (or AWS_REGION) for the config.",
        },
      );
    }
  }
}
