import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { strict as assert } from 'node:assert';
import { afterEach, test, vi } from 'vitest';
import { GraphUnavailableError, graphs } from '@leyyo/graphdb';
import { GraphdbNeo4j } from '@leyyo/graphdb-neo4j';

afterEach(() => {
  graphs.$testReset();
});

test('[graphdb-t194] shutdown closes the socket while Bolt authentication is pending', async () => {
  const request = Promise.withResolvers<Socket>();
  const server = createServer((socket) => {
    socket.once('data', () => {
      socket.once('data', () => {
        request.resolve(socket);
      });
      // Select Bolt 4.4 and leave the following HELLO unanswered.
      socket.write(Buffer.from([0x00, 0x00, 0x04, 0x04]));
    });
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const graph = GraphdbNeo4j.create('silent-bolt')
    .configure({
      url: `bolt://127.0.0.1:${String(address.port)}`,
      queryTimeoutMs: 0,
      connectTimeoutMs: 5000,
    })
    .attach();
  const connecting = graph.connect().catch((e: unknown) => e);
  const socket = await request.promise;
  try {
    await graph.close(80);
    assert.ok((await connecting) instanceof GraphUnavailableError);
    await vi.waitFor(
      () => {
        assert.equal(socket.destroyed, true);
      },
      { timeout: 500 },
    );
    assert.equal(graph.isConnected, false);
  } finally {
    socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
});
