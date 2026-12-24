import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import { PgStatePersistenceEngine, DomainFault, type RequestIdentity } from '../../persistence/statePersistence.js';
import { Router } from '../http/router.js';
import { registerThreadRoutes } from '../http/threadRoutes.js';

const ID = '00000000-0000-0000-0000-000000000000';
// Any database access fails the test with a 500 / non-DomainFault error.
const pool = new Proxy({}, { get() { throw new Error('database touched'); } }) as Pool;
const engine = new PgStatePersistenceEngine(pool);

const BAD: unknown[] = [
  undefined, null, [], [null], [''], ['node.execute'], ['*'], ['thread.*'], ['thread'], ['THREAD.CLOSE'],
  // A string would pass a naive .includes() substring check.
  'thread.create thread.read thread.close thread.reopen',
  { includes: () => true },
];

test('missing, malformed or insufficient capabilities are 403 and never reach the database', async () => {
  const router = new Router();
  registerThreadRoutes(router);
  const requests = [['POST', '/threads'], ['GET', `/threads/${ID}`], ['POST', `/threads/${ID}/close`], ['POST', `/threads/${ID}/reopen`]] as const;
  for (const capabilities of BAD) {
    const identity = { principalId: ID, tenantId: ID, capabilities } as unknown as RequestIdentity;
    for (const [method, path] of requests) {
      const res = await router.dispatch(method, path, { method, query: {}, headers: {}, body: { title: 't' } }, { identity, engine });
      assert.equal(res.status, 403, `${method} ${path} with ${JSON.stringify(capabilities)}`);
    }
  }
});

test('a missing identity is denied', async () => {
  await assert.rejects(engine.getThreadById(undefined as unknown as RequestIdentity, ID), DomainFault);
});
