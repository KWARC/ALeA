/** The permission refresh step of the Keycloak migration (see keycloak-migration.ts). */
import type { MigrationSteps } from './keycloak-migration';

export const aclStep: Pick<MigrationSteps, 'refreshAcl'> = {
  /** Rebuilds the cached ACL memberships, so they list the new id. */
  async refreshAcl() {
    // Imported here: the recompute imports comment-utils, which imports this file through keycloak-gate.
    const { recomputeMemberships } = await import('./access-control/recompute-memberships');
    if (!(await recomputeMemberships())) throw new Error('ACL membership recompute failed');
  },
};
