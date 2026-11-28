import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import ts from 'typescript';
import type { Attempt, Question } from '../lib/model';

const service = await import(new URL('../lib/attempt-service.ts', import.meta.url).href) as typeof import('../lib/attempt-service');
const batchService = await import(new URL('../lib/attempt-batch-service.ts', import.meta.url).href) as typeof import('../lib/attempt-batch-service');
const identity = await import(new URL('../lib/attempt-identity.ts', import.meta.url).href) as typeof import('../lib/attempt-identity');
const questions = JSON.parse(readFileSync(new URL('../data/questions.json', import.meta.url), 'utf8')) as Question[];
const migrationDirectory = new URL('../drizzle/', import.meta.url);
const migration = readdirSync(migrationDirectory).filter(name => name.endsWith('.sql')).sort()
  .map(name => readFileSync(new URL(name, migrationDirectory), 'utf8')).join('\n');
const uuid = (index: number) => `7a3a8cb0-1222-43d8-8aa7-${index.toString(16).padStart(12, '0')}`;
const timestamp = new Date().toISOString();
const original: Attempt = { id: uuid(1), questionId: 'Q001', rating: '⚪︎', occurredAt: timestamp };
const changedRating = { id: uuid(4), attemptId: original.id, rating: '◎', expectedRevision: 0 };
const batch = {
  attempts: ['Q006', 'Q007'].map((questionId, index) => ({
    id: uuid(index + 2), questionId, selectedAnswer: questions.find(question => question.id === questionId)!.answer,
    occurredAt: timestamp, gradingMode: 'automatic',
  })),
};
type Handler = (request: Request) => Promise<Response>;
type RouteResult = { code?: string; error: string; attempts?: Attempt[]; attempt?: Attempt };

function setup(t: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(migration);
  t.after(() => sqlite.close());
  let prepareCount = 0;
  const db = {
    prepare(sql: string) {
      prepareCount++;
      const statement = sqlite.prepare(sql);
      function bound(values: Array<string | number | null>) {
        return {
          bind(...nextValues: Array<string | number | null>) { return bound(nextValues); },
          async run() { return { success: true, meta: statement.run(...values) }; },
          async first() { return statement.get(...values) ?? null; },
          async all() { return { success: true, results: statement.all(...values) }; },
        };
      }
      return bound([]);
    },
  } as unknown as D1Database;
  const session: { user: { userId: string } | null } = { user: { userId: 'owner' } };

  // Run the real route handlers with only platform authentication and D1
  // replaced. Transpilation avoids requiring Cloudflare's runtime in node:test.
  function loadRoute(path: string): Record<string, Handler> {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    const compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const exports: Record<string, Handler> = {};
    const dependencies = (specifier: string): unknown => {
      if (specifier === 'cloudflare:workers') return { env: { DB: db } };
      if (specifier.endsWith('/chatgpt-auth')) return { getChatGPTUser: async () => session.user };
      if (specifier.endsWith('/attempt-identity')) return identity;
      if (specifier.endsWith('/attempt-service')) return service;
      if (specifier.endsWith('/attempt-batch-service')) return batchService;
      if (specifier.endsWith('/questions.json')) return questions;
      throw new Error(`Unexpected route dependency: ${specifier}`);
    };
    new Function('require', 'exports', compiled)(dependencies, exports);
    return exports;
  }
  const routes = loadRoute('../app/api/attempts/route.ts');
  const batchRoutes = loadRoute('../app/api/attempts/batch/route.ts');
  const operations = [
    { method: 'GET', path: '/api/attempts', body: undefined, handle: routes.GET },
    { method: 'POST', path: '/api/attempts', body: original, handle: routes.POST },
    { method: 'PATCH', path: '/api/attempts', body: changedRating, handle: routes.PATCH },
    { method: 'POST', path: '/api/attempts/batch', body: batch, handle: batchRoutes.POST },
  ];
  return { db, session, operations, prepareCount: () => prepareCount };
}

function request(operation: { method: string; path: string; body: unknown }, screenUser: string | null, body = operation.body) {
  const headers = new Headers({ origin: 'https://study.example', 'content-type': 'application/json' });
  if (screenUser !== null) headers.set(identity.ATTEMPT_USER_HEADER, screenUser);
  return new Request(`https://study.example${operation.path}`, {
    method: operation.method, headers,
    ...(operation.method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
}

test('the identity guard accepts only the authenticated account and exposes a distinct conflict', () => {
  const operation = { method: 'POST', path: '/api/attempts', body: { userId: 'owner' } };
  assert.doesNotThrow(() => identity.assertAttemptUser(request(operation, 'owner'), 'owner'));
  for (const screenUser of [null, '', 'other', 'OWNER']) {
    assert.throws(() => identity.assertAttemptUser(request(operation, screenUser), 'owner'), error => {
      assert.ok(error instanceof service.AttemptError);
      assert.ok(error instanceof identity.AttemptIdentityError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'account_changed');
      assert.match(error.message, /アカウント.*切り替わった.*再読み込み/);
      return true;
    });
  }
});

test('all four routes reject missing screen identity before accessing either account history', async t => {
  const context = setup(t);
  await service.appendAttempt(context.db, 'owner', original);
  await service.appendAttempt(context.db, 'other', { ...original, rating: '×' });
  context.session.user = { userId: 'other' };
  const before = context.prepareCount();
  for (const operation of context.operations) {
    const response = await operation.handle(request(operation, null, { ...operation.body, userId: 'other' }));
    assert.equal(response.status, 409, operation.method + ' ' + operation.path);
    assert.equal((await response.json() as RouteResult).code, 'account_changed');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
  }
  assert.equal(context.prepareCount(), before);
});

test('an old owner screen cannot read, append, batch-save or change the newly signed-in account', async t => {
  const context = setup(t);
  await service.appendAttempt(context.db, 'owner', original);
  await service.appendAttempt(context.db, 'other', { ...original, rating: '×' });
  const ownerBefore = await service.readAttempts(context.db, 'owner');
  const otherBefore = await service.readAttempts(context.db, 'other');
  context.session.user = { userId: 'other' };
  const before = context.prepareCount();
  for (const operation of context.operations) {
    const response = await operation.handle(request(operation, 'owner'));
    assert.equal(response.status, 409, operation.method + ' ' + operation.path);
    const result = await response.json() as RouteResult;
    assert.equal(result.code, 'account_changed');
    assert.match(result.error, /再読み込み/);
    assert.equal(result.attempts, undefined);
    assert.equal(result.attempt, undefined);
  }
  assert.equal(context.prepareCount(), before);
  assert.deepEqual(await service.readAttempts(context.db, 'owner'), ownerBefore);
  assert.deepEqual(await service.readAttempts(context.db, 'other'), otherBefore);
});

test('all four routes accept a matching screen identity and ignore a conflicting body user ID', async t => {
  const context = setup(t);
  context.session.user = { userId: 'other' };
  const [read, append, change, appendBatch] = context.operations;
  let response = await append.handle(request(append, 'other', { ...original, userId: 'owner' }));
  assert.equal(response.status, 201);
  response = await appendBatch.handle(request(appendBatch, 'other', {
    userId: 'owner', attempts: batch.attempts.map(attempt => ({ ...attempt, userId: 'owner' })),
  }));
  assert.equal(response.status, 201);
  response = await change.handle(request(change, 'other', { ...changedRating, userId: 'owner' }));
  assert.equal(response.status, 200);
  response = await read.handle(request(read, 'other'));
  assert.equal(response.status, 200);
  const records = (await response.json() as RouteResult).attempts!;
  assert.equal(records.length, 3);
  assert.equal(records.find(attempt => attempt.id === original.id)?.rating, '◎');
  assert.deepEqual(await service.readAttempts(context.db, 'owner'), []);
});

test('a matching identity header cannot authenticate a signed-out request', async t => {
  const context = setup(t);
  context.session.user = null;
  for (const operation of context.operations) {
    const response = await operation.handle(request(operation, 'owner'));
    assert.equal(response.status, 401);
    assert.equal((await response.json() as RouteResult).code, undefined);
  }
  assert.equal(context.prepareCount(), 0);
});
