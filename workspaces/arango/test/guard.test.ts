import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/graphdb-arango', () => import('@leyyo/graphdb-arango'));
