/** The LMP step of the Keycloak migration: tell LMP which old id the new one replaces (`set-mapping`). */
import { ALEA_BACKEND_CLIENT_ID, serviceTokenProvider } from '@alea/utils';
import type { MigrationSteps } from './keycloak-migration';

// Path assumed from LMP's other endpoints: to be confirmed by the LMP owner.
const SET_MAPPING_PATH = '/lmp/set-mapping';

// These 4xx mean that our call is wrong (secret, rights, address) or has to wait, not that the ids clash.
const RETRYABLE_4XX = [401, 403, 404, 405, 408, 429];

let getToken: ReturnType<typeof serviceTokenProvider> | undefined;

function backendToken(signal: AbortSignal) {
  if (!getToken) {
    const { KEYCLOAK_ISSUER, ALEA_BACKEND_CLIENT_SECRET } = process.env;
    if (!KEYCLOAK_ISSUER || !ALEA_BACKEND_CLIENT_SECRET) {
      throw new Error('Set KEYCLOAK_ISSUER and ALEA_BACKEND_CLIENT_SECRET');
    }
    getToken = serviceTokenProvider(
      KEYCLOAK_ISSUER,
      ALEA_BACKEND_CLIENT_ID,
      ALEA_BACKEND_CLIENT_SECRET
    );
  }
  return getToken(signal);
}

export const aliasStep: Pick<MigrationSteps, 'setAlias'> = {
  async setAlias(aliasOldId, sub) {
    // Testing only. Fails closed: the switch is ignored unless this is a local or staging deployment.
    const testDeployment = ['development', 'staging'].includes(process.env.NEXT_PUBLIC_SITE_VERSION ?? '');
    if (testDeployment && process.env.KEYCLOAK_SKIP_SET_ALIAS === '1') {
      console.warn('set-alias SKIPPED (KEYCLOAK_SKIP_SET_ALIAS)', aliasOldId, sub);
      return 'ok';
    }
    const signal = AbortSignal.timeout(15_000);
    const response = await fetch(new URL(SET_MAPPING_PATH, process.env.NEXT_PUBLIC_LMP_URL), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await backendToken(signal)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ oldId: aliasOldId, newId: sub }),
      redirect: 'error',
      signal,
    });
    if (response.ok) return 'ok';
    const { status } = response;
    if (status >= 400 && status < 500 && !RETRYABLE_4XX.includes(status)) return 'conflict';
    throw new Error(`LMP set-mapping: HTTP ${status}`);
  },
};
