import {
  connections,
  Injectable,
  logger,
  type Connection,
  OnBootstrap,
  OnShutdown,
  healthChecks,
} from '@leyyo/core';
import { GraphUnavailableError } from './graph-unavailable.error.ts';
import { graphs, type GraphPoolImpl } from './pool.ts';

const log = logger.named('leyyo.graphdb.GraphHost');

// The pool with the methods the package uses itself.
const databasePool = graphs as GraphPoolImpl;

/**
 * Puts the graph connections into the lifecycle: they open at bootstrap and close at shutdown.
 * Every connection gets a non-critical health check, `graphdb-<name>`, through `healthChecks` of
 * `@leyyo/core`; it runs once the application plugs a health package into the core. Joins the
 * application when the package is imported; never call it yourself.
 */
@Injectable()
export class GraphHost {
  /**
   * Attaches the setups left without `.attach()` and opens every connection; a required one that
   * fails stops the start, an optional one (`.optional()`) is tried again in the background.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    databasePool.verify();
    await Promise.all(
      databasePool.list().map((d) =>
        connections.open({
          area: 'graphdb',
          name: d.name,
          open: () => d.connect(),
          probe: () => (d.isConnected ? d.ping() : d.connect()),
          unavailable: () => new GraphUnavailableError({ database: d.name, op: 'down' }),
        }),
      ),
    );
    this._registerChecks();
  }

  /**
   * Closes every connection; one that fails to close does not keep the others open, and its error
   * is logged as a warning.
   */
  @OnShutdown()
  async close(): Promise<void> {
    connections.stop('graphdb');
    const list = databasePool.list();
    const results = await Promise.allSettled(list.map((d) => d.close()));
    results.forEach((r, index) => {
      if (r.status === 'rejected') {
        log.warn('A graph connection failed to close', r.reason, { database: list[index]?.name });
      }
    });
  }

  /** A non-critical check per connection, `graphdb-<name>`, registered once per process. */
  private _registerChecks(): void {
    for (const connection of databasePool.list()) {
      const name = `graphdb-${connection.name}`;
      if (!healthChecks.has(name)) {
        healthChecks.register({
          name,
          critical: false,
          ...this._connectionOf(connection.name),
          check: () => connection.ping(),
        });
      }
    }
  }

  /** The state of a connection for its health check, once it was opened. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('graphdb', name);
    return connection === undefined ? {} : { connection };
  }
}
