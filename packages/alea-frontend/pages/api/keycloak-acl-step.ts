/** The permission refresh step of the Keycloak migration (see keycloak-migration.ts). */
import { recomputeMemberships } from './access-control/recompute-memberships';
import type { MigrationSteps } from './keycloak-migration';

export const aclStep: Pick<MigrationSteps, 'refreshAcl'> = {
  /** Rebuilds the cached ACL memberships, so they list the new id. */
  async refreshAcl() {
    if (!(await recomputeMemberships())) throw new Error('ACL membership recompute failed');
  },
};
