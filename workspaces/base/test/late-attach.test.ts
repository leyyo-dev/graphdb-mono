import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  type BaseError,
  config,
  connections,
  Injectable,
  OnBootstrap,
  testResets,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { GraphHost, graphs, GraphUnavailableError } from '@leyyo/graphdb';
import { FakeDatabase } from './fake.ts';

afterEach(async () => {
  connections.$testReset();
  graphs.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

/** What the application's bootstrap hook of a test does; set by the test before the start. */
const steps: { bootstrap: () => Promise<void> | void } = {
  bootstrap: () => undefined,
};

/** An application class whose bootstrap hook runs after `GraphHost` opened the connections. */
@Injectable()
class AppSetup {
  @OnBootstrap({ after: [GraphHost] })
  async attach(): Promise<void> {
    await steps.bootstrap();
  }
}

function load(env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source(env, 'env')] });
}

describe('graph connections attached after the host took its list (record-39)', () => {
  test('[graphdb-t232] a connection attached in a bootstrap hook after the host has its health check, opens on its first call and closes at shutdown', async () => {
    const infra = testTool.infra();
    load();
    let late: FakeDatabase | undefined;
    steps.bootstrap = () => {
      late = FakeDatabase.create('late').configure({ url: 'fake://', eager: false }).attach();
    };
    const lifecycle = testTool.lifecycle([GraphHost, AppSetup]);
    await lifecycle.start();
    try {
      assert.ok(late !== undefined);
      assert.equal(late.isConnected, false);
      assert.equal(connections.find('graphdb', 'late')?.isIdle, true);
      assert.ok(infra.checks.has('graphdb-late'));
      await late.ping();
      assert.equal(late.isConnected, true);
      assert.equal(late.opened.length, 1);
    } finally {
      await lifecycle.stop();
    }
    assert.equal(late.isConnected, false);
  });

  test('[graphdb-t233] an eager connection attached in a bootstrap hook that cannot open fails the start with GraphUnavailableError', async () => {
    load({ CONNECTIONS_START_TRIES: '1' });
    steps.bootstrap = () => {
      const late = FakeDatabase.create('late').configure({ url: 'fake://', eager: true }).attach();
      late.failOpen = new GraphUnavailableError({
        connection: late.name,
        driver: late.tech,
        op: 'connect',
      });
    };
    const lifecycle = testTool.lifecycle([GraphHost, AppSetup]);
    const error = (await testTool.rejectionOf(lifecycle.start())) as BaseError;
    testMatch.like(error.params, { target: 'GraphHost', member: 'connectLate' });
    assert.ok(error.$causes[0] instanceof GraphUnavailableError, String(error.$causes[0]));
    assert.equal(lifecycle.state, 'failed');
  });
});
