/** ALeA's own Keycloak client, for calls that are not made on behalf of a logged-in learner. */
export const ALEA_BACKEND_CLIENT_ID = 'alea-backend';

/**
 * Access token of a Keycloak service account (client credentials). Server side only.
 * Tokens are short-lived, so ask before every request: a cached one is reused until shortly before expiry.
 */
export function serviceTokenProvider(issuer: string, clientId: string, clientSecret: string) {
  let cached: { token: string; expiresAt: number } | undefined;

  return async (signal?: AbortSignal): Promise<string> => {
    if (cached && Date.now() < cached.expiresAt) return cached.token;
    const response = await fetch(`${issuer}/protocol/openid-connect/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
      }),
      redirect: 'error',
      signal,
    });
    if (!response.ok) throw new Error(`Keycloak refused the service account: HTTP ${response.status}`);
    const { access_token, expires_in } = await response.json();
    if (typeof access_token !== 'string' || !access_token) {
      throw new Error('Keycloak answered without an access token');
    }
    // A missing or non-numeric lifetime gives 0: the token is used once and not reused.
    const reuseSeconds = Math.max(0, Number(expires_in) - 60) || 0;
    cached = { token: access_token, expiresAt: Date.now() + reuseSeconds * 1000 };
    return cached.token;
  };
}
