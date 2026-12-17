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
  // The contract opens every connection at bootstrap: eager; `lazy` tests the open on the first
  // call (dsr.3.8), graphdb-t164 and graphdb-t165 what is the area's own.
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
  lazy: {
    setup: (name) => FakeDatabase.create(name).configure({ url: 'fake://' }),
    native: (db) => db.native,
    hold: (db) => {
      let release = (): void => undefined;
      (db as FakeDatabase).openGate = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        release();
      };
    },
  },
  reset: () => {
    connections.$testReset();
    // Forgets the metrics; they are created again at their first use.
    graphdbMetrics.$testReset();
  },
});
