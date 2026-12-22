import net from 'node:net';

// Node gives each address of a host only 250 ms before trying the next, too short on some networks and VPNs.
net.setDefaultAutoSelectFamilyAttemptTimeout?.(3000);

/** True when a request never got an answer, as opposed to GitHub refusing it. */
export const isNetworkError = (err) => err instanceof TypeError && err.cause !== undefined;

/** Node only says "fetch failed"; the reason sits underneath. Returns it in words, with the original detail. */
export function explainNetworkError(err, url, env = process.env) {
  const { hostname } = new URL(url);
  const cause = err.cause?.errors?.[0] ?? err.cause; // several addresses tried: they fail alike
  const code = cause?.code ?? err.cause?.code ?? '';
  const detail = [code, cause?.message].filter((x, i, all) => x && !(i === 0 && all[1]?.includes(x))).join(': ') || err.message;
  const proxy = env.HTTPS_PROXY || env.https_proxy;
  let help = 'A firewall, VPN or security tool may be blocking Node, even though your browser gets through.';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') help = 'Its address could not be looked up. Check your network, VPN or DNS.';
  else if (/CERT|SIGNATURE|SELF_SIGNED|ISSUER/.test(code)) help = 'Something on your network replaces its certificate. Start with NODE_OPTIONS=--use-system-ca npm start, so Node trusts what your computer trusts.';
  else if (proxy && env.NODE_USE_ENV_PROXY !== '1') help = 'A proxy is set but Node ignores it. Start with NODE_USE_ENV_PROXY=1 npm start.';
  return `Could not connect to ${hostname}. ${help} (${detail})`;
}
