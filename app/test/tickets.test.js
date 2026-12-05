const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { memoryRepository } = require('../src/repository');

// Expected error paths log; keep test output clean.
process.env.LOG_SILENT = '1';

let server;
let base;

before(async () => {
  server = createApp(memoryRepository()).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const call = async (method, path, body, raw) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

test('health returns ok', async () => {
  const r = await call('GET', '/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { status: 'ok' });
});

test('full CRUD lifecycle', async () => {
  const created = await call('POST', '/tickets', {
    title: '  Wifi lab down  ',
    description: 'Room 3',
    priority: 'high',
    status: 'closed' // ignored on create
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.title, 'Wifi lab down');
  assert.equal(created.body.priority, 'high');
  assert.equal(created.body.status, 'open');
  const id = created.body.ticketId;

  const read = await call('GET', `/tickets/${id}`);
  assert.equal(read.status, 200);
  assert.equal(read.body.ticketId, id);

  const updated = await call('PUT', `/tickets/${id}`, { status: 'in_progress' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.status, 'in_progress');
  assert.equal(updated.body.title, 'Wifi lab down');

  const del = await call('DELETE', `/tickets/${id}`);
  assert.equal(del.status, 204);
  assert.equal((await call('GET', `/tickets/${id}`)).status, 404);
});

test('defaults priority to medium', async () => {
  const r = await call('POST', '/tickets', { title: 'Projector flickers' });
  assert.equal(r.status, 201);
  assert.equal(r.body.priority, 'medium');
  assert.equal(r.body.description, null);
});

test('400 on invalid input', async () => {
  const cases = [
    [{}, /title is required/],
    [{ title: '   ' }, /non-empty/],
    [{ title: 'x'.repeat(256) }, /at most 255/],
    [{ title: 'ok', priority: 'urgent' }, /priority/],
    [{ title: 'ok', description: 42 }, /description/]
  ];
  for (const [body, msg] of cases) {
    const r = await call('POST', '/tickets', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.body.error, msg);
  }

  const { body } = await call('POST', '/tickets', { title: 'ok' });
  const id = body.ticketId;
  assert.equal((await call('PUT', `/tickets/${id}`, {})).status, 400);
  assert.equal((await call('PUT', `/tickets/${id}`, { status: 'done' })).status, 400);
  assert.equal((await call('PUT', `/tickets/${id}`, { title: '' })).status, 400);
});

test('400 on malformed JSON', async () => {
  const r = await call('POST', '/tickets', undefined, '{"title":');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /not valid JSON/);
});

test('404 on unknown ticket and route', async () => {
  assert.equal((await call('GET', '/tickets/does-not-exist')).status, 404);
  assert.equal((await call('PUT', '/tickets/does-not-exist', { status: 'closed' })).status, 404);
  assert.equal((await call('DELETE', '/tickets/does-not-exist')).status, 404);
  assert.equal((await call('GET', '/nope')).status, 404);
});

test('500 on repository failure, generic message', async () => {
  const repo = memoryRepository();
  repo.get = async () => { throw new Error('connection lost'); };
  const s = createApp(repo).listen(0);
  await new Promise(r => s.once('listening', r));
  try {
    const res = await fetch(`http://127.0.0.1:${s.address().port}/tickets/abc`);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'unexpected server error' });
  } finally {
    s.close();
  }
});

test('health returns 503 when database is down', async () => {
  const repo = memoryRepository();
  repo.ping = async () => { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); };
  const s = createApp(repo).listen(0);
  await new Promise(r => s.once('listening', r));
  try {
    const res = await fetch(`http://127.0.0.1:${s.address().port}/health`);
    assert.equal(res.status, 503);
  } finally {
    s.close();
  }
});

test('lists tickets newest first and filters by status', async () => {
  const a = (await call('POST', '/tickets', { title: 'Proyektor mati' })).body;
  const b = (await call('POST', '/tickets', { title: 'AC bocor' })).body;
  await call('PUT', `/tickets/${a.ticketId}`, { status: 'closed' });

  const all = await call('GET', '/tickets');
  assert.equal(all.status, 200);
  const ids = all.body.map(t => t.ticketId);
  assert.ok(ids.indexOf(b.ticketId) < ids.indexOf(a.ticketId));

  const closed = await call('GET', '/tickets?status=closed');
  assert.equal(closed.status, 200);
  assert.ok(closed.body.every(t => t.status === 'closed'));
  assert.ok(closed.body.some(t => t.ticketId === a.ticketId));
  assert.ok(!closed.body.some(t => t.ticketId === b.ticketId));
});

test('400 on invalid list filter', async () => {
  const r = await call('GET', '/tickets?status=done');
  assert.equal(r.status, 400);
});

test('serves the web UI and its vendor scripts', async () => {
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  for (const p of ['/vendor/gsap/gsap.min.js', '/vendor/motion/motion.js', '/vendor/lenis/lenis.min.js', '/app.js', '/styles.css']) {
    assert.equal((await fetch(base + p)).status, 200, p);
  }
});

test('tickets get sequential numbers in the order they are reported', async () => {
  const a = (await call('POST', '/tickets', { title: 'Satu' })).body;
  const b = (await call('POST', '/tickets', { title: 'Dua' })).body;
  assert.equal(typeof a.ticketNo, 'number');
  assert.equal(b.ticketNo, a.ticketNo + 1);
  const list = (await call('GET', '/tickets')).body;
  assert.ok(list.findIndex(t => t.ticketNo === b.ticketNo) < list.findIndex(t => t.ticketNo === a.ticketNo));
});
