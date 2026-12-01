import { request } from './httpClient';

export interface AccountActivationResponse {
  usuarioId: string;
  email: string;
  rol: string;
}

export function activateInvitedAccount(token: string, password: string): Promise<AccountActivationResponse> {
  return request<AccountActivationResponse>('/v1/auth/activacion', {
    method: 'POST',
    omitAccessToken: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, password }),
  });
}
