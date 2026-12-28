import './leyyo/guard.ts';
import './literals.ts';

export {
  GRAPHDB_DEFAULT_NAME,
  GRAPHDB_DEFAULT_QUERY_TIMEOUT_MS,
  GRAPHDB_DEFAULT_STREAM_BATCH_ROWS,
  GRAPHDB_DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  GraphdbBase,
  type GraphdbBaseLeyyo,
  type GraphdbOpenOptions,
  type GraphdbSettings,
  type GraphdbStreamOptions,
  type GraphExecutor,
  type GraphNativeTransaction,
  type GraphParams,
  type GraphResult,
  type GraphTransaction,
  type GraphTransactionOptions,
} from './base.ts';
export { GRAPHDB_CONFIG, GraphdbConfig } from './config/graphdb.config.ts';
export {
  GraphdbConnectionScopeItems,
  type GraphdbConnectionScope,
} from './graphdb-connection-scope.ts';
export { GraphdbPoolConfig, GraphdbServerConfig } from './config/server-config.dto.ts';
export type { GraphdbPoolOptions, GraphdbServerOptions } from './server.ts';
export { GraphAuthenticationError } from './graph-authentication.error.ts';
export { GraphConflictError } from './graph-conflict.error.ts';
export { GraphConstraintError } from './graph-constraint.error.ts';
export { GraphDatabaseError } from './graph-database.error.ts';
export { GraphQueryError } from './graph-query.error.ts';
export { GraphQuotaError } from './graph-quota.error.ts';
export { GraphTimeoutError } from './graph-timeout.error.ts';
export { GraphUnavailableError } from './graph-unavailable.error.ts';
export type { GraphErrorClass } from './base.ts';
export { GraphHost } from './host.ts';
export {
  graphHttp,
  type GraphHttp,
  type GraphHttpAnswer,
  type GraphHttpClient,
  type GraphHttpClientOptions,
  type GraphHttpRequest,
} from './http.ts';
export type { GraphdbHook } from './hooks.ts';
export type { SecretDigest, SourceClosed, SourceOpened } from '@leyyo/core';
export { InjectGraph } from './inject.ts';
export {
  graphdbMetrics,
  type GraphdbMetrics,
  type GraphOperation,
  type OperationResult,
} from './metrics.ts';
export { graphs, type GraphdbBaseClass, type GraphPool } from './pool.ts';
export { GraphdbSetup, type GraphdbFactory, type GraphdbSetupLeyyo } from './setup.ts';
