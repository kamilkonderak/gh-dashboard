import test from 'node:test';
import assert from 'node:assert/strict';
import { explainNetworkError } from '../src/network.mjs';
import { GitHub } from '../src/github.mjs';

const failed = (cause) => Object.assign(new TypeError('fetch failed'), { cause });
const coded = (code, message = code) => Object.assign(new Error(message), { code });
const say = (cause, env = {}) => explainNetworkError(failed(cause), 'https://api.github.com/user', env);

test('names the host and the reason behind "fetch failed"', () => {
  assert.match(say(coded('ENOTFOUND', 'getaddrinfo ENOTFOUND api.github.com')), /api\.github\.com.*looked up.*\(getaddrinfo ENOTFOUND/);
  assert.match(say(coded('SELF_SIGNED_CERT_IN_CHAIN')), /--use-system-ca/);
  assert.match(say(coded('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:443')), /blocking Node.*127\.0\.0\.1:443/);
  assert.match(say(Object.assign(new AggregateError([coded('ETIMEDOUT', 'connect ETIMEDOUT 1.2.3.4:443')]), { code: 'ETIMEDOUT' })), /ETIMEDOUT 1\.2\.3\.4/);
  assert.match(say(coded('ECONNRESET'), { HTTPS_PROXY: 'http://p' }), /NODE_USE_ENV_PROXY=1/);
});

test('a brief drop is retried, a lasting one is explained', async () => {
  let calls = 0;
  const client = (drops) => new GitHub({ apiUrl: 'https://api.test', token: 't', fetchImpl: async () => { if (++calls <= drops) throw failed(coded('ECONNRESET')); return new Response('[1]'); } });
  assert.deepEqual(await client(1).get('/x'), [1]);
  calls = 0;
  await assert.rejects(client(9).get('/x'), /Could not connect to api\.test.*ECONNRESET/);
  assert.equal(calls, 2);
});

test('closing the client ends requests under way', async () => {
  const gh = new GitHub({ apiUrl: 'https://api.test', token: 't', fetchImpl: (_, { signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }) });
  const pending = gh.get('/x');
  setTimeout(() => gh.close(), 10);
  await assert.rejects(pending, /Stopped/);
  await assert.rejects(gh.get('/y'), /Stopped/);
});
