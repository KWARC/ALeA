/** The LMP step of the Keycloak migration. The call itself is task C6 and needs LMP's `set-alias` endpoint. */
import type { MigrationSteps } from './keycloak-migration';

export const aliasStep: Pick<MigrationSteps, 'setAlias'> = {
  async setAlias(aliasOldId, sub) {
    // Testing only. Fails closed: the switch is ignored unless this is a local or staging deployment.
    const testDeployment = ['development', 'staging'].includes(process.env.NEXT_PUBLIC_SITE_VERSION ?? '');
    if (testDeployment && process.env.KEYCLOAK_SKIP_SET_ALIAS === '1') {
      console.warn('set-alias SKIPPED (KEYCLOAK_SKIP_SET_ALIAS)', aliasOldId, sub);
      return 'ok';
    }
    throw new Error('LMP set-alias is not implemented yet');
  },
};
