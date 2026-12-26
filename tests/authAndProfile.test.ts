import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { CITY_DEFAULT_COORDINATES, SUPPORTED_CITIES, SUPPORTED_DIETS } from '../backend/auth/constants.ts';
import { hashSessionToken } from '../backend/auth/security.ts';
import { buildApp } from '../backend/app.ts';
import { InMemoryAuthStore } from './helpers/inMemoryAuthStore.ts';

describe('Phase 2A — Authentication, Profiles, and Eval Token API', () => {
  let store: InMemoryAuthStore;
  let app: FastifyInstance;

  beforeEach(() => {
    store = new InMemoryAuthStore();
    app = buildApp({ authStore: store });
  });

  afterEach(async () => {
    await app.close();
  });

  it('signs up a user, hashes password with bcrypt, hashes session token, and returns user + token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        name: 'Ananya Rao',
        email: '  Ananya.Rao@Example.COM ',
        password: 'StrongPassword123!',
        deliveryAddress: '42 Indiranagar 100ft Rd',
        city: 'Bengaluru',
        diet: 'veg',
        allergens: ['Peanut', 'dairy', 'peanut'],
        defaultBudget: 650,
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(typeof body.token).toBe('string');
    expect(body.token.length).toBeGreaterThan(20);
    expect(typeof body.expiresAt).toBe('string');
    expect(body.user).toMatchObject({
      userType: 'regular',
      name: 'Ananya Rao',
      email: 'ananya.rao@example.com',
      deliveryAddress: '42 Indiranagar 100ft Rd',
      city: 'Bengaluru',
      lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
      lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
      diet: 'veg',
      allergens: ['dairy', 'peanut'],
      defaultBudget: 650,
    });
    expect(body.user.password).toBeUndefined();
    expect(body.user.passwordHash).toBeUndefined();

    // Stored credentials must be hashed and never equal plaintext password
    const cred = store.credentials.get(body.user.userId);
    expect(cred?.passwordHash).toBeDefined();
    expect(cred?.passwordHash).not.toBe('StrongPassword123!');
    expect(cred?.passwordHash.startsWith('$2')).toBe(true);

    // Stored session must hold SHA-256 hash rather than raw token
    const session = Array.from(store.sessions.values())[0];
    expect(session.tokenHash).toBe(hashSessionToken(body.token));
    expect(session.tokenHash).not.toBe(body.token);
  });

  it('rejects duplicate email signup case-insensitively with 409 Conflict', async () => {
    const payload = {
      name: 'Rohan Mehta',
      email: 'rohan@example.com',
      password: 'Password123!',
      city: 'Mumbai',
      diet: 'nonveg',
    };

    const first = await app.inject({ method: 'POST', url: '/api/auth/signup', payload });
    expect(first.statusCode).toBe(201);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { ...payload, email: 'ROHAN@Example.com' },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error).toMatch(/already exists/i);
  });

  it('logs in a valid regular user and rejects invalid passwords with 401', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        name: 'Kavya Nair',
        email: 'kavya@example.com',
        password: 'CorrectHorseBattery99',
        city: 'Chennai',
        diet: 'eggetarian',
      },
    });

    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'kavya@example.com',
        password: 'WrongPassword99',
      },
    });
    expect(badLogin.statusCode).toBe(401);

    const goodLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'KAVYA@example.com',
        password: 'CorrectHorseBattery99',
      },
    });
    expect(goodLogin.statusCode).toBe(200);
    const loginBody = goodLogin.json();
    expect(typeof loginBody.token).toBe('string');
    expect(loginBody.user.email).toBe('kavya@example.com');
    expect(loginBody.user.city).toBe('Chennai');
    expect(loginBody.user.diet).toBe('eggetarian');
  });

  it('rejects missing, malformed, expired, and logged-out tokens with 401', async () => {
    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        name: 'Vikram Singh',
        email: 'vikram@example.com',
        password: 'ValidPassword123!',
        city: 'Delhi',
        diet: 'jain',
      },
    });
    const token1: string = signup.json().token;

    // Missing token
    const missingRes = await app.inject({ method: 'GET', url: '/api/profile' });
    expect(missingRes.statusCode).toBe(401);

    // Invalid token
    const invalidRes = await app.inject({
      method: 'GET',
      url: '/api/profile',
      headers: { authorization: 'Bearer definitely-not-a-valid-token' },
    });
    expect(invalidRes.statusCode).toBe(401);

    // Logout revokes token
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: `Bearer ${token1}` },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(logoutRes.json()).toEqual({ success: true });

    const afterLogout = await app.inject({
      method: 'GET',
      url: '/api/profile',
      headers: { authorization: `Bearer ${token1}` },
    });
    expect(afterLogout.statusCode).toBe(401);

    // Login again, then simulate token expiration
    const relogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'vikram@example.com', password: 'ValidPassword123!' },
    });
    const token2: string = relogin.json().token;
    store.expireTokenForTest(token2);

    const expiredRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token2}` },
    });
    expect(expiredRes.statusCode).toBe(401);
  });

  it('retrieves and updates the authenticated user profile, auto-updating city coordinates when city changes', async () => {
    const signup = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        name: 'Meera Iyer',
        email: 'meera@example.com',
        password: 'ValidPassword123!',
        deliveryAddress: '12 Jubilee Hills',
        city: 'Hyderabad',
        diet: 'veg',
        allergens: ['soy'],
        defaultBudget: 400,
      },
    });
    const token: string = signup.json().token;

    const getRes = await app.inject({
      method: 'GET',
      url: '/api/profile',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().profile.city).toBe('Hyderabad');

    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/profile',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: 'Meera Iyer-Patel',
        deliveryAddress: '99 Koregaon Park Lane 6',
        city: 'Pune',
        diet: 'jain',
        allergens: ['dairy', 'gluten'],
        defaultBudget: 800,
      },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json().profile).toMatchObject({
      name: 'Meera Iyer-Patel',
      deliveryAddress: '99 Koregaon Park Lane 6',
      city: 'Pune',
      lat: CITY_DEFAULT_COORDINATES.Pune.lat,
      lng: CITY_DEFAULT_COORDINATES.Pune.lng,
      diet: 'jain',
      allergens: ['dairy', 'gluten'],
      defaultBudget: 800,
    });

    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/profile',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        lat: 18.5362,
        lng: 73.894,
        defaultBudget: null,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().profile).toMatchObject({
      lat: 18.5362,
      lng: 73.894,
      defaultBudget: null,
    });
  });

  it('prevents cross-user profile retrieval and modification with 403 Forbidden', async () => {
    const userA = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        name: 'User One',
        email: 'user1@example.com',
        password: 'ValidPassword123!',
        city: 'Bengaluru',
        diet: 'veg',
      },
    });
    const userB = await app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: {
        name: 'User Two',
        email: 'user2@example.com',
        password: 'ValidPassword123!',
        city: 'Mumbai',
        diet: 'nonveg',
      },
    });

    const tokenA: string = userA.json().token;
    const idA: string = userA.json().user.userId;
    const idB: string = userB.json().user.userId;

    // Self access via :userId succeeds
    const selfRes = await app.inject({
      method: 'GET',
      url: `/api/profile/${idA}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(selfRes.statusCode).toBe(200);

    // Cross-user GET rejected with 403
    const crossGet = await app.inject({
      method: 'GET',
      url: `/api/profile/${idB}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(crossGet.statusCode).toBe(403);

    // Cross-user PUT rejected with 403
    const crossPut = await app.inject({
      method: 'PUT',
      url: `/api/profile/${idB}`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { city: 'Delhi' },
    });
    expect(crossPut.statusCode).toBe(403);

    // Body userId tampering on /api/profile rejected with 403
    const bodyTamper = await app.inject({
      method: 'PUT',
      url: '/api/profile',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { userId: idB, city: 'Delhi' },
    });
    expect(bodyTamper.statusCode).toBe(403);

    // Verify User Two's profile remained untouched
    expect(store.profiles.get(idB)?.city).toBe('Mumbai');
  });

  it('implements POST /api/eval/token returning exact { token } contract and fresh isolated eval user per request', async () => {
    const eval1Res = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      payload: {
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: 500,
      },
    });
    expect(eval1Res.statusCode).toBe(200);
    const eval1Json = eval1Res.json();
    expect(Object.keys(eval1Json)).toEqual(['token']);
    expect(typeof eval1Json.token).toBe('string');

    const eval2Res = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      payload: {
        diet: 'jain',
        allergens: ['peanut', 'dairy'],
        city: 'Mumbai',
        budget: 750,
      },
    });
    expect(eval2Res.statusCode).toBe(200);
    const eval2Json = eval2Res.json();
    expect(Object.keys(eval2Json)).toEqual(['token']);
    expect(eval2Json.token).not.toBe(eval1Json.token);

    const profile1Res = await app.inject({
      method: 'GET',
      url: '/api/profile',
      headers: { authorization: `Bearer ${eval1Json.token}` },
    });
    const profile2Res = await app.inject({
      method: 'GET',
      url: '/api/profile',
      headers: { authorization: `Bearer ${eval2Json.token}` },
    });

    expect(profile1Res.statusCode).toBe(200);
    expect(profile2Res.statusCode).toBe(200);

    const p1 = profile1Res.json().profile;
    const p2 = profile2Res.json().profile;

    expect(p1.userId).not.toBe(p2.userId);
    expect(p1).toMatchObject({
      userType: 'eval',
      deliveryAddress: '',
      city: 'Bengaluru',
      lat: CITY_DEFAULT_COORDINATES.Bengaluru.lat,
      lng: CITY_DEFAULT_COORDINATES.Bengaluru.lng,
      diet: 'veg',
      allergens: [],
      defaultBudget: 500,
    });
    expect(p2).toMatchObject({
      userType: 'eval',
      deliveryAddress: '',
      city: 'Mumbai',
      lat: CITY_DEFAULT_COORDINATES.Mumbai.lat,
      lng: CITY_DEFAULT_COORDINATES.Mumbai.lng,
      diet: 'jain',
      allergens: ['dairy', 'peanut'],
      defaultBudget: 750,
    });

    // Eval token 1 cannot read Eval token 2's profile
    const crossEvalGet = await app.inject({
      method: 'GET',
      url: `/api/profile/${p2.userId}`,
      headers: { authorization: `Bearer ${eval1Json.token}` },
    });
    expect(crossEvalGet.statusCode).toBe(403);

    // Eval accounts cannot sign in via regular password login
    const evalLoginAttempt = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: p1.email, password: 'any-password-123' },
    });
    expect(evalLoginAttempt.statusCode).toBe(401);
  });

  it('validates all supported diets and cities and rejects unsupported values with 400 Bad Request', async () => {
    for (const diet of SUPPORTED_DIETS) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/eval/token',
        payload: {
          diet,
          allergens: [],
          city: 'Bengaluru',
          budget: 500,
        },
      });
      expect(res.statusCode).toBe(200);
    }

    for (const city of SUPPORTED_CITIES) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/eval/token',
        payload: {
          diet: 'veg',
          allergens: [],
          city,
          budget: 500,
        },
      });
      expect(res.statusCode).toBe(200);
      const profileRes = await app.inject({
        method: 'GET',
        url: '/api/profile',
        headers: { authorization: `Bearer ${res.json().token}` },
      });
      expect(profileRes.json().profile.lat).toBe(CITY_DEFAULT_COORDINATES[city].lat);
      expect(profileRes.json().profile.lng).toBe(CITY_DEFAULT_COORDINATES[city].lng);
    }

    const badDiet = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      payload: { diet: 'keto', allergens: [], city: 'Bengaluru', budget: 500 },
    });
    expect(badDiet.statusCode).toBe(400);

    const badCity = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      payload: { diet: 'veg', allergens: [], city: 'Kolkata', budget: 500 },
    });
    expect(badCity.statusCode).toBe(400);

    const badBudget = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      payload: { diet: 'veg', allergens: [], city: 'Bengaluru', budget: -100 },
    });
    expect(badBudget.statusCode).toBe(400);

    const badAllergen = await app.inject({
      method: 'POST',
      url: '/api/eval/token',
      payload: { diet: 'veg', allergens: ['unknown_spice'], city: 'Bengaluru', budget: 500 },
    });
    expect(badAllergen.statusCode).toBe(400);
  });
});
