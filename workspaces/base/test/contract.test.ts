import { connections } from '@leyyo/core';
import {
  GraphHost,
  GraphUnavailableError,
  graphdbMetrics,
  graphs,
  InjectGraph,
} from '@leyyo/graphdb';
import { dataSourceContractSuite } from '@leyyo/test/vitest';
import { FakeDatabase, fakeLibraryError } from './fake.ts';

// The contract of a data source area (the leyyo `dsr` rule), through the fake driver.
dataSourceContractSuite(9, {
  area: 'graphdb',
  tech: 'fake',
  pool: graphs,
  // The contract opens every connection at bootstrap: eager, as before connections opened on their
  // first call (broker-308); the lazy open is covered by graphdb-t164 and the tests after it.
  setup: (name) => FakeDatabase.create(name).configure({ url: 'fake://', eager: true }),
  bare: (name) => FakeDatabase.create(name),
  host: () => new GraphHost(),
  operate: (db) => db.execute('RETURN 1'),
  unavailable: GraphUnavailableError,
  failOpen: (db, isFailing) => {
    (db as FakeDatabase).failOpen = isFailing
      ? fakeLibraryError('unavailable', 'refused')
      : undefined;
  },
  drop: (db, isDropped) => {
    (db as FakeDatabase).isDropped = isDropped;
  },
  inject: (name) => InjectGraph(name),
  infra: true,
  reset: () => {
    connections.$testReset();
    // Forgets the metrics; they are created again at their first use.
    graphdbMetrics.$testReset();
  },
});
