import { metricFactory, testResets, type MetricCounter, type MetricHistogram } from '@leyyo/core';

/** An operation of a graph connection that is measured. */
export type GraphOperation =
  'connect' | 'execute' | 'stream' | 'ping' | 'transaction' | 'get-record' | 'set-record';

/**
 * How an operation ended; `conflict` for a `GraphConflictError` or a `GraphConstraintError` (409),
 * `error` for any other error.
 */
export type OperationResult = 'ok' | 'conflict' | 'error';

/**
 * The Prometheus metrics of the graph connections, created through `metricFactory` of
 * `@leyyo/core` at their first use. Nothing is measured until the application plugs a metrics
 * package into the core.
 */
export interface GraphdbMetrics {
  /** Counts an operation by how it ended and records how long it took. */
  measured(connection: string, op: GraphOperation, result: OperationResult, seconds: number): void;
  /** Only for tests: forgets the metrics; they are created again at their first use. */
  $testReset(): void;
}

class GraphdbMetricsImpl implements GraphdbMetrics {
  private _operations: MetricCounter | undefined;
  private _duration: MetricHistogram | undefined;

  measured(connection: string, op: GraphOperation, result: OperationResult, seconds: number): void {
    this._operationsMetric().inc({ connection, op, result });
    this._durationMetric().observe({ connection, op }, seconds);
  }

  $testReset(): void {
    this._operations = undefined;
    this._duration = undefined;
  }

  /** `graphdb_operations_total`, created at its first use. */
  private _operationsMetric(): MetricCounter {
    this._operations ??= metricFactory.createCounter({
      name: 'graphdb_operations_total',
      help: 'Operations of a graph connection, by how they ended',
      labelNames: ['connection', 'op', 'result'],
    });
    return this._operations;
  }

  /** `graphdb_operation_duration_seconds`, created at its first use. */
  private _durationMetric(): MetricHistogram {
    this._duration ??= metricFactory.createHistogram({
      name: 'graphdb_operation_duration_seconds',
      help: 'How long an operation of a graph connection took',
      labelNames: ['connection', 'op'],
    });
    return this._duration;
  }
}

/** The metrics of the graph connections of the process. */
export const graphdbMetrics: GraphdbMetrics = new GraphdbMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.graphdb.metrics', () => {
  graphdbMetrics.$testReset();
});
