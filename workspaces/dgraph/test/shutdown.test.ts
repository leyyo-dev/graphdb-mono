import { once } from 'node:events';
import { createServer, type ServerHttp2Session, type Http2Stream } from 'node:http2';
import { strict as assert } from 'node:assert';
import { afterEach, test, vi } from 'vitest';
import { GraphUnavailableError, graphs } from '@leyyo/graphdb';
import { GraphdbDgraph } from '@leyyo/graphdb-dgraph';

afterEach(() => {
  graphs.$testReset();
});

test('[graphdb-t195] shutdown releases the gRPC stream during the Dgraph version probe', async () => {
  const path = await closeWhileOpening(false);
  assert.match(path, /\/CheckVersion$/);
});

test('[graphdb-t196] URL login is cancelled before Dgraph publishes its client', async () => {
  const path = await closeWhileOpening(true);
  assert.match(path, /\/Login$/);
});

async function closeWhileOpening(withUrlLogin: boolean): Promise<string> {
  const request = Promise.withResolvers<{ path: string; stream: Http2Stream }>();
  const sessions = new Set<ServerHttp2Session>();
  const server = createServer();
  server.on('session', (session) => {
    sessions.add(session);
    session.once('close', () => {
      sessions.delete(session);
    });
  });
  server.on('stream', (stream, headers) => {
    request.resolve({ path: String(headers[':path']), stream });
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const graph = GraphdbDgraph.create('silent-dgraph')
    .configure({
      url: `dgraph://${withUrlLogin ? 'user:password@' : ''}127.0.0.1:${String(address.port)}`,
      queryTimeoutMs: 0,
    })
    .attach();
  const connecting = graph.connect().catch((e: unknown) => e);
  try {
    const { path, stream } = await request.promise;
    await graph.close(80);
    assert.ok((await connecting) instanceof GraphUnavailableError);
    await vi.waitFor(
      () => {
        assert.equal(stream.closed, true);
      },
      { timeout: 500 },
    );
    assert.equal(graph.isConnected, false);
    return path;
  } finally {
    for (const session of sessions) {
      session.destroy();
    }
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}
