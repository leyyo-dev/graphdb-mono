import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { graphs } from '@leyyo/graphdb';
import { GraphdbArcade } from '@leyyo/graphdb-arcade';
import { GRAPHDB_ARCADE_CONFIG } from '@leyyo/graphdb-arcade';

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
    const setup = GraphdbArcade.create(name).configure(options as never);
    (native === undefined ? setup : setup.native(native as never)).attach();
  });
}

describe('transport policy (common-1660)', () => {
  test('[graphdb-t186] off loopback no TLS or an unchecked certificate is refused at attach in production; the defaults go', () => {
    load('production');
    for (const [options, native] of [
      [{ url: 'http://graph.internal:2480', database: 'kg', user: 'u', password: 'p' }, undefined],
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
        { url: 'https://graph.internal:2480', database: 'kg', user: 'u', password: 'p' },
        undefined,
        'verified',
      ),
      undefined,
    );
    assert.equal(
      refusalOf(
        { url: 'http://localhost:2480', database: 'kg', user: 'u', password: 'p' },
        undefined,
        'loopback',
      ),
      undefined,
    );
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[graphdb-t187] an exception with a reason is accepted in production, from the options or GRAPHDB_ARCADE_INSECURE_REASON', () => {
    load('production', {
      GRAPHDB_ARCADE_URL: 'http://graph.internal:2480',
      GRAPHDB_ARCADE_DATABASE: 'kg',
      GRAPHDB_ARCADE_INSECURE_REASON: 'mTLS by the mesh',
    });
    GraphdbArcade.create().configure(GRAPHDB_ARCADE_CONFIG).attach().$leyyo.options();
    assert.equal(
      refusalOf(
        {
          url: 'http://graph.internal:2480',
          database: 'kg',
          insecure: { reason: 'a closed network' },
        },
        undefined,
        'other',
      ),
      undefined,
    );
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'arcade', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'arcade', name: 'other', tls: 'none', reason: 'a closed network' },
    ]);
    assert.equal(
      refusalOf(
        { url: 'http://graph.internal:2480', database: 'kg', insecure: { reason: '' } },
        undefined,
        'blank',
      ),
      'leyyo.core.transport.no-reason',
    );
  });
});
