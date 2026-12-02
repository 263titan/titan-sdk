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
    async request(service, method, input) {
      calls.push({ service, method, input });
      if (service === 'auth' && method === 'validate') return true;
      if (service === 'jobs' && method === 'cancel') return undefined;
      return { ok: true };
    }
  };
  const client = createTitanClient({ transport, timeout: 1000 });
  assert.equal(await client.auth.validate('token-1'), true);
  await client.jobs.cancel('job-7');
  assert.deepEqual(calls, [
    { service: 'auth', method: 'validate', input: { token: 'token-1' } },
    { service: 'jobs', method: 'cancel', input: { jobId: 'job-7' } }
  ]);
  assert.equal(SDK_VERSION, '0.1.0');
});

test('transport errors propagate without being converted into success values', async () => {
  const failure = new Error('service unavailable');
  const client = createTitanClient({ transport: { request: async () => { throw failure; } } });
  await assert.rejects(client.devices.list(), (error) => error === failure);
});
