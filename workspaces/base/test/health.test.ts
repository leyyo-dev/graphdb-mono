import { afterEach, describe, expect, it } from 'vitest';
import { config } from '@leyyo/core';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import { GraphHost, graphdbMetrics, graphs } from '@leyyo/graphdb';
import { FakeDatabase } from './fake.ts';

afterEach(() => {
  graphs.$testReset();
  graphdbMetrics.$testReset();
  health.$testReset();
  config.$testReset();
});

describe('[5.1] health checks', () => {
  it('[5.1.1] every connection gets a non-critical check once @leyyo/app-infra is loaded', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const main = FakeDatabase.create('main').configure({ url: 'fake://' }).attach();
    const host = new GraphHost();
    await host.connect();
    expect((await health.check()).components['graphdb-main']).toMatchObject({
      status: 'UP',
      critical: false,
    });
    await main.close();
    await host.close();
  });
});
