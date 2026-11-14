import { createServer, type IncomingHttpHeaders } from 'node:http';

/** A request the fake server got, with its body parsed. */
export interface FakeHttpRequest<B> {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: B;
}

/** What the fake server answers: JSON with a status; status `0` breaks the connection mid-body. */
export interface FakeHttpReply {
  readonly status: number;
  readonly body: unknown;
}

/** A local HTTP server for the tests of a driver that speaks JSON over HTTP. */
export interface FakeHttpServer<B> {
  /** `http://127.0.0.1:<port>`, without a slash at the end. */
  readonly url: string;
  /** The requests, in order. */
  readonly requests: FakeHttpRequest<B>[];
  /** The answer to the next requests. */
  reply: FakeHttpReply;
  /** Forgets the requests and answers `defaultReply` again; for `afterEach`. */
  reset(): void;
  /** Stops the server; for `afterAll`. */
  close(): Promise<void>;
}

/**
 * Starts a fake JSON server on a free port of 127.0.0.1 (a new one for every call). `parse` reads
 * the body of a request (`JSON.parse`, `(t) => new URLSearchParams(t)`).
 */
export async function fakeHttpServer<B>(
  parse: (text: string) => B,
  defaultReply: FakeHttpReply,
): Promise<FakeHttpServer<B>> {
  const requests: FakeHttpRequest<B>[] = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString()));
    req.on('end', () => {
      requests.push({ path: req.url ?? '', headers: req.headers, body: parse(text) });
      const { status, body } = fake.reply;
      if (status === 0) {
        // A connection that breaks while the body is sent.
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
        res.write('{"result":');
        setImmediate(() => res.destroy());
        return;
      }
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const fake: FakeHttpServer<B> = {
    url: `http://127.0.0.1:${String(port)}`,
    requests,
    reply: defaultReply,
    reset: () => {
      requests.length = 0;
      fake.reply = defaultReply;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
  return fake;
}
