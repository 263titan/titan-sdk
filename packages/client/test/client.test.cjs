const test = require('node:test');
const assert = require('node:assert/strict');
let createTitanClient;
let TitanSDKError;
let SDK_VERSION;

test.before(async () => {
  ({ createTitanClient, TitanSDKError, SDK_VERSION } = await import('../dist/index.js'));
});

test('client requires an explicit transport adapter', () => {
  assert.throws(() => createTitanClient({}), (error) =>
    error instanceof TitanSDKError && error.code === 'CONFIGURATION');
});

test('client validates timeout configuration', () => {
  assert.throws(() => createTitanClient({ timeout: 0, transport: { request: async () => ({}) } }),
    (error) => error instanceof TitanSDKError && error.code === 'CONFIGURATION');
});

test('client routes typed calls through the supplied transport', async () => {
  const calls = [];
  const transport = {
    async request(service, method, input, options) {
      calls.push({ service, method, input, options });
      if (service === 'auth' && method === 'validate') return true;
      if (service === 'jobs' && method === 'cancel') return undefined;
      return { ok: true };
    }
  };
  const client = createTitanClient({ transport, timeout: 1000 });
  assert.equal(await client.auth.validate('token-1'), true);
  await client.jobs.cancel('job-7');
  assert.deepEqual(calls, [
    { service: 'auth', method: 'validate', input: { token: 'token-1' }, options: { timeoutMs: 1000 } },
    { service: 'jobs', method: 'cancel', input: { jobId: 'job-7' }, options: { timeoutMs: 1000 } }
  ]);
  assert.equal(SDK_VERSION, '0.1.0');
});

test('unexpected transport errors are wrapped as typed SDK errors', async () => {
  const failure = new Error('service unavailable');
  const client = createTitanClient({ transport: { request: async () => { throw failure; } } });
  await assert.rejects(client.devices.list(), (error) =>
    error instanceof TitanSDKError && error.code === 'UNKNOWN' && error.originalCause === failure);
});

test('client applies the default transport deadline', async () => {
  let requestOptions;
  const client = createTitanClient({
    transport: { async request(_service, _method, _input, options) { requestOptions = options; return true; } }
  });
  await client.auth.validate('valid-token');
  assert.deepEqual(requestOptions, { timeoutMs: 30_000 });
});

test('client rejects invalid user input before calling the transport', async () => {
  let calls = 0;
  const client = createTitanClient({ transport: { async request() { calls += 1; return true; } } });
  await assert.rejects(client.auth.login('', 'secret'), (error) =>
    error instanceof TitanSDKError && error.code === 'INVALID_REQUEST');
  await assert.rejects(client.devices.getStatus(' '), (error) =>
    error instanceof TitanSDKError && error.code === 'INVALID_REQUEST');
  await assert.rejects(client.nesting.score([], 600, 2), (error) =>
    error instanceof TitanSDKError && error.code === 'INVALID_REQUEST');
  assert.equal(calls, 0);
});

test('client wraps unexpected transport errors and preserves the original cause', async () => {
  const failure = new Error('service unavailable');
  const client = createTitanClient({ transport: { async request() { throw failure; } } });
  await assert.rejects(client.devices.list(), (error) =>
    error instanceof TitanSDKError && error.code === 'UNKNOWN' && error.originalCause === failure);
});
