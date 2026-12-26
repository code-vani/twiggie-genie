export type VoiceLanguageCode = 'en-IN' | 'hi-IN';

export interface VoiceLanguageOption {
  code: VoiceLanguageCode;
  label: string;
  shortLabel: string;
}

export const VOICE_LANGUAGES: readonly VoiceLanguageOption[] = [
  { code: 'en-IN', label: 'English / Hinglish (en-IN)', shortLabel: 'EN' },
  { code: 'hi-IN', label: 'Hindi (hi-IN)', shortLabel: 'HI' },
] as const;

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence?: number;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface VoiceWindowLike {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
  speechSynthesis?: Pick<SpeechSynthesis, 'speak' | 'cancel' | 'speaking' | 'getVoices'>;
  SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
}

function getDefaultVoiceWindow(): VoiceWindowLike | undefined {
  if (typeof window === 'undefined') return undefined;
  return window as unknown as VoiceWindowLike;
}

export function getSpeechRecognitionConstructor(
  win: VoiceWindowLike | undefined = getDefaultVoiceWindow()
): SpeechRecognitionCtor | null {
  if (!win) return null;
  const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  return typeof ctor === 'function' ? ctor : null;
}

export function isSpeechRecognitionSupported(
  win: VoiceWindowLike | undefined = getDefaultVoiceWindow()
): boolean {
  return getSpeechRecognitionConstructor(win) !== null;
}

export function isSpeechSynthesisSupported(
  win: VoiceWindowLike | undefined = getDefaultVoiceWindow()
): boolean {
  if (!win || !win.speechSynthesis) return false;
  return typeof win.speechSynthesis.speak === 'function' && typeof win.speechSynthesis.cancel === 'function';
}

export function extractSpeechTranscripts(event: SpeechRecognitionEventLike): {
  finalTranscript: string;
  interimTranscript: string;
} {
  let finalParts = '';
  let interimParts = '';
  const results = event?.results;
  if (!results || typeof results.length !== 'number') {
    return { finalTranscript: '', interimTranscript: '' };
  }

  for (let i = Math.max(0, event.resultIndex ?? 0); i < results.length; i++) {
    const result = results[i];
    const transcript = result?.[0]?.transcript ?? '';
    if (!transcript) continue;
    if (result.isFinal) {
      finalParts += transcript;
    } else {
      interimParts += transcript;
    }
  }

  return {
    finalTranscript: finalParts.trim(),
    interimTranscript: interimParts.trim(),
  };
}

export function mapSpeechErrorToMessage(errorCode: string): string {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Please allow microphone access in your browser settings, or continue typing below.';
    case 'audio-capture':
      return 'No microphone was detected. Check your audio device, or continue typing below.';
    case 'no-speech':
      return 'No speech was detected. Try speaking again or type your message below.';
    case 'network':
      return 'Voice recognition hit a network issue. Please try again or continue typing below.';
    case 'language-not-supported':
      return 'The selected voice language is not supported by this browser. Try switching language or typing below.';
    case 'aborted':
      return '';
    default:
      return 'Voice input could not complete. You can try again or continue typing below.';
  }
}

export function containsDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

/**
 * Strips raw JSON blocks, tool trace snippets, fenced code, and Markdown formatting
 * so browser text-to-speech reads only clean, natural assistant prose.
 */
export function sanitizeTextForSpeech(rawText: string, maxChars = 600): string {
  if (!rawText || typeof rawText !== 'string') return '';

  let cleaned = rawText
    // Remove fenced code blocks (often JSON/debug payloads)
    .replace(/```[\s\S]*?```/g, ' ')
    // Remove inline code tokens that look like raw IDs/JSON or backticks
    .replace(/`([^`]*)`/g, '$1')
    // Remove raw JSON-like object/array payloads spanning braces
    .replace(/\{\s*"[^"]+"\s*:[\s\S]*?\}/g, ' ')
    .replace(/\[\s*\{[\s\S]*?\}\s*\]/g, ' ')
    // Remove markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)]+\)/g, '$1')
    // Remove bare URLs
    .replace(/https?:\/\/\S+/g, ' ')
    // Remove lines that look purely like tool traces / internal policy headers
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (/^(?:tool[_\s]?(?:call|result|trace)|event:|data:|trust_boundary)/i.test(trimmed)) {
        return false;
      }
      if (/^\{.*\}$/.test(trimmed) || /^\[.*\]$/.test(trimmed)) {
        return false;
      }
      return true;
    })
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, '')
        .replace(/^[-*•]\s+/, '')
        .replace(/^\d+\.\s+/, '')
    )
    .join('. ');

  cleaned = cleaned
    // Strip Markdown emphasis/strikethrough characters
    .replace(/[*_~]+/g, '')
    // Convert INR currency symbol for natural pronunciation
    .replace(/₹\s*(\d[\d,]*)/g, '$1 rupees')
    .replace(/₹/g, 'rupees ')
    // Remove star rating glyphs and middots
    .replace(/[★☆•·|]/g, ', ')
    // Simplify long UUIDs so TTS doesn't spell out 36 hex characters
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, 'order ID')
    // Collapse repeated punctuation & whitespace
    .replace(/\s*,\s*,+/g, ', ')
    .replace(/\.\s*\.+/g, '. ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned.length <= maxChars) return cleaned;
  const sliced = cleaned.slice(0, maxChars);
  const lastPeriod = Math.max(sliced.lastIndexOf('. '), sliced.lastIndexOf('। '));
  return (lastPeriod > 80 ? sliced.slice(0, lastPeriod + 1) : sliced).trim();
}

export function resolveUtteranceLanguage(
  text: string,
  preferredLang: VoiceLanguageCode
): VoiceLanguageCode {
  if (containsDevanagari(text)) return 'hi-IN';
  return preferredLang;
}

export function stopSpeechSynthesis(
  win: VoiceWindowLike | undefined = getDefaultVoiceWindow()
): void {
  if (!isSpeechSynthesisSupported(win)) return;
  try {
    win!.speechSynthesis!.cancel();
  } catch {
    // Ignore browser speech synthesis cancellation errors.
  }
}

export interface SpeakTextOptions {
  lang?: VoiceLanguageCode;
  rate?: number;
  win?: VoiceWindowLike;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: () => void;
}

export function speakAssistantResponse(
  rawText: string,
  options: SpeakTextOptions = {}
): boolean {
  const win = options.win ?? getDefaultVoiceWindow();
  if (!isSpeechSynthesisSupported(win) || typeof win?.SpeechSynthesisUtterance !== 'function') {
    return false;
  }
  const cleanText = sanitizeTextForSpeech(rawText);
  if (!cleanText) return false;

  stopSpeechSynthesis(win);

  try {
    const utterance = new win.SpeechSynthesisUtterance(cleanText);
    const targetLang = resolveUtteranceLanguage(cleanText, options.lang ?? 'en-IN');
    utterance.lang = targetLang;
    utterance.rate = options.rate ?? 1;

    if (typeof win.speechSynthesis!.getVoices === 'function') {
      const voices = win.speechSynthesis!.getVoices();
      const matchingVoice =
        voices.find((v) => v.lang?.toLowerCase() === targetLang.toLowerCase()) ??
        voices.find((v) => v.lang?.toLowerCase().startsWith(targetLang.slice(0, 2).toLowerCase()));
      if (matchingVoice) {
        utterance.voice = matchingVoice;
      }
    }

    utterance.onstart = () => options.onStart?.();
    utterance.onend = () => options.onEnd?.();
    utterance.onerror = () => options.onError?.();

    win.speechSynthesis!.speak(utterance);
    return true;
  } catch {
    options.onError?.();
    return false;
  }
}
