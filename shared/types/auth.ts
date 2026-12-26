export type SupportedDiet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export type SupportedCity =
  | 'Bengaluru'
  | 'Mumbai'
  | 'Delhi'
  | 'Hyderabad'
  | 'Chennai'
  | 'Pune';

export type UserAccountType = 'regular' | 'eval';

export interface UserProfileDTO {
  userId: string;
  userType: UserAccountType;
  name: string;
  email: string;
  deliveryAddress: string;
  city: SupportedCity | string;
  lat: number;
  lng: number;
  diet: SupportedDiet;
  allergens: string[];
  defaultBudget: number | null;
}

export interface SignupRequestPayload {
  name: string;
  email: string;
  password: string;
  deliveryAddress?: string;
  city: string;
  lat?: number;
  lng?: number;
  diet?: string;
  allergens?: string[];
  defaultBudget?: number | null;
}

export interface LoginRequestPayload {
  email: string;
  password: string;
}

export interface ProfileUpdatePayload {
  name?: string;
  deliveryAddress?: string;
  city?: string;
  lat?: number;
  lng?: number;
  diet?: string;
  allergens?: string[];
  defaultBudget?: number | null;
}

export interface AuthSessionResponse {
  token: string;
  expiresAt: string;
  user: UserProfileDTO;
}

export interface EvalTokenRequestPayload {
  diet: string;
  allergens?: string[];
  city: string;
  budget?: number | null;
}

export interface EvalTokenResponse {
  token: string;
}
