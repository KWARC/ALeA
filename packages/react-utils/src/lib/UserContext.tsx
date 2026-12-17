import { createContext, useContext, useEffect, useState } from 'react';
import { getUserInformation, UserInfo } from '@alea/spec';

interface UserContextType {
  user?: UserInfo | null;
  isUserLoading: boolean;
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
  const load = async () => {
    setIsUserLoading(true);
    try {
      // Keycloak test setup: identity comes from the verified JWT on the server (sub), not from LMP.
      const info = await getUserInformation(true);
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
    } catch (err) {
      setUser(null);
    } finally {
      setIsUserLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  return (
    <UserContext.Provider value={{ user, isUserLoading, refresh: load }}>{children}</UserContext.Provider>
  );
};
