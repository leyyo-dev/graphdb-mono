import { config, Injectable, OnBootstrap, tasks } from '@leyyo/core';
import { GraphHost } from '@leyyo/graphdb';
import { migrateHooks } from '@leyyo/migrate';
import { graphdbMigrate } from './area.ts';
import { GraphdbMigrateConfig, GraphdbSeedConfig } from './config.ts';

/** The longest timeout a Node.js timer takes: the hooks wait as long as the steps take. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Applies the migrations at bootstrap when `GRAPHDB_MIGRATE_ON_START` is on: after `GraphHost`
 * registered the connections, before the ready stage. A connection with steps opens here, on the
 * first call of its run (a connection opens on its first call otherwise); one without steps stays
 * as it is. With it off, it checks them
 * instead (`GRAPHDB_MIGRATE_SHOULD_CHECK`, on by default): a step the history has and the code
 * does not is a warning, so a pod of an older image says its schema is ahead of it. A run of
 * `leyyo run` skips both. Joins the
 * application when the package is imported.
 */
@Injectable()
export class GraphdbMigrateHost {
  /**
   * Applies the pending migrations of every attached connection, when asked to; the connections
   * with steps open for it. Checks them against the history otherwise.
   * @throws {BaseError} the error of a connection that cannot open, or of a failing step, which
   * stops the start.
   */
  @OnBootstrap({ after: [GraphHost], timeoutMs: MAX_TIMER_MS })
  async migrate(): Promise<void> {
    if (tasks.isTask) {
      return;
    }
    const options = config.get(GraphdbMigrateConfig);
    if (options.onStart) {
      await graphdbMigrate.migrate();
    } else if (options.shouldCheck) {
      await graphdbMigrate.check();
    }
  }
}

/**
 * Applies the seeds of `DEPLOY_ENV` at the end of bootstrap when `GRAPHDB_SEED_ON_START` is on:
 * after the migrations and every other bootstrap hook (but the seeds of the other areas), before the
 * ready stage. A run of `leyyo run` skips it. Joins the application when the package is imported.
 */
@Injectable()
export class GraphdbSeedHost {
  /** Applies the pending seeds of every attached connection, when asked to. */
  @OnBootstrap(migrateHooks.seedHook(() => GraphdbSeedHost, MAX_TIMER_MS))
  async seed(): Promise<void> {
    if (!tasks.isTask && config.get(GraphdbSeedConfig).onStart) {
      await graphdbMigrate.seed();
    }
  }
}
