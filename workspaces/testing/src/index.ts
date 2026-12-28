// The shared tests of the graphdb packages. They need Vitest, so they live in this test-only
// package (a dev dependency); the fakes that need no Vitest stay in `@leyyo/graphdb/testing`.
import './leyyo/guard.ts';

export {
  graphSuite,
  type GraphSuiteDialect,
  type GraphSuiteRow,
  type GraphSuiteTarget,
} from './suite.ts';
