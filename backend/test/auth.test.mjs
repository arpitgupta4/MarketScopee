import assert from 'node:assert/strict';
import test from 'node:test';
import { basicAuthConfigFromEnv, isAuthorizedRequest, sendAuthChallenge } from '../src/auth.mjs';

test('disables Basic Auth when MARKETSCOPE_AUTH_PASS is empty', () => {
  const cfg = basicAuthConfigFromEnv({});
  assert.equal(cfg.enabled, false);
  assert.equal(isAuthorizedRequest({}, cfg), true);
});

test('verifies Basic Auth credentials safely when enabled', () => {
  const cfg = basicAuthConfigFromEnv({ MARKETSCOPE_AUTH_USER: 'arpit', MARKETSCOPE_AUTH_PASS: 's3cr3t!' });
  assert.equal(cfg.enabled, true);
  const valid = `Basic ${Buffer.from('arpit:s3cr3t!').toString('base64')}`;
  const wrongPass = `Basic ${Buffer.from('arpit:wrong').toString('base64')}`;
  const wrongUser = `Basic ${Buffer.from('other:s3cr3t!').toString('base64')}`;

  assert.equal(isAuthorizedRequest({ authorization: valid }, cfg), true);
  assert.equal(isAuthorizedRequest({ authorization: wrongPass }, cfg), false);
  assert.equal(isAuthorizedRequest({ authorization: wrongUser }, cfg), false);
  assert.equal(isAuthorizedRequest({}, cfg), false);
});

test('writes a 401 Basic challenge response', () => {
  let statusCode = null;
  let headers = null;
  let body = '';
  sendAuthChallenge({
    writeHead(status, hdrs) { statusCode = status; headers = hdrs; },
    end(payload) { body = payload; }
  });
  assert.equal(statusCode, 401);
  assert.match(headers['WWW-Authenticate'], /Basic realm="MarketScope"/);
  assert.match(body, /LOCAL401/);
});
