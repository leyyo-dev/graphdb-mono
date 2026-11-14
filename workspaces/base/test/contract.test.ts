import { connections } from '@leyyo/core';
import '@leyyo/app-infra';
import { health, metrics, MetricsService } from '@leyyo/app-infra';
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
  setup: (name) => FakeDatabase.create(name).configure({ url: 'fake://' }),
  bare: (name) => FakeDatabase.create(name),
  host: () => new GraphHost(),
  operate: (db) => db.execute('RETURN 1'),
  unavailable: GraphUnavailableError,
  failOpen: (db, isFailing) => {
    (db as FakeDatabase).failOpen = isFailing
      ? fakeLibraryError('unavailable', 'refused')
      : undefined;
  },
  health,
  inject: (name) => InjectGraph(name),
  metrics: {
    service: () => new MetricsService(),
    attach: (service) => {
      graphdbMetrics.attach(service);
    },
    render: (service) => service.render(),
  },
  reset: () => {
    connections.$testReset();
    health.$testReset();
    // The host attaches the metrics to the service of the process; forget them on both sides.
    metrics.registry.clear();
    graphdbMetrics.$testReset();
  },
});
