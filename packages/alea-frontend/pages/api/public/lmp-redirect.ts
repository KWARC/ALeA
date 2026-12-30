import axios, { AxiosError } from 'axios';
import type { NextApiRequest, NextApiResponse } from 'next';
import { checkIfPostOrSetError, getTokenToForward } from '../comment-utils';

const SERVER_TO_ADDRESS = {
  lmp: process.env['NEXT_PUBLIC_LMP_URL'],
  auth: process.env['NEXT_PUBLIC_AUTH_SERVER_URL'],
};

export async function lmpRedirect(
  server: 'lmp' | 'auth',
  apiUrl: string,
  requestType: 'GET' | 'POST',
  defaultVal: any,
  data?: any,
  token?: string
) {
  if (!token) return defaultVal;
  const headers = {
    Authorization: `Bearer ${token}`,
  };
  const serverAddress = SERVER_TO_ADDRESS[server];
  const fullUrl = `${serverAddress}/${apiUrl}`;
  const resp =
    requestType === 'POST'
      ? await axios.post(fullUrl, data, { headers })
      : await axios.get(fullUrl, { headers });
  return resp.data;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!checkIfPostOrSetError(req, res)) return;
  try {
    const { server, apiUrl, requestType, defaultVal, data } = req.body;
    // The Keycloak token is for LMP only, never for the old auth server.
    const token = server === 'lmp' ? await getTokenToForward(req) : undefined;
    const result = await lmpRedirect(
      server,
      apiUrl,
      requestType,
      defaultVal,
      data,
      token
    );
    return res.status(200).json(result);
  } catch (err) {
    const error = err as Error | AxiosError;
    if (axios.isAxiosError(error)) {
      console.error('LMP request failed:', req.body?.apiUrl, error.response?.status ?? error.code);
      return res.status(error.response?.status || 500).json({
        error: error.response?.data || 'Internal Server Error',
      });
    } else {
      console.error('LMP Redirect Error:', error);
      return res.status(500).json({ error: 'Internal Server Error' });
    }
  }
}
