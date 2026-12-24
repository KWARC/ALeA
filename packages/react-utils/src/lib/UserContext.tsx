import { createContext, useContext, useEffect, useState } from 'react';
import { getUserInformation, UserInfo } from '@alea/spec';
import {
  ACCOUNT_BLOCK_CODES,
  AccountBlockCode,
  EMAIL_POLICY_CODES,
  EmailPolicyError,
} from '@alea/utils';

interface UserContextType {
  user?: UserInfo | null;
  isUserLoading: boolean;
  /** Set when the server blocks this account because of its email. */
  emailPolicyError?: EmailPolicyError;
  /** Set when the account is not migrated (yet). */
  accountBlock?: AccountBlockCode;
  refresh: () => Promise<void>;
}

const UserContext = createContext<UserContextType>({
  user: null,
  isUserLoading: true,
  refresh: async () => {},
});

export const useCurrentUser = () => useContext(UserContext);

export const UserContextProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState<UserInfo | null>(null);
  const [isUserLoading, setIsUserLoading] = useState(true);
  const [emailPolicyError, setEmailPolicyError] = useState<EmailPolicyError>();
  const [accountBlock, setAccountBlock] = useState<AccountBlockCode>();
  const load = async () => {
    setIsUserLoading(true);
    try {
      // Keycloak test setup: identity comes from the verified JWT on the server (sub), not from LMP.
      const info = await getUserInformation(true);
      setEmailPolicyError(undefined);
      setAccountBlock(undefined);
      if (info?.userId) {
        const givenName = info.firstName ?? '';
        const sn = info.lastName ?? '';
        setUser({
          userId: info.userId,
          givenName,
          sn,
          fullName: `${givenName} ${sn}`.trim(),
          issued: 0,
        });
      } else {
        setUser(null);
      }
    } catch (err: any) {
      const body = err?.response?.data;
      setEmailPolicyError(EMAIL_POLICY_CODES.includes(body?.code) ? body : undefined);
      setAccountBlock(ACCOUNT_BLOCK_CODES.includes(body?.code) ? body.code : undefined);
      setUser(null);
    } finally {
      setIsUserLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  return (
    <UserContext.Provider value={{ user, isUserLoading, emailPolicyError, accountBlock, refresh: load }}>{children}</UserContext.Provider>
  );
};
