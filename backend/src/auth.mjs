import { createHash, timingSafeEqual } from 'node:crypto';

function sha256(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest();
}

export function basicAuthConfigFromEnv(env = process.env) {
  const password = String(env.MARKETSCOPE_AUTH_PASS ?? '');
  const username = String(env.MARKETSCOPE_AUTH_USER ?? 'admin').trim() || 'admin';
  return {
    enabled: password.length > 0,
    username,
    password
  };
}

export function isAuthorizedRequest(headers = {}, authConfig = { enabled: false }) {
  if (!authConfig?.enabled) return true;
  const header = String(headers.authorization ?? '');
  if (!header.startsWith('Basic ')) return false;
  let decoded = '';
  try {
    decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
  } catch {
    return false;
  }
  const colonIndex = decoded.indexOf(':');
  if (colonIndex < 0) return false;
  const candidateUser = decoded.slice(0, colonIndex);
  const candidatePass = decoded.slice(colonIndex + 1);
  return timingSafeEqual(sha256(candidateUser), sha256(authConfig.username))
    && timingSafeEqual(sha256(candidatePass), sha256(authConfig.password));
}

export function sendAuthChallenge(response) {
  response.writeHead(401, {
    'WWW-Authenticate': 'Basic realm="MarketScope", charset="UTF-8"',
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  response.end(JSON.stringify({
    status: 'error',
    errors: [{ error_code: 'LOCAL401', message: 'Authentication required.', property_path: null, invalid_value: null }]
  }));
}
