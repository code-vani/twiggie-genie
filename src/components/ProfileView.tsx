import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Globe, MessageSquare, Sparkles, Trash2, User } from 'lucide-react';
import type {
  SupportedCity,
  SupportedDiet,
  UserProfileDTO,
} from '../../shared/types/auth.ts';
import type {
  ChatLanguageHint,
  ConversationDTO,
  UserPreferenceMemoryDTO,
} from '../../shared/types/chat.ts';
import {
  deleteMemory,
  extractPreferredLanguage,
  isUnauthorizedError,
  savePreferredLanguageMemory,
} from '../api/apiClient.ts';
import { fetchProfile, updateProfile } from '../api/authApi.ts';
import { ALLERGENS, CITIES, DIETS } from './AuthForms.tsx';

interface ProfileViewProps {
  token: string;
  initialProfile: UserProfileDTO;
  memories: UserPreferenceMemoryDTO[];
  conversations: ConversationDTO[];
  onProfileUpdated: (profile: UserProfileDTO) => void;
  onMemoriesUpdated: (memories: UserPreferenceMemoryDTO[]) => void;
  onOpenConversation: (conversationId: string) => void;
  onUnauthorized: () => void;
}

const LANGUAGE_OPTIONS: Array<{ value: ChatLanguageHint; label: string; hint: string }> = [
  { value: 'en', label: 'English', hint: 'Standard English responses' },
  { value: 'hi', label: 'Hindi', hint: 'Devanagari / Hindi natural replies' },
  { value: 'hinglish', label: 'Hinglish', hint: 'Conversational Hindi + English mix' },
];

export function ProfileView({
  token,
  initialProfile,
  memories,
  conversations,
  onProfileUpdated,
  onMemoriesUpdated,
  onOpenConversation,
  onUnauthorized,
}: ProfileViewProps) {
  const [name, setName] = useState(initialProfile.name);
  const [city, setCity] = useState<SupportedCity>(initialProfile.city as SupportedCity);
  const [deliveryAddress, setDeliveryAddress] = useState(initialProfile.deliveryAddress);
  const [latText, setLatText] = useState(String(initialProfile.lat));
  const [lngText, setLngText] = useState(String(initialProfile.lng));
  const [diet, setDiet] = useState<SupportedDiet>(initialProfile.diet);
  const [allergens, setAllergens] = useState<string[]>(initialProfile.allergens);
  const [budgetText, setBudgetText] = useState(
    initialProfile.defaultBudget !== null ? String(initialProfile.defaultBudget) : ''
  );
  const [preferredLanguage, setPreferredLanguage] = useState<ChatLanguageHint>(() =>
    extractPreferredLanguage(memories)
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    setPreferredLanguage(extractPreferredLanguage(memories));
  }, [memories]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchProfile(token)
      .then((fresh) => {
        if (!active) return;
        setName(fresh.name);
        setCity(fresh.city as SupportedCity);
        setDeliveryAddress(fresh.deliveryAddress);
        setLatText(String(fresh.lat));
        setLngText(String(fresh.lng));
        setDiet(fresh.diet);
        setAllergens(fresh.allergens);
        setBudgetText(fresh.defaultBudget !== null ? String(fresh.defaultBudget) : '');
        onProfileUpdated(fresh);
      })
      .catch((err) => {
        if (!active) return;
        if (isUnauthorizedError(err)) {
          onUnauthorized();
          return;
        }
        setError(err instanceof Error ? err.message : 'Unable to load profile.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  function toggleAllergen(tokenValue: string) {
    setSavedNotice(null);
    setAllergens((prev) =>
      prev.includes(tokenValue)
        ? prev.filter((item) => item !== tokenValue)
        : [...prev, tokenValue]
    );
  }

  function handleCityChange(nextCity: SupportedCity) {
    setSavedNotice(null);
    setCity(nextCity);
    setLatText('');
    setLngText('');
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSavedNotice(null);

    if (name.trim().length < 2) {
      setError('Full name must be at least 2 characters.');
      return;
    }

    setSaving(true);
    try {
      const parsedBudget =
        budgetText.trim() === '' ? null : Number.parseInt(budgetText.trim(), 10);
      const hasCustomCoords = latText.trim() !== '' && lngText.trim() !== '';

      const updated = await updateProfile(token, {
        name: name.trim(),
        city,
        deliveryAddress: deliveryAddress.trim(),
        ...(hasCustomCoords
          ? {
              lat: Number.parseFloat(latText.trim()),
              lng: Number.parseFloat(lngText.trim()),
            }
          : {}),
        diet,
        allergens,
        defaultBudget: Number.isNaN(parsedBudget) ? null : parsedBudget,
      });

      const updatedMemories = await savePreferredLanguageMemory(
        token,
        memories,
        preferredLanguage
      );
      onMemoriesUpdated(updatedMemories);

      setLatText(String(updated.lat));
      setLngText(String(updated.lng));
      onProfileUpdated(updated);
      setSavedNotice('Profile rules and language preference saved.');
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
      {/* Main Profile Settings */}
      <section className="lg:col-span-8 rounded-[2rem] tg-glass-strong p-6 sm:p-8">
        <div className="flex flex-col gap-2 border-b border-[#eadcf0] pb-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#6b3fa0] to-[#c6923a] text-white shadow-sm">
              <User className="h-5 w-5" />
            </span>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#2c1e35]">
                Account & Dietary Boundaries
              </h1>
              <p className="text-xs text-[#695676]">
                {initialProfile.email} · {city}
              </p>
            </div>
          </div>
          {loading && <span className="text-xs text-[#8d799b]">Syncing profile...</span>}
        </div>

        {error && (
          <div
            role="alert"
            className="mt-5 rounded-xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-sm text-rose-900"
          >
            {error}
          </div>
        )}

        {savedNotice && (
          <div
            role="status"
            className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50/90 px-4 py-3 text-sm text-emerald-900 flex items-center gap-2"
          >
            <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
            <span>{savedNotice}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-6">
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-name" className="block text-sm font-medium text-[#2c1e35]">
                Full name
              </label>
              <input
                id="profile-name"
                type="text"
                required
                value={name}
                onChange={(e) => {
                  setSavedNotice(null);
                  setName(e.target.value);
                }}
                className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-3.5 py-2.5 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="profile-city" className="block text-sm font-medium text-[#2c1e35]">
                Delivery city
              </label>
              <select
                id="profile-city"
                value={city}
                onChange={(e) => handleCityChange(e.target.value as SupportedCity)}
                className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-3.5 py-2.5 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
              >
                {CITIES.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="profile-address" className="block text-sm font-medium text-[#2c1e35]">
              Delivery address
            </label>
            <input
              id="profile-address"
              type="text"
              value={deliveryAddress}
              onChange={(e) => {
                setSavedNotice(null);
                setDeliveryAddress(e.target.value);
              }}
              placeholder="Street address, landmark, apartment"
              className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-3.5 py-2.5 text-sm text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
            <div>
              <label htmlFor="profile-lat" className="block text-sm font-medium text-[#2c1e35]">
                Latitude
              </label>
              <input
                id="profile-lat"
                type="number"
                step="any"
                value={latText}
                onChange={(e) => {
                  setSavedNotice(null);
                  setLatText(e.target.value);
                }}
                placeholder="City default"
                className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-3.5 py-2.5 text-sm font-mono tabular-nums text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="profile-lng" className="block text-sm font-medium text-[#2c1e35]">
                Longitude
              </label>
              <input
                id="profile-lng"
                type="number"
                step="any"
                value={lngText}
                onChange={(e) => {
                  setSavedNotice(null);
                  setLngText(e.target.value);
                }}
                placeholder="City default"
                className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-3.5 py-2.5 text-sm font-mono tabular-nums text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="profile-budget" className="block text-sm font-medium text-[#2c1e35]">
                Default budget (INR)
              </label>
              <input
                id="profile-budget"
                type="number"
                min={1}
                step={1}
                value={budgetText}
                onChange={(e) => {
                  setSavedNotice(null);
                  setBudgetText(e.target.value);
                }}
                placeholder="No cap"
                className="mt-1.5 w-full rounded-xl border border-[#dfcfe7] bg-white/90 px-3.5 py-2.5 text-sm font-mono tabular-nums text-[#2c1e35] focus:border-[#6b3fa0] focus:outline-none"
              />
            </div>
          </div>

          {/* Dietary Classification */}
          <div>
            <span className="block text-sm font-medium text-[#2c1e35]">
              Dietary classification (strictly enforced server-side)
            </span>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 rounded-xl bg-[#f3eaf8] p-1.5">
              {DIETS.map((item) => {
                const active = diet === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => {
                      setSavedNotice(null);
                      setDiet(item.value);
                    }}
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

          {/* Preferred Genie Language */}
          <div>
            <span className="flex items-center gap-1.5 text-sm font-medium text-[#2c1e35]">
              <Globe className="h-4 w-4 text-[#9c6b21]" />
              Preferred Genie conversation language
            </span>
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {LANGUAGE_OPTIONS.map((lang) => {
                const active = preferredLanguage === lang.value;
                return (
                  <button
                    key={lang.value}
                    type="button"
                    onClick={() => {
                      setSavedNotice(null);
                      setPreferredLanguage(lang.value);
                    }}
                    className={`text-left rounded-xl border px-3.5 py-2.5 transition-all cursor-pointer ${
                      active
                        ? 'border-[#6b3fa0] bg-white shadow-sm'
                        : 'border-[#e4d5ea] bg-white/75 hover:border-[#cbb3d8]'
                    }`}
                  >
                    <span className="block text-sm font-semibold text-[#2c1e35]">
                      {lang.label}
                    </span>
                    <span className="block text-[11px] text-[#695676]">{lang.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Allergens */}
          <div>
            <span className="block text-sm font-medium text-[#2c1e35]">
              Allergens to exclude
            </span>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {ALLERGENS.map((tokenValue) => {
                const checked = allergens.includes(tokenValue);
                return (
                  <label
                    key={tokenValue}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-sm cursor-pointer transition-colors ${
                      checked
                        ? 'border-[#8c4b6e] bg-[#fbeaf0]/75 text-[#2c1e35] font-medium'
                        : 'border-[#e4d5ea] bg-white/80 text-[#5f4f6b] hover:border-[#cbb3d8]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAllergen(tokenValue)}
                      className="accent-[#6b3fa0]"
                    />
                    <span className="capitalize">{tokenValue.replace('_', ' ')}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-end border-t border-[#eadcf0] pt-5">
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-gradient-to-r from-[#3a2449] via-[#673b82] to-[#9b4f78] px-6 py-3 text-sm font-semibold text-white shadow-md disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {saving ? 'Saving changes...' : 'Save Profile & Language'}
            </button>
          </div>
        </form>
      </section>

      {/* Right Column: Preference Memories & Conversation History */}
      <aside className="lg:col-span-4 space-y-6">
        <div className="rounded-3xl tg-glass p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#9c6b21]" />
              <h2 className="text-base font-bold text-[#2c1e35]">Saved Soft Memories</h2>
            </div>
            <span className="text-xs font-mono text-[#7c698a]">{memories.length}</span>
          </div>
          <p className="text-xs text-[#695676]">
            Soft habits like spice tolerance or language live separately from hard safety diet & allergen rules.
          </p>

          {memories.length === 0 ? (
            <p className="text-xs text-[#8d799b] py-2">No soft preference memories saved yet.</p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {memories.map((mem) => (
                <div
                  key={mem.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[#eadcf0] bg-white/85 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="block font-semibold text-[#2c1e35] truncate">
                      {mem.category}: {mem.key.replace(/_/g, ' ')}
                    </span>
                    <span className="block text-[#5f4f6b] truncate">{mem.value}</span>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await deleteMemory(token, mem.id);
                        onMemoriesUpdated(memories.filter((item) => item.id !== mem.id));
                      } catch (err) {
                        if (isUnauthorizedError(err)) onUnauthorized();
                      }
                    }}
                    aria-label={`Delete memory ${mem.key}`}
                    className="p-1.5 text-[#8d799b] hover:text-rose-700 cursor-pointer shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-3xl tg-glass p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-[#6b3fa0]" />
              <h2 className="text-base font-bold text-[#2c1e35]">Recent Genie Sessions</h2>
            </div>
            <span className="text-xs font-mono text-[#7c698a]">{conversations.length}</span>
          </div>

          {conversations.length === 0 ? (
            <p className="text-xs text-[#8d799b]">No past conversations recorded yet.</p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {conversations.slice(0, 6).map((conv) => (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => onOpenConversation(conv.id)}
                  className="w-full text-left rounded-xl border border-[#eadcf0] bg-white/85 px-3.5 py-2.5 hover:border-[#b98ed4] transition-colors cursor-pointer"
                >
                  <span className="block text-xs font-semibold text-[#2c1e35] truncate">
                    {conv.title}
                  </span>
                  <span className="block text-[10px] text-[#7c698a] mt-0.5">
                    {conv.mode.toUpperCase()} · Updated{' '}
                    {new Date(conv.updatedAt).toLocaleDateString()}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
