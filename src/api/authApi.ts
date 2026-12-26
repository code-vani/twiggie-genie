import type {
  AuthSessionResponse,
  LoginRequestPayload,
  ProfileUpdatePayload,
  SignupRequestPayload,
  UserProfileDTO,
} from '../../shared/types/auth.ts';
import { ApiError, parseJsonResponse } from './apiClient.ts';

export async function signupAccount(
  payload: SignupRequestPayload
): Promise<AuthSessionResponse> {
  const response = await fetch('/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<AuthSessionResponse>(response);
}

export async function loginAccount(
  payload: LoginRequestPayload
): Promise<AuthSessionResponse> {
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<AuthSessionResponse>(response);
}

export async function logoutAccount(token: string): Promise<void> {
  const response = await fetch('/api/auth/logout', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!response.ok && response.status !== 401) {
    let errorMessage = 'Failed to sign out.';
    try {
      const data = (await response.json()) as { error?: string };
      if (data.error) errorMessage = data.error;
    } catch {}
    throw new ApiError(errorMessage, response.status);
  }
}

export async function fetchProfile(token: string): Promise<UserProfileDTO> {
  const response = await fetch('/api/profile', {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  const data = await parseJsonResponse<{ profile: UserProfileDTO }>(response);
  return data.profile;
}

export async function updateProfile(
  token: string,
  payload: ProfileUpdatePayload
): Promise<UserProfileDTO> {
  const response = await fetch('/api/profile', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{ profile: UserProfileDTO }>(response);
  return data.profile;
}
