import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSigner, cloudConfig } from '../server/signing.js';

test('Firma V4 mediante IAM sin clave privada y conserva la generación', async () => {
  const calls = [];
  const sourceClient = {
    getAccessToken: async () => ({ token: 'fake-only-for-test' }),
    request: async options => {
      calls.push(options);
      return { data: { signedBlob: Buffer.from('signature-for-test').toString('base64') } };
    },
  };
  const signer = createSigner({ project: 'example-test', bucket: 'wsi-test-bucket', signer: 'reader@example-test.iam.gserviceaccount.com', minutes: 30 }, async () => sourceClient);
  const access = await signer('slides/TEST 001.svs', '12345678901234567');
  const url = new URL(access.url);
  assert.equal(url.hostname, 'storage.googleapis.com');
  assert.equal(url.searchParams.get('generation'), '12345678901234567');
  assert.equal(access.generation, '12345678901234567');
  assert.equal(url.searchParams.get('X-Goog-Algorithm'), 'GOOG4-RSA-SHA256');
  assert.equal(url.searchParams.get('X-Goog-Expires'), '1800');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith('/projects/-/serviceAccounts/reader@example-test.iam.gserviceaccount.com:signBlob'));
  const signedPayload = Buffer.from(calls[0].data.payload, 'base64').toString('utf8');
  assert.ok(signedPayload.startsWith('GOOG4-RSA-SHA256\n'));
  assert.ok(!signedPayload.includes('fake-only-for-test'));
});
test('La duración de firma rechaza valores fuera del rango previsto', () => {
  for (const value of ['0', '61', 'abc', '5.5']) assert.throws(() => cloudConfig({ SIGNED_URL_MINUTES: value }));
});

test('Un objeto sin generación en catálogo se firma con la versión leída, sin perder precisión', async () => {
  let signed;
  const file = { getMetadata: async () => [{ generation: '12345678901234567' }],
    getSignedUrl: async options => { signed = options; return ['https://storage.example/signed']; } };
  const signer = createSigner({ project: 'test', bucket: 'test', signer: 'test', minutes: 30 },
    async () => ({}), () => ({ bucket: () => ({ file: () => file }) }));
  const access = await signer('slides/test.svs');
  assert.equal(signed.queryParams.generation, '12345678901234567');
  assert.equal(access.generation, '12345678901234567');
  file.getMetadata = async () => [{}];
  await assert.rejects(signer('slides/test.svs'), /versión/);
});
