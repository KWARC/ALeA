import { NextApiRequest, NextApiResponse } from 'next';
import { AuthProvider, UserInformation } from '@alea/spec';
import {
  executeAndEndSet500OnError,
  getUserInfo,
  sendIfAccountBlocked,
} from './comment-utils';
import { logNoUserId } from './auth-debug'; // AUTH-DEBUG-LOG

/**
 * The user is the verified Keycloak token (`userId` = `sub`). Email and its verification come from the token
 * (Keycloak forces and confirms the email). The row in `userInfo` supplies the app settings.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const jwtInfo = await getUserInfo(req);
  if (!jwtInfo?.userId) {
    if (sendIfAccountBlocked(req, res)) return;
    logNoUserId(req, 'get-user-information'); // AUTH-DEBUG-LOG
    return res.status(403).send({ message: 'Could not get userId' });
  }
  const { userId } = jwtInfo;
  const result = await executeAndEndSet500OnError(
    `SELECT firstName, lastName, showTrafficLight, showSectionReview, notificationSeenTs FROM userInfo WHERE userId=?`,
    [userId],
    res
  );
  if (!result) return;
  const row = result[0];
  res.status(200).send({
    userId,
    email: jwtInfo.email ?? null,
    firstName: row?.firstName || jwtInfo.givenName || null,
    lastName: row?.lastName || jwtInfo.sn || null,
    showTrafficLight: row?.showTrafficLight ?? false,
    showSectionReview: row?.showSectionReview ?? true,
    notificationSeenTs: row?.notificationSeenTs ?? null,
    isVerified: !!jwtInfo.emailVerified,
    // The enum names are historical: FAU_IDM means "signed in with FAU IdM (eppn @fau.de)".
    authProvider: jwtInfo.isFauIdm ? AuthProvider.FAU_IDM : AuthProvider.EMAIL_PASSWORD,
  } as UserInformation);
}
