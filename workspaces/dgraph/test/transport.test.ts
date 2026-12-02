import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { graphs } from '@leyyo/graphdb';
import { GraphdbDgraph } from '@leyyo/graphdb-dgraph';
import { GRAPHDB_DGRAPH_CONFIG } from '@leyyo/graphdb-dgraph';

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
    const setup = GraphdbDgraph.create(name).configure(options as never);
    (native === undefined ? setup : setup.native(native as never)).attach();
  });
}

describe('transport policy (common-1660)', () => {
  test('[graphdb-t177] off loopback no TLS or an unchecked certificate is refused at attach in production; the defaults go', () => {
    load('production');
    for (const [options, native] of [
      [{ url: 'dgraph://graph.internal:9080', sslmode: 'disable', apiKey: 'k' }, undefined],
      [
        { url: 'dgraph://graph.internal:9080', sslmode: 'require', user: 'u', password: 'p' },
        undefined,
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
      refusalOf({ url: 'dgraph://graph.internal:9080', apiKey: 'k' }, undefined, 'default'),
      undefined,
    );
    assert.equal(
      refusalOf(
        { url: 'dgraph://graph.internal:9080', sslmode: 'verify-ca' },
        undefined,
        'verified',
      ),
      undefined,
    );
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[graphdb-t178] an exception with a reason is accepted in production, from the options or GRAPHDB_DGRAPH_INSECURE_REASON', () => {
    load('production', {
      GRAPHDB_DGRAPH_URL: 'dgraph://graph.internal:9080',
      GRAPHDB_DGRAPH_SSLMODE: 'disable',
      GRAPHDB_DGRAPH_INSECURE_REASON: 'mTLS by the mesh',
    });
    GraphdbDgraph.create().configure(GRAPHDB_DGRAPH_CONFIG).attach().$leyyo.options();
    assert.equal(
      refusalOf(
        {
          url: 'dgraph://graph.internal:9080',
          sslmode: 'disable',
          insecure: { reason: 'a closed network' },
        },
        undefined,
        'other',
      ),
      undefined,
    );
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'dgraph', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'dgraph', name: 'other', tls: 'none', reason: 'a closed network' },
    ]);
    assert.equal(
      refusalOf(
        { url: 'dgraph://graph.internal:9080', sslmode: 'disable', insecure: { reason: '' } },
        undefined,
        'blank',
      ),
      'leyyo.core.transport.no-reason',
    );
  });

  test('[graphdb-t179] on loopback nothing changes: no TLS setting is refused or listed', () => {
    load('production');
    assert.equal(
      refusalOf(
        { url: 'dgraph://127.0.0.1:9080', sslmode: 'disable', user: 'u', password: 'p' },
        undefined,
        'off',
      ),
      undefined,
    );
    assert.equal(refusalOf({ url: 'dgraph://localhost:9080' }, undefined, 'default'), undefined);
    testMatch.same(transportPolicy.exceptions(), []);
  });
});
