import { isLoggedInViaCookie } from '@alea/utils';
import axios, { AxiosRequestConfig } from 'axios';

/**
 * For public routes whose answer depends on who is asking. Each one answers at `/api-public/x` and at
 * `/api/public/x` (same handler), but the proxy adds the user's token to `/api/` calls only.
 * So a logged-in browser asks at the second address, and everyone else at the first.
 */
export async function publicRouteRequest<T>(
  path: string,
  config: AxiosRequestConfig = {}
): Promise<T> {
  if (isLoggedInViaCookie()) {
    try {
      return (await axios.request<T>({ ...config, url: `/api/public/${path}` })).data;
    } catch (err) {
      // Expired session, or an account the email policy rejects: still show what anyone can see.
      const status = axios.isAxiosError(err) ? err.response?.status : undefined;
      if (status !== 401 && status !== 403) throw err;
    }
  }
  return (await axios.request<T>({ ...config, url: `/api-public/${path}` })).data;
}
