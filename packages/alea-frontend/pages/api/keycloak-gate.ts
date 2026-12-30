/** The account gate every signed-in request passes (see getJwtUserInfo), wired to the real migration. */
import { createAccountGate } from '@alea/utils';
import { aclStep } from './keycloak-acl-step';
import { aliasStep } from './keycloak-alias-step';
import { migrateUser } from './keycloak-migration';
import { rekeySteps } from './keycloak-rekey-steps';

export const checkAccount = createAccountGate((claims) =>
  migrateUser(claims, { ...rekeySteps, ...aliasStep, ...aclStep })
);
