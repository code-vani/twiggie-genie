import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck, Sparkles } from 'lucide-react';
import type {
  AuthSessionResponse,
  SupportedCity,
  SupportedDiet,
} from '../../shared/types/auth.ts';
import { loginAccount, signupAccount } from '../api/authApi.ts';
import type { AppRoute } from '../utils/routing.ts';

export const CITIES: SupportedCity[] = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
];

export const DIETS: Array<{ value: SupportedDiet; label: string }> = [
  { value: 'veg', label: 'Vegetarian' },
  { value: 'jain', label: 'Jain' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'Non-Veg' },
];

export const ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'sesame',
  'shellfish',
  'soy',
  'tree_nut',
];

interface LoginFormProps {
  returnToRoute?: AppRoute | null;
  noticeMessage?: string | null;
  onSuccess: (session: AuthSessionResponse) => void;
  onSwitchToSignup: () => void;
}

export function LoginForm({
  returnToRoute,
  noticeMessage,
  onSuccess,
  onSwitchToSignup,
}: LoginFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const session = await loginAccount({ email: email.trim(), password });
      onSuccess(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="mx-auto max-w-lg rounded-[2rem] tg-glass-strong p-8 sm:p-10">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-[#6b3fa0] to-[#b85d8e] text-white shadow-sm">
          <Sparkles className="h-5 w-5" />
        </span>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#9c6b21]">
            Welcome Back
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-[#2c1e35]">
            Sign in to Twiggy Genie
          </h1>
        </div>
      </div>

      <p className="mt-3 text-sm text-[#5f4f6b]">
        Access your delivery city, dietary boundaries, allergen exclusions, live cart, and Genie conversation history.
      </p>

      {noticeMessage && (
        <div
          role="status"
          className="mt-5 rounded-xl border border-[#e7d4fa] bg-[#f7f0fb] px-4 py-3 text-sm text-[#4a2b6d]"
        >
          {noticeMessage}
        </div>
      )}

      {returnToRoute && !noticeMessage && (
        <div className="mt-5 rounded-xl border border-[#e8d9ef] bg-white/80 px-4 py-3 text-xs text-[#5f4f6b]">
          Sign in to continue to{' '}
          <span className="font-semibold text-[#2c1e35] uppercase">{returnToRoute}</span>.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-sm text-rose-900"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-5">
        <div>
          <label htmlFor="login-email" className="block text-sm font-medium text-[#2c1e35]">
            Email address
          </label>
          <input
            id="login-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-4 py-2.5 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none focus:ring-2 focus:ring-[#6b3fa0]/15"
          />
        </div>

        <div>
          <label htmlFor="login-password" className="block text-sm font-medium text-[#2c1e35]">
            Password
          </label>
          <input
            id="login-password"
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Minimum 8 characters"
            className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-4 py-2.5 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none focus:ring-2 focus:ring-[#6b3fa0]/15"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-xl bg-gradient-to-r from-[#3a2449] via-[#5c3673] to-[#8c4b6e] px-5 py-3 text-sm font-semibold text-white shadow-md shadow-[#5c3673]/20 hover:opacity-95 disabled:opacity-50 transition-opacity cursor-pointer whitespace-nowrap"
        >
          {submitting ? 'Signing in...' : 'Sign In'}
        </button>
      </form>

      <div className="mt-5 flex items-center gap-2 text-xs text-[#736080]">
        <Lock className="h-3.5 w-3.5 text-[#9c6b21] shrink-0" />
        <span>Session tokens are stored strictly in memory and cleared on logout or refresh.</span>
      </div>

      <div className="mt-6 border-t border-[#eadcf0] pt-5 text-sm text-[#5f4f6b]">
        New to Twiggy Genie?{' '}
        <button
          type="button"
          onClick={onSwitchToSignup}
          className="font-semibold text-[#6b3fa0] hover:text-[#4e2a79] underline underline-offset-4 cursor-pointer"
        >
          Create your account
        </button>
      </div>
    </section>
  );
}

interface SignupFormProps {
  returnToRoute?: AppRoute | null;
  onSuccess: (session: AuthSessionResponse) => void;
  onSwitchToLogin: () => void;
}

export function SignupForm({
  returnToRoute,
  onSuccess,
  onSwitchToLogin,
}: SignupFormProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [city, setCity] = useState<SupportedCity>('Bengaluru');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [diet, setDiet] = useState<SupportedDiet>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budgetText, setBudgetText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggleAllergen(token: string) {
    setAllergens((prev) =>
      prev.includes(token) ? prev.filter((item) => item !== token) : [...prev, token]
    );
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (name.trim().length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    setSubmitting(true);
    try {
      const parsedBudget =
        budgetText.trim() === '' ? null : Number.parseInt(budgetText.trim(), 10);
      const session = await signupAccount({
        name: name.trim(),
        email: email.trim(),
        password,
        city,
        deliveryAddress: deliveryAddress.trim(),
        diet,
        allergens,
        defaultBudget: Number.isNaN(parsedBudget) ? null : parsedBudget,
      });
      onSuccess(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="mx-auto max-w-2xl rounded-[2rem] tg-glass-strong p-8 sm:p-10">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-[#6b3fa0] to-[#c6923a] text-white shadow-sm">
          <ShieldCheck className="h-5 w-5" />
        </span>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#9c6b21]">
            Dietary & Delivery Sanctuary
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-[#2c1e35]">
            Create your Twiggy Genie profile
          </h1>
        </div>
      </div>

      <p className="mt-3 text-sm text-[#5f4f6b]">
        Configure your delivery city, dietary rules, and allergen boundaries once for deterministic safety checks on every discovery and checkout.
      </p>

      {returnToRoute && (
        <div className="mt-4 rounded-xl border border-[#e8d9ef] bg-white/80 px-4 py-3 text-xs text-[#5f4f6b]">
          After creating your account, you will return directly to{' '}
          <span className="font-semibold text-[#2c1e35] uppercase">{returnToRoute}</span>.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-sm text-rose-900"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-5">
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div>
            <label htmlFor="signup-name" className="block text-sm font-medium text-[#2c1e35]">
              Full name
            </label>
            <input
              id="signup-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Aarav Mehta"
              className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-4 py-2.5 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none focus:ring-2 focus:ring-[#6b3fa0]/15"
            />
          </div>

          <div>
            <label htmlFor="signup-email" className="block text-sm font-medium text-[#2c1e35]">
              Email address
            </label>
            <input
              id="signup-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="aarav@example.com"
              className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-4 py-2.5 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none focus:ring-2 focus:ring-[#6b3fa0]/15"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div>
            <label htmlFor="signup-password" className="block text-sm font-medium text-[#2c1e35]">
              Password
            </label>
            <input
              id="signup-password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-4 py-2.5 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none focus:ring-2 focus:ring-[#6b3fa0]/15"
            />
          </div>

          <div>
            <label htmlFor="signup-city" className="block text-sm font-medium text-[#2c1e35]">
              City
            </label>
            <select
              id="signup-city"
              value={city}
              onChange={(e) => setCity(e.target.value as SupportedCity)}
              className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-4 py-2.5 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none focus:ring-2 focus:ring-[#6b3fa0]/15"
            >
              {CITIES.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor="signup-address" className="block text-sm font-medium text-[#2c1e35]">
              Delivery address
            </label>
            <input
              id="signup-address"
              type="text"
              value={deliveryAddress}
              onChange={(e) => setDeliveryAddress(e.target.value)}
              placeholder="12th Main, Indiranagar"
              className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-4 py-2.5 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none focus:ring-2 focus:ring-[#6b3fa0]/15"
            />
          </div>

          <div>
            <label htmlFor="signup-budget" className="block text-sm font-medium text-[#2c1e35]">
              Default budget (INR)
            </label>
            <input
              id="signup-budget"
              type="number"
              min={1}
              step={1}
              value={budgetText}
              onChange={(e) => setBudgetText(e.target.value)}
              placeholder="500"
              className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-4 py-2.5 text-sm tabular-nums text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none focus:ring-2 focus:ring-[#6b3fa0]/15"
            />
          </div>
        </div>

        <div>
          <span className="block text-sm font-medium text-[#2c1e35]">
            Dietary classification (hard boundary)
          </span>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 rounded-xl bg-[#f3eaf8] p-1.5">
            {DIETS.map((item) => {
              const active = diet === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setDiet(item.value)}
                  className={`rounded-lg px-3 py-2 text-sm font-medium transition-all cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-white text-[#2c1e35] shadow-sm font-semibold'
                      : 'text-[#5f4f6b] hover:text-[#2c1e35]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <span className="block text-sm font-medium text-[#2c1e35]">
            Allergens to exclude
          </span>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {ALLERGENS.map((token) => {
              const checked = allergens.includes(token);
              return (
                <label
                  key={token}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-sm cursor-pointer transition-colors ${
                    checked
                      ? 'border-[#8c4b6e] bg-[#fbeaf0]/70 text-[#2c1e35] font-medium'
                      : 'border-[#e4d5ea] bg-white/80 text-[#5f4f6b] hover:border-[#cbb3d8]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleAllergen(token)}
                    className="accent-[#6b3fa0]"
                  />
                  <span className="capitalize">{token.replace('_', ' ')}</span>
                </label>
              );
            })}
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-xl bg-gradient-to-r from-[#3a2449] via-[#673b82] to-[#9b4f78] px-5 py-3 text-sm font-semibold text-white shadow-md shadow-[#673b82]/20 hover:opacity-95 disabled:opacity-50 transition-opacity cursor-pointer whitespace-nowrap"
        >
          {submitting ? 'Creating account...' : 'Create Account'}
        </button>
      </form>

      <div className="mt-6 border-t border-[#eadcf0] pt-5 text-sm text-[#5f4f6b]">
        Already have an account?{' '}
        <button
          type="button"
          onClick={onSwitchToLogin}
          className="font-semibold text-[#6b3fa0] hover:text-[#4e2a79] underline underline-offset-4 cursor-pointer"
        >
          Sign in
        </button>
      </div>
    </section>
  );
}
