import { guardSuite } from '@leyyo/test/vitest';

guardSuite(2, '@leyyo/graphdb-migrate', () => import('@leyyo/graphdb-migrate'));
