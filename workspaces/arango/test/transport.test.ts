import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { graphs } from '@leyyo/graphdb';
import { GraphdbArango } from '@leyyo/graphdb-arango';
import { GRAPHDB_ARANGO_CONFIG } from '@leyyo/graphdb-arango';

afterEach(() => {
  graphs.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
});

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

/** The error code of attaching a connection named `name` with `options` and `native`. */
function refusalOf(options: object, native?: object, name = 'main'): string | undefined {
  return testTool.codeOf(() => {
    const setup = GraphdbArango.create(name).configure(options as never);
    (native === undefined ? setup : setup.native(native)).attach();
  });
}

describe('transport policy (common-1660)', () => {
  test('[graphdb-t184] off loopback no TLS or an unchecked certificate is refused at attach in production; the defaults go', () => {
    load('production');
    for (const [options, native] of [
      [{ url: 'http://graph.internal:8529', user: 'u', password: 'p' }, undefined],
      [
        { url: 'https://graph.internal:8529' },
        { agentOptions: { connect: { rejectUnauthorized: false } } },
      ],
    ] as const) {
      assert.equal(
        refusalOf(options, native),
        'leyyo.core.transport.refused',
        JSON.stringify(options),
      );
      graphs.$testReset();
    }
    assert.equal(
      refusalOf(
        { url: 'https://graph.internal:8529', user: 'u', password: 'p' },
        undefined,
        'verified',
      ),
      undefined,
    );
    assert.equal(
      refusalOf(
        { url: 'https://graph.internal:8529' },
        { agentOptions: { connect: { ca: 'a private CA' } } },
        'own-ca',
      ),
      undefined,
    );
    assert.equal(
      refusalOf({ url: 'http://127.0.0.1:8529', user: 'u', password: 'p' }, undefined, 'loopback'),
      undefined,
    );
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[graphdb-t185] an exception with a reason is accepted in production, from the options or GRAPHDB_ARANGO_INSECURE_REASON', () => {
    load('production', {
      GRAPHDB_ARANGO_URL: 'http://graph.internal:8529',
      GRAPHDB_ARANGO_INSECURE_REASON: 'mTLS by the mesh',
    });
    GraphdbArango.create().configure(GRAPHDB_ARANGO_CONFIG).attach().$leyyo.options();
    assert.equal(
      refusalOf(
        { url: 'http://graph.internal:8529', insecure: { reason: 'a closed network' } },
        undefined,
        'other',
      ),
      undefined,
    );
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'arango', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'arango', name: 'other', tls: 'none', reason: 'a closed network' },
    ]);
    assert.equal(
      refusalOf(
        { url: 'http://graph.internal:8529', insecure: { reason: '' } },
        undefined,
        'blank',
      ),
      'leyyo.core.transport.no-reason',
    );
  });
});
