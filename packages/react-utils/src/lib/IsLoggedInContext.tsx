import { getCookie } from '@alea/utils';
import React, { createContext, useContext, useState, useEffect } from 'react';
import axios from 'axios';

interface IsLoggedInContextType {
  loggedIn: boolean;
  loginCheckPending: boolean;
}
export const IsLoggedInContext = createContext<IsLoggedInContextType>({
  loggedIn: false,
  loginCheckPending: true,
});
export const useIsLoggedIn = () => {
  return useContext(IsLoggedInContext);
};

export const IsLoggedInProvider = ({ children }: { children: React.ReactNode }) => {
  const [loggedIn, setLoggedIn] = useState(false);
  const [loginCheckPending, setLoginCheckPending] = useState(true);

  useEffect(() => {
    axios
      .get('/oauth2/userinfo')
      .then(() => {
        setLoggedIn(true);
        // Legacy sync checks (isLoggedInViaCookie) read this client-side cookie.
        if (getCookie('is_logged_in') !== 'true') {
          document.cookie = 'is_logged_in=true; Path=/; SameSite=Lax; Max-Age=86400';
          window.location.reload();
        }
      })
      .catch((err) => {
        console.error('Error checking login status:', err);
        document.cookie = 'is_logged_in=; Path=/; SameSite=Lax; Max-Age=0';
        setLoggedIn(false);
      })
      .finally(() => {
        setLoginCheckPending(false);
      });
  }, []);
  return (
    <IsLoggedInContext.Provider value={{ loggedIn, loginCheckPending: loginCheckPending }}>
      {children}
    </IsLoggedInContext.Provider>
  );
};
