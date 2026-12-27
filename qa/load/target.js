// Which servers may receive load. k6 and Node.js both import this file, so it uses no API of either.

const PRODUCTION = /beltripplanner|87\.232\.65\.200/i;

function allowed(name, url) {
  if (PRODUCTION.test(url)) throw new Error(`${name} points to the production site: ${url}`);
  return url;
}

/** There is no default address: on the production server the usual local ports belong to the live site. */
export function targetUrl(name, value) {
  const url = String(value || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/i.test(url)) {
    throw new Error(`${name} must name a test server, for example http://127.0.0.1:${name === 'APP_URL' ? 3100 : 4100}`);
  }
  return allowed(name, url);
}

export function socketUrl(value, backend) {
  return allowed('WS_URL', String(value || `${backend.replace(/^http/i, 'ws')}/ws`).trim().replace(/\/+$/, ''));
}

/** One request before the load starts shows a wrong address by its name. */
export function assertAnswers(url, response) {
  if (response.status >= 200 && response.status < 400) return;
  throw new Error(`Preflight failed: ${url} ${response.status ? `answered HTTP ${response.status}` : 'did not answer'}`);
}

/**
 * The health answer says in which environment the API runs. A release without this field may be the live one.
 * QA_LOAD_ALLOW_PROD=YES is for a staging copy that runs in production mode.
 */
export function assertTestServer(url, response, allowProductionMode) {
  assertAnswers(url, response);
  let environment = '';
  try {
    environment = String(JSON.parse(response.body).environment || '');
  } catch (_) {
    // Not the answer of the API.
  }
  if (allowProductionMode === 'YES' || (environment && environment !== 'production')) return;
  throw new Error(`${url} reports the environment "${environment || 'unknown'}". Load only a test server; a staging copy in production mode needs QA_LOAD_ALLOW_PROD=YES`);
}
