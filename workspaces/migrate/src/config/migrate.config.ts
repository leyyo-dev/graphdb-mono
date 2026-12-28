import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `GraphdbMigrateConfig`. */
export const GRAPHDB_MIGRATE_CONFIG = FQN.of('GraphdbMigrateConfig');

/** The FQN of `GraphdbSeedConfig`. */
export const GRAPHDB_SEED_CONFIG = FQN.of('GraphdbSeedConfig');

/** Whether the migrations of the graph databases run at start, `GRAPHDB_MIGRATE_*`. */
@Config(GRAPHDB_MIGRATE_CONFIG, { prefix: 'GRAPHDB_MIGRATE' })
export class GraphdbMigrateConfig {
  /**
   * `GRAPHDB_MIGRATE_ON_START` (`leyyo start --migrate`): applies the pending migrations of every
   * attached graph connection at bootstrap, before anything serves; a connection with steps opens
   * for it, also one that would open on its first call.
   */
  @Field('boolean')
  onStart = false;

  /**
   * `GRAPHDB_MIGRATE_SHOULD_CHECK`: with `onStart` off, reads the history of every attached
   * connection that has migrations at bootstrap, without the lock, and warns of a step the history has
   * and the code does not (a pod of an older image on a newer schema). It opens such a connection at
   * start; turn it off where a connection must stay closed until its first call.
   */
  @Field('boolean')
  shouldCheck = true;
}

/** Whether the seeds of the graph databases run at start, `GRAPHDB_SEED_*`. */
@Config(GRAPHDB_SEED_CONFIG, { prefix: 'GRAPHDB_SEED' })
export class GraphdbSeedConfig {
  /**
   * `GRAPHDB_SEED_ON_START` (`leyyo start --seed`): applies the pending seeds of `DEPLOY_ENV` on
   * every attached graph connection at the end of bootstrap, after the migrations, before anything
   * serves.
   */
  @Field('boolean')
  onStart = false;
}
