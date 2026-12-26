import crypto from 'node:crypto';
import {
  EVAL_SESSION_TTL_MS,
  REGULAR_SESSION_TTL_MS,
} from '../../backend/auth/constants.ts';
import {
  generateOpaqueToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '../../backend/auth/security.ts';
import {
  AuthConflictError,
  AuthNotFoundError,
  AuthUnauthorizedError,
  type AuthenticatedSessionContext,
  type AuthStore,
} from '../../backend/auth/store.ts';
import {
  validateEvalTokenPayload,
  validateLoginPayload,
  validateProfileUpdatePayload,
  validateSignupPayload,
} from '../../backend/auth/validators.ts';
import type {
  AuthSessionResponse,
  EvalTokenResponse,
  SupportedCity,
  UserAccountType,
  UserProfileDTO,
} from '../../shared/types/auth.ts';

interface StoredUser {
  id: string;
  email: string;
  userType: UserAccountType;
}

interface StoredCredential {
  userId: string;
  passwordHash: string;
}

interface StoredSession {
  id: string;
  userId: string;
  tokenHash: string;
  sessionType: UserAccountType;
  expiresAt: Date;
  revokedAt: Date | null;
}

export class InMemoryAuthStore implements AuthStore {
  readonly users = new Map<string, StoredUser>();
  readonly credentials = new Map<string, StoredCredential>();
  readonly sessions = new Map<string, StoredSession>();
  readonly profiles = new Map<string, UserProfileDTO>();

  async signup(rawBody: unknown): Promise<AuthSessionResponse> {
    const input = validateSignupPayload(rawBody);

    for (const user of this.users.values()) {
      if (user.email === input.email) {
        throw new AuthConflictError('An account with this email already exists.');
      }
    }

    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(input.password);
    const rawToken = generateOpaqueToken();
    const tokenHash = hashSessionToken(rawToken);
    const expiresAt = new Date(Date.now() + REGULAR_SESSION_TTL_MS);

    this.users.set(userId, {
      id: userId,
      email: input.email,
      userType: 'regular',
    });
    this.credentials.set(userId, {
      userId,
      passwordHash,
    });

    const profile: UserProfileDTO = {
      userId,
      userType: 'regular',
      name: input.name,
      email: input.email,
      deliveryAddress: input.deliveryAddress,
      city: input.city,
      lat: input.lat,
      lng: input.lng,
      diet: input.diet,
      allergens: [...input.allergens],
      defaultBudget: input.defaultBudget,
    };
    this.profiles.set(userId, profile);

    const sessionId = crypto.randomUUID();
    this.sessions.set(sessionId, {
      id: sessionId,
      userId,
      tokenHash,
      sessionType: 'regular',
      expiresAt,
      revokedAt: null,
    });

    return {
      token: rawToken,
      expiresAt: expiresAt.toISOString(),
      user: { ...profile, allergens: [...profile.allergens] },
    };
  }

  async login(rawBody: unknown): Promise<AuthSessionResponse> {
    const input = validateLoginPayload(rawBody);

    let matchedUser: StoredUser | undefined;
    for (const user of this.users.values()) {
      if (user.email === input.email) {
        matchedUser = user;
        break;
      }
    }

    if (!matchedUser || matchedUser.userType !== 'regular') {
      throw new AuthUnauthorizedError('Invalid email or password.');
    }

    const cred = this.credentials.get(matchedUser.id);
    if (!cred) {
      throw new AuthUnauthorizedError('Invalid email or password.');
    }

    const matches = await verifyPassword(input.password, cred.passwordHash);
    if (!matches) {
      throw new AuthUnauthorizedError('Invalid email or password.');
    }

    const profile = this.profiles.get(matchedUser.id);
    if (!profile) {
      throw new AuthNotFoundError('User profile not found.');
    }

    const rawToken = generateOpaqueToken();
    const tokenHash = hashSessionToken(rawToken);
    const expiresAt = new Date(Date.now() + REGULAR_SESSION_TTL_MS);
    const sessionId = crypto.randomUUID();

    this.sessions.set(sessionId, {
      id: sessionId,
      userId: matchedUser.id,
      tokenHash,
      sessionType: 'regular',
      expiresAt,
      revokedAt: null,
    });

    return {
      token: rawToken,
      expiresAt: expiresAt.toISOString(),
      user: { ...profile, allergens: [...profile.allergens] },
    };
  }

  async authenticateToken(rawToken: string): Promise<AuthenticatedSessionContext> {
    const tokenHash = hashSessionToken(rawToken);
    const now = Date.now();

    for (const session of this.sessions.values()) {
      if (
        session.tokenHash === tokenHash &&
        session.revokedAt === null &&
        session.expiresAt.getTime() > now
      ) {
        const user = this.users.get(session.userId);
        if (!user) {
          break;
        }
        return {
          sessionId: session.id,
          userId: session.userId,
          userType: user.userType,
          expiresAt: session.expiresAt,
        };
      }
    }

    throw new AuthUnauthorizedError('Invalid or expired authentication token.');
  }

  async logoutSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.revokedAt = new Date();
    }
  }

  async getProfile(userId: string): Promise<UserProfileDTO> {
    const profile = this.profiles.get(userId);
    if (!profile) {
      throw new AuthNotFoundError('User profile not found.');
    }
    return { ...profile, allergens: [...profile.allergens] };
  }

  async updateProfile(userId: string, rawBody: unknown): Promise<UserProfileDTO> {
    const existing = this.profiles.get(userId);
    if (!existing) {
      throw new AuthNotFoundError('User profile not found.');
    }

    const updates = validateProfileUpdatePayload(rawBody, existing.city as SupportedCity);
    const next: UserProfileDTO = {
      ...existing,
      ...updates,
      allergens: updates.allergens ? [...updates.allergens] : [...existing.allergens],
    };
    this.profiles.set(userId, next);
    return { ...next, allergens: [...next.allergens] };
  }

  async createEvalToken(rawBody: unknown): Promise<EvalTokenResponse> {
    const input = validateEvalTokenPayload(rawBody);
    const userId = crypto.randomUUID();
    const evalEmail = `eval-${userId}@eval.twiggy.local`;
    const unloginablePasswordHash = await hashPassword(
      crypto.randomBytes(32).toString('base64url')
    );
    const rawToken = generateOpaqueToken();
    const tokenHash = hashSessionToken(rawToken);
    const expiresAt = new Date(Date.now() + EVAL_SESSION_TTL_MS);

    this.users.set(userId, {
      id: userId,
      email: evalEmail,
      userType: 'eval',
    });
    this.credentials.set(userId, {
      userId,
      passwordHash: unloginablePasswordHash,
    });
    this.profiles.set(userId, {
      userId,
      userType: 'eval',
      name: `Eval User (${input.city})`,
      email: evalEmail,
      deliveryAddress: '',
      city: input.city,
      lat: input.lat,
      lng: input.lng,
      diet: input.diet,
      allergens: [...input.allergens],
      defaultBudget: input.budget,
    });

    const sessionId = crypto.randomUUID();
    this.sessions.set(sessionId, {
      id: sessionId,
      userId,
      tokenHash,
      sessionType: 'eval',
      expiresAt,
      revokedAt: null,
    });

    return { token: rawToken };
  }

  expireTokenForTest(rawToken: string): void {
    const tokenHash = hashSessionToken(rawToken);
    for (const session of this.sessions.values()) {
      if (session.tokenHash === tokenHash) {
        session.expiresAt = new Date(Date.now() - 60_000);
      }
    }
  }
}
