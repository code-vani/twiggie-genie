import crypto from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { TwiggyDatabase } from '../../database/connection.ts';
import {
  authCredentials,
  authSessions,
  userProfiles,
  users,
} from '../../database/schema.ts';
import type {
  AuthSessionResponse,
  EvalTokenResponse,
  SupportedCity,
  SupportedDiet,
  UserAccountType,
  UserProfileDTO,
} from '../../shared/types/auth.ts';
import { EVAL_SESSION_TTL_MS, REGULAR_SESSION_TTL_MS } from './constants.ts';
import { generateOpaqueToken, hashPassword, hashSessionToken, verifyPassword } from './security.ts';
import {
  validateEvalTokenPayload,
  validateLoginPayload,
  validateProfileUpdatePayload,
  validateSignupPayload,
} from './validators.ts';

export class AuthConflictError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'AuthConflictError';
  }
}

export class AuthUnauthorizedError extends Error {
  readonly statusCode = 401;
  constructor(message: string) {
    super(message);
    this.name = 'AuthUnauthorizedError';
  }
}

export class AuthForbiddenError extends Error {
  readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'AuthForbiddenError';
  }
}

export class AuthNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = 'AuthNotFoundError';
  }
}

export interface AuthenticatedSessionContext {
  sessionId: string;
  userId: string;
  userType: UserAccountType;
  expiresAt: Date;
}

export interface AuthStore {
  signup(rawBody: unknown): Promise<AuthSessionResponse>;
  login(rawBody: unknown): Promise<AuthSessionResponse>;
  authenticateToken(rawToken: string): Promise<AuthenticatedSessionContext>;
  logoutSession(sessionId: string): Promise<void>;
  getProfile(userId: string): Promise<UserProfileDTO>;
  updateProfile(userId: string, rawBody: unknown): Promise<UserProfileDTO>;
  createEvalToken(rawBody: unknown): Promise<EvalTokenResponse>;
}

function toProfileDTO(
  row: typeof userProfiles.$inferSelect,
  userType: UserAccountType
): UserProfileDTO {
  return {
    userId: row.userId,
    userType,
    name: row.name,
    email: row.email,
    deliveryAddress: row.deliveryAddress,
    city: row.city as SupportedCity,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet as SupportedDiet,
    allergens: [...row.allergens],
    defaultBudget: row.defaultBudget ?? null,
  };
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === '23505';
}

export function createDrizzleAuthStore(getDb: () => TwiggyDatabase): AuthStore {
  return {
    async signup(rawBody: unknown): Promise<AuthSessionResponse> {
      const input = validateSignupPayload(rawBody);
      const db = getDb();

      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, input.email))
        .limit(1);

      if (existing.length > 0) {
        throw new AuthConflictError('An account with this email already exists.');
      }

      const passwordHash = await hashPassword(input.password);
      const rawToken = generateOpaqueToken();
      const tokenHash = hashSessionToken(rawToken);
      const expiresAt = new Date(Date.now() + REGULAR_SESSION_TTL_MS);

      try {
        const profile = await db.transaction(async (tx) => {
          const [createdUser] = await tx
            .insert(users)
            .values({
              email: input.email,
              userType: 'regular',
            })
            .returning();

          await tx.insert(authCredentials).values({
            userId: createdUser.id,
            passwordHash,
            algorithm: 'bcrypt',
          });

          const [createdProfile] = await tx
            .insert(userProfiles)
            .values({
              userId: createdUser.id,
              name: input.name,
              email: input.email,
              deliveryAddress: input.deliveryAddress,
              city: input.city,
              lat: input.lat,
              lng: input.lng,
              diet: input.diet,
              allergens: input.allergens,
              defaultBudget: input.defaultBudget,
            })
            .returning();

          await tx.insert(authSessions).values({
            userId: createdUser.id,
            tokenHash,
            sessionType: 'regular',
            expiresAt,
          });

          return toProfileDTO(createdProfile, 'regular');
        });

        return {
          token: rawToken,
          expiresAt: expiresAt.toISOString(),
          user: profile,
        };
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AuthConflictError('An account with this email already exists.');
        }
        throw error;
      }
    },

    async login(rawBody: unknown): Promise<AuthSessionResponse> {
      const input = validateLoginPayload(rawBody);
      const db = getDb();

      const [userRow] = await db
        .select()
        .from(users)
        .where(eq(users.email, input.email))
        .limit(1);

      if (!userRow || userRow.userType !== 'regular') {
        throw new AuthUnauthorizedError('Invalid email or password.');
      }

      const [credRow] = await db
        .select()
        .from(authCredentials)
        .where(eq(authCredentials.userId, userRow.id))
        .limit(1);

      if (!credRow) {
        throw new AuthUnauthorizedError('Invalid email or password.');
      }

      const passwordMatches = await verifyPassword(input.password, credRow.passwordHash);
      if (!passwordMatches) {
        throw new AuthUnauthorizedError('Invalid email or password.');
      }

      const [profileRow] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.userId, userRow.id))
        .limit(1);

      if (!profileRow) {
        throw new AuthNotFoundError('User profile not found.');
      }

      const rawToken = generateOpaqueToken();
      const tokenHash = hashSessionToken(rawToken);
      const expiresAt = new Date(Date.now() + REGULAR_SESSION_TTL_MS);

      await db.insert(authSessions).values({
        userId: userRow.id,
        tokenHash,
        sessionType: 'regular',
        expiresAt,
      });

      return {
        token: rawToken,
        expiresAt: expiresAt.toISOString(),
        user: toProfileDTO(profileRow, 'regular'),
      };
    },

    async authenticateToken(rawToken: string): Promise<AuthenticatedSessionContext> {
      const db = getDb();
      const tokenHash = hashSessionToken(rawToken);
      const now = new Date();

      const rows = await db
        .select({
          sessionId: authSessions.id,
          userId: authSessions.userId,
          userType: users.userType,
          expiresAt: authSessions.expiresAt,
        })
        .from(authSessions)
        .innerJoin(users, eq(authSessions.userId, users.id))
        .where(
          and(
            eq(authSessions.tokenHash, tokenHash),
            isNull(authSessions.revokedAt),
            gt(authSessions.expiresAt, now)
          )
        )
        .limit(1);

      const session = rows[0];
      if (!session) {
        throw new AuthUnauthorizedError('Invalid or expired authentication token.');
      }

      return {
        sessionId: session.sessionId,
        userId: session.userId,
        userType: session.userType as UserAccountType,
        expiresAt: session.expiresAt,
      };
    },

    async logoutSession(sessionId: string): Promise<void> {
      const db = getDb();
      await db
        .update(authSessions)
        .set({ revokedAt: new Date() })
        .where(eq(authSessions.id, sessionId));
    },

    async getProfile(userId: string): Promise<UserProfileDTO> {
      const db = getDb();
      const rows = await db
        .select({
          profile: userProfiles,
          userType: users.userType,
        })
        .from(userProfiles)
        .innerJoin(users, eq(userProfiles.userId, users.id))
        .where(eq(userProfiles.userId, userId))
        .limit(1);

      const match = rows[0];
      if (!match) {
        throw new AuthNotFoundError('User profile not found.');
      }

      return toProfileDTO(match.profile, match.userType as UserAccountType);
    },

    async updateProfile(userId: string, rawBody: unknown): Promise<UserProfileDTO> {
      const db = getDb();
      const currentRows = await db
        .select({
          profile: userProfiles,
          userType: users.userType,
        })
        .from(userProfiles)
        .innerJoin(users, eq(userProfiles.userId, users.id))
        .where(eq(userProfiles.userId, userId))
        .limit(1);

      const current = currentRows[0];
      if (!current) {
        throw new AuthNotFoundError('User profile not found.');
      }

      const updates = validateProfileUpdatePayload(
        rawBody,
        current.profile.city as SupportedCity
      );

      if (Object.keys(updates).length === 0) {
        return toProfileDTO(current.profile, current.userType as UserAccountType);
      }

      const [updated] = await db
        .update(userProfiles)
        .set({
          ...updates,
          updatedAt: new Date(),
        })
        .where(eq(userProfiles.userId, userId))
        .returning();

      return toProfileDTO(updated, current.userType as UserAccountType);
    },

    async createEvalToken(rawBody: unknown): Promise<EvalTokenResponse> {
      const input = validateEvalTokenPayload(rawBody);
      const db = getDb();
      const evalNonce = crypto.randomUUID();
      const evalEmail = `eval-${evalNonce}@eval.twiggy.local`;
      const unloginablePasswordHash = await hashPassword(
        crypto.randomBytes(32).toString('base64url')
      );
      const rawToken = generateOpaqueToken();
      const tokenHash = hashSessionToken(rawToken);
      const expiresAt = new Date(Date.now() + EVAL_SESSION_TTL_MS);

      await db.transaction(async (tx) => {
        const [createdUser] = await tx
          .insert(users)
          .values({
            email: evalEmail,
            userType: 'eval',
          })
          .returning();

        await tx.insert(authCredentials).values({
          userId: createdUser.id,
          passwordHash: unloginablePasswordHash,
          algorithm: 'bcrypt',
        });

        await tx.insert(userProfiles).values({
          userId: createdUser.id,
          name: `Eval User (${input.city})`,
          email: evalEmail,
          deliveryAddress: '',
          city: input.city,
          lat: input.lat,
          lng: input.lng,
          diet: input.diet,
          allergens: input.allergens,
          defaultBudget: input.budget,
        });

        await tx.insert(authSessions).values({
          userId: createdUser.id,
          tokenHash,
          sessionType: 'eval',
          expiresAt,
        });
      });

      return { token: rawToken };
    },
  };
}
