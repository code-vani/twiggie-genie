import { useEffect, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Cloud,
  CloudOff,
  Edit3,
  FileCheck2,
  MessageSquarePlus,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { UserProfileDTO } from '../../shared/types/auth.ts';
import type {
  AgentClarificationEventData,
  AgentModeEventData,
} from '../../shared/types/agent.ts';
import type {
  ChatMessageDTO,
  ConversationDTO,
  ConversationMode,
  UserPreferenceMemoryDTO,
} from '../../shared/types/chat.ts';
import type { CartDTO, OrderDTO, OrderPreviewResponse } from '../../shared/types/commerce.ts';
import type { TurnContextualInfo } from '../../shared/types/context.ts';
import {
  createConversation,
  deleteConversation,
  deleteMemory,
  fetchCart,
  fetchConversationMessages,
  fetchTurnContext,
  isUnauthorizedError,
  updateConversation,
} from '../api/apiClient.ts';
import { streamChatTurn } from '../utils/sseClient.ts';
import {
  extractSpeechTranscripts,
  getSpeechRecognitionConstructor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mapSpeechErrorToMessage,
  speakAssistantResponse,
  stopSpeechSynthesis,
  VOICE_LANGUAGES,
  type SpeechRecognitionLike,
  type VoiceLanguageCode,
} from '../utils/voice.ts';
import { ChatMessageBody } from './ChatMessageBody.tsx';
import { McpTracePanel, type LiveToolCallItem } from './McpTracePanel.tsx';

interface GenieChatViewProps {
  token: string;
  userProfile: UserProfileDTO;
  conversations: ConversationDTO[];
  activeConversationId: string | null;
  messages: ChatMessageDTO[];
  memories: UserPreferenceMemoryDTO[];
  cart: CartDTO | null;
  initialPrompt?: string | null;
  onConsumeInitialPrompt: () => void;
  onConversationsChange: Dispatch<SetStateAction<ConversationDTO[]>>;
  onActiveConversationChange: (convId: string | null) => void;
  onMessagesChange: Dispatch<SetStateAction<ChatMessageDTO[]>>;
  onMemoriesChange: Dispatch<SetStateAction<UserPreferenceMemoryDTO[]>>;
  onCartUpdated: (cart: CartDTO) => void;
  onPreviewReceived: (preview: OrderPreviewResponse) => void;
  onOrderCreated: (order: OrderDTO) => void;
  onPreviewOrderClick: () => void;
  onUnauthorized: () => void;
  onNotify: (kind: 'error' | 'info' | 'success', message: string) => void;
  onViewMenu?: (restaurantName: string) => void;
}

const QUICK_SUGGESTIONS = [
  'What should I eat right now?',
  'Show South Indian restaurants under ₹400',
  'Paneer aur naan dikhao, dairy ya peanut avoid karo',
  'Preview my cart Safety Receipt',
] as const;

export function GenieChatView({
  token,
  userProfile,
  conversations,
  activeConversationId,
  messages,
  memories,
  cart,
  initialPrompt,
  onConsumeInitialPrompt,
  onConversationsChange,
  onActiveConversationChange,
  onMessagesChange,
  onMemoriesChange,
  onCartUpdated,
  onPreviewReceived,
  onOrderCreated,
  onPreviewOrderClick,
  onUnauthorized,
  onNotify,
  onViewMenu,
}: GenieChatViewProps) {
  const [chatInput, setChatInput] = useState('');
  const [chatMode, setChatMode] = useState<ConversationMode>('llm');
  const [chatStreaming, setChatStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [liveToolCalls, setLiveToolCalls] = useState<LiveToolCallItem[]>([]);
  const [modeBanner, setModeBanner] = useState<AgentModeEventData | null>(null);
  const [clarification, setClarification] = useState<AgentClarificationEventData | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [contextInfo, setContextInfo] = useState<TurnContextualInfo | null>(null);
  const [voiceSupported] = useState(() => isSpeechRecognitionSupported());
  const [ttsSupported] = useState(() => isSpeechSynthesisSupported());
  const [voiceLang, setVoiceLang] = useState<VoiceLanguageCode>('en-IN');
  const [voiceState, setVoiceState] = useState<'idle' | 'listening' | 'processing'>('idle');
  const [voiceInterimTranscript, setVoiceInterimTranscript] = useState('');
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voiceTranscriptRef = useRef('');
  const voiceCancelledRef = useRef(false);
  const isSubmittingRef = useRef(false);
  const activeTurnSeqRef = useRef(0);
  const lastConsumedInitialPromptRef = useRef<string | null>(null);
  const ttsEnabledRef = useRef(false);
  const voiceLangRef = useRef<VoiceLanguageCode>('en-IN');

  const activeConversation = conversations.find((c) => c.id === activeConversationId) ?? null;

  useEffect(() => {
    ttsEnabledRef.current = ttsEnabled;
    if (!ttsEnabled) {
      stopSpeechSynthesis();
      setIsSpeaking(false);
    }
  }, [ttsEnabled]);

  useEffect(() => {
    voiceLangRef.current = voiceLang;
  }, [voiceLang]);

  function stopVoiceRecognition(options: { cancel?: boolean } = {}) {
    if (options.cancel) {
      voiceCancelledRef.current = true;
    }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        if (options.cancel) {
          rec.abort();
        } else {
          rec.stop();
        }
      } catch {
        // Ignore browser errors when stopping already-ended recognition.
      }
    }
    setVoiceState('idle');
    if (options.cancel) {
      voiceTranscriptRef.current = '';
      setVoiceInterimTranscript('');
    }
  }

  function stopAllAudioActivity() {
    stopVoiceRecognition({ cancel: true });
    stopSpeechSynthesis();
    setIsSpeaking(false);
  }

  useEffect(() => {
    return () => {
      stopAllAudioActivity();
    };
  }, []);

  useEffect(() => {
    stopAllAudioActivity();
  }, [activeConversationId]);

  function handleStartVoiceInput() {
    if (chatStreaming || isSubmittingRef.current) return;
    stopSpeechSynthesis();
    setIsSpeaking(false);
    setVoiceNotice(null);

    if (voiceState === 'listening') {
      // Push-to-talk release / second click: stop cleanly and submit any captured transcript.
      const captured = (voiceTranscriptRef.current || voiceInterimTranscript).trim();
      stopVoiceRecognition({ cancel: true });
      if (captured) {
        setChatInput(captured);
        void sendMessageText(captured);
      }
      return;
    }

    const RecognitionCtor = getSpeechRecognitionConstructor();
    if (!RecognitionCtor) {
      setVoiceNotice(
        'Voice input is not supported in this browser. You can continue typing your request below.'
      );
      return;
    }

    voiceCancelledRef.current = false;
    voiceTranscriptRef.current = '';
    setVoiceInterimTranscript('');

    try {
      const recognition = new RecognitionCtor();
      recognition.lang = voiceLang;
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        if (recognitionRef.current !== recognition) return;
        setVoiceState('listening');
      };

      recognition.onresult = (event) => {
        if (recognitionRef.current !== recognition || voiceCancelledRef.current) return;
        const { finalTranscript, interimTranscript } = extractSpeechTranscripts(event);
        if (finalTranscript) {
          voiceTranscriptRef.current = `${voiceTranscriptRef.current} ${finalTranscript}`.trim();
          setVoiceInterimTranscript(voiceTranscriptRef.current);
          setChatInput(voiceTranscriptRef.current);
        } else if (interimTranscript) {
          const combined = `${voiceTranscriptRef.current} ${interimTranscript}`.trim();
          setVoiceInterimTranscript(combined);
        }
      };

      recognition.onerror = (event) => {
        if (recognitionRef.current !== recognition) return;
        const msg = mapSpeechErrorToMessage(event.error);
        stopVoiceRecognition({ cancel: true });
        if (msg) {
          setVoiceNotice(msg);
        }
      };

      recognition.onend = () => {
        if (recognitionRef.current !== recognition) return;
        recognitionRef.current = null;
        const wasCancelled = voiceCancelledRef.current;
        const finalText = voiceTranscriptRef.current.trim();
        voiceTranscriptRef.current = '';
        setVoiceInterimTranscript('');

        if (wasCancelled) {
          setVoiceState('idle');
          return;
        }

        if (!finalText) {
          setVoiceState('idle');
          setVoiceNotice('No speech was captured. Try speaking again or type your message below.');
          return;
        }

        setVoiceState('processing');
        setChatInput(finalText);
        // Route directly through the single standard chat & safety pipeline.
        void sendMessageText(finalText).finally(() => {
          setVoiceState('idle');
        });
      };

      recognitionRef.current = recognition;
      setVoiceState('listening');
      recognition.start();
    } catch {
      stopVoiceRecognition({ cancel: true });
      setVoiceNotice(
        'Could not start voice recognition. Check microphone permissions or continue typing below.'
      );
    }
  }

  useEffect(() => {
    if (activeConversation) {
      setChatMode(activeConversation.mode);
    }
  }, [activeConversation?.id, activeConversation?.mode]);

  useEffect(() => {
    if (initialPrompt?.trim()) return;
    let active = true;
    fetchTurnContext(token)
      .then((ctx) => {
        if (active) setContextInfo(ctx);
      })
      .catch((err) => {
        if (!active) return;
        if (isUnauthorizedError(err)) {
          onUnauthorized();
        }
      });
    return () => {
      active = false;
    };
  }, [token, userProfile.city]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamingText, liveToolCalls.length, clarification]);

  useEffect(() => {
    const promptText = initialPrompt?.trim() ?? '';
    if (!promptText) {
      lastConsumedInitialPromptRef.current = null;
      return;
    }
    if (!chatStreaming && !isSubmittingRef.current && lastConsumedInitialPromptRef.current !== promptText) {
      lastConsumedInitialPromptRef.current = promptText;
      onConsumeInitialPrompt();
      void sendMessageText(promptText);
    }
  }, [initialPrompt, chatStreaming]);

  async function handleNewChat() {
    abortControllerRef.current?.abort();
    stopAllAudioActivity();
    activeTurnSeqRef.current += 1;
    isSubmittingRef.current = false;
    setChatStreaming(false);
    setStreamingText('');
    setLiveToolCalls([]);
    setLastFailedPrompt(null);
    try {
      const created = await createConversation(token, {
        title: 'New Food Session',
        mode: chatMode,
      });
      onConversationsChange((prev) => [created, ...prev]);
      onActiveConversationChange(created.id);
      onMessagesChange([]);
      setClarification(null);
      setStreamError(null);
      setModeBanner(null);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      onNotify('error', err instanceof Error ? err.message : 'Unable to start new conversation.');
    }
  }

  async function handleRenameConversation(convId: string) {
    const trimmed = editingTitle.trim();
    if (!trimmed) return;
    try {
      const updated = await updateConversation(token, convId, { title: trimmed });
      onConversationsChange((prev) => prev.map((c) => (c.id === convId ? updated : c)));
      setEditingConvId(null);
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      onNotify('error', err instanceof Error ? err.message : 'Could not rename conversation.');
    }
  }

  async function handleDeleteConversation(convId: string) {
    try {
      await deleteConversation(token, convId);
      let nextSelectedId: string | null = null;
      let cleared = false;
      onConversationsChange((prev) => {
        const remaining = prev.filter((c) => c.id !== convId);
        nextSelectedId = remaining[0]?.id ?? null;
        cleared = remaining.length === 0;
        return remaining;
      });
      if (activeConversationId === convId) {
        onActiveConversationChange(nextSelectedId);
        if (cleared) onMessagesChange([]);
      }
    } catch (err) {
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      onNotify('error', err instanceof Error ? err.message : 'Could not delete conversation.');
    }
  }

  async function handleModeToggle(nextMode: ConversationMode) {
    setChatMode(nextMode);
    if (activeConversationId) {
      try {
        const updated = await updateConversation(token, activeConversationId, { mode: nextMode });
        onConversationsChange((prev) =>
          prev.map((c) => (c.id === activeConversationId ? updated : c))
        );
      } catch (err) {
        if (isUnauthorizedError(err)) {
          onUnauthorized();
        }
      }
    }
  }

  async function sendMessageText(rawText: string, options: { isRetry?: boolean } = {}) {
    const userMsgText = rawText.trim();
    if (!userMsgText || isSubmittingRef.current || chatStreaming) return;

    stopAllAudioActivity();
    setVoiceNotice(null);
    isSubmittingRef.current = true;
    const turnSeq = ++activeTurnSeqRef.current;

    let convId = activeConversationId;
    if (!convId) {
      try {
        const newConv = await createConversation(token, {
          title: userMsgText.slice(0, 42),
          mode: chatMode,
        });
        if (turnSeq !== activeTurnSeqRef.current) {
          return;
        }
        onConversationsChange((prev) => [newConv, ...prev.filter((c) => c.id !== newConv.id)]);
        convId = newConv.id;
        onActiveConversationChange(convId);
      } catch (err) {
        isSubmittingRef.current = false;
        if (isUnauthorizedError(err)) {
          onUnauthorized();
          return;
        }
        onNotify('error', err instanceof Error ? err.message : 'Could not initialize chat session.');
        return;
      }
    }

    setChatInput('');
    setChatStreaming(true);
    setStreamingText('');
    setLiveToolCalls([]);
    setClarification(null);
    setStreamError(null);
    setLastFailedPrompt(null);

    const optimisticUserMsg: ChatMessageDTO = {
      id: `local-u-${Date.now()}`,
      conversationId: convId,
      userId: userProfile.userId,
      role: 'user',
      content: userMsgText,
      languageHint: 'en',
      provider: null,
      toolTraces: [],
      metadata: {},
      createdAt: new Date().toISOString(),
    };
    onMessagesChange((prev) => {
      const base = options.isRetry ? prev.filter((m) => !m.id.startsWith('local-u-')) : prev;
      return [...base, optimisticUserMsg];
    });

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let accumulatedText = '';
    let resolvedConvId = convId;
    let sawMutatingTool = false;

    const MUTATING_SET = new Set(['add_to_cart', 'preview_order', 'cancel_order']);

    try {
      await streamChatTurn(
        token,
        {
          conversationId: convId,
          message: userMsgText,
          mode: chatMode,
          activeRestaurantId: activeConversation?.activeRestaurantId ?? null,
        },
        (event) => {
          if (turnSeq !== activeTurnSeqRef.current) return;
          switch (event.type) {
            case 'conversation': {
              resolvedConvId = event.data.conversationId;
              if (event.data.context) {
                setContextInfo(event.data.context);
              }
              onActiveConversationChange(resolvedConvId);
              onConversationsChange((prev) =>
                prev.map((c) =>
                  c.id === resolvedConvId
                    ? {
                        ...c,
                        title: event.data.title,
                        mode: event.data.mode,
                        activeRestaurantId: event.data.activeRestaurantId,
                        lastPreviewConfirmationId: event.data.lastPreviewConfirmationId,
                      }
                    : c
                )
              );
              break;
            }
            case 'mode': {
              setModeBanner(event.data);
              break;
            }
            case 'delta': {
              accumulatedText += event.data.text;
              setStreamingText(accumulatedText);
              break;
            }
            case 'delta_reset': {
              accumulatedText = '';
              setStreamingText('');
              break;
            }
            case 'tool_start': {
              if (MUTATING_SET.has(event.data.toolName)) {
                sawMutatingTool = true;
              }
              setLiveToolCalls((prev) => [
                ...prev,
                {
                  callId: event.data.callId,
                  toolName: event.data.toolName,
                  status: 'running',
                  inputSummary: event.data.inputSummary,
                },
              ]);
              break;
            }
            case 'tool_result': {
              const trace = event.data.trace;
              if (MUTATING_SET.has(trace.toolName)) {
                sawMutatingTool = true;
              }
              setLiveToolCalls((prev) => {
                const idx = prev.findIndex((c) => c.callId === trace.callId);
                if (idx === -1) {
                  return [
                    ...prev,
                    {
                      callId: trace.callId,
                      toolName: trace.toolName,
                      status: 'completed',
                      inputSummary: trace.inputSummary,
                      trace,
                    },
                  ];
                }
                const next = [...prev];
                next[idx] = {
                  callId: trace.callId,
                  toolName: trace.toolName,
                  status: 'completed',
                  inputSummary: trace.inputSummary ?? next[idx].inputSummary,
                  trace,
                };
                return next;
              });
              break;
            }
            case 'cart': {
              sawMutatingTool = true;
              onCartUpdated(event.data.cart);
              break;
            }
            case 'preview': {
              sawMutatingTool = true;
              onPreviewReceived(event.data.preview);
              break;
            }
            case 'order': {
              sawMutatingTool = true;
              onOrderCreated(event.data.order);
              break;
            }
            case 'clarification': {
              setClarification(event.data);
              break;
            }
            case 'error': {
              const baseErr = event.data.message;
              setStreamError(
                sawMutatingTool
                  ? `${baseErr} A cart or order action ran during this turn — check your Cart or Orders before retrying.`
                  : baseErr
              );
              if (event.data.retryable && !sawMutatingTool) {
                setLastFailedPrompt(userMsgText);
              } else {
                setLastFailedPrompt(null);
              }
              break;
            }
            case 'done': {
              if (event.data.memoryUpdates.length > 0) {
                const updatedIds = new Set(event.data.memoryUpdates.map((m) => m.id));
                onMemoriesChange((prev) => [
                  ...event.data.memoryUpdates,
                  ...prev.filter((m) => !updatedIds.has(m.id)),
                ]);
              }
              if (ttsEnabledRef.current && accumulatedText.trim().length > 0) {
                const started = speakAssistantResponse(accumulatedText, {
                  lang: voiceLangRef.current,
                  onStart: () => setIsSpeaking(true),
                  onEnd: () => setIsSpeaking(false),
                  onError: () => setIsSpeaking(false),
                });
                if (!started) setIsSpeaking(false);
              }
              break;
            }
          }
        },
        controller.signal
      );

      if (turnSeq !== activeTurnSeqRef.current) return;
      const [freshMessages, freshCart] = await Promise.all([
        fetchConversationMessages(token, resolvedConvId),
        fetchCart(token),
      ]);
      if (turnSeq !== activeTurnSeqRef.current) return;
      onMessagesChange(freshMessages);
      onCartUpdated(freshCart);
    } catch (err) {
      if (turnSeq !== activeTurnSeqRef.current) return;
      if (isUnauthorizedError(err)) {
        onUnauthorized();
        return;
      }
      if ((err as Error)?.name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : 'Unable to complete Genie stream.';
        setStreamError(
          sawMutatingTool
            ? `${msg} A cart or order action ran during this turn — check your Cart or Orders before trying again.`
            : msg
        );
        setLastFailedPrompt(sawMutatingTool ? null : userMsgText);
      }
    } finally {
      if (turnSeq === activeTurnSeqRef.current) {
        isSubmittingRef.current = false;
        setChatStreaming(false);
        setStreamingText('');
        abortControllerRef.current = null;
      }
    }
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    void sendMessageText(chatInput);
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start min-w-0">
      {/* Left Sidebar: Conversations & Learned Memories */}
      <aside className="lg:col-span-3 min-w-0 rounded-3xl tg-glass p-4 sm:p-5 space-y-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold uppercase tracking-[0.14em] text-[#5f4f6b]">
            Sessions
          </h2>
          <button
            type="button"
            onClick={() => void handleNewChat()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#2c1e35] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#422e50] transition-colors cursor-pointer"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            New Chat
          </button>
        </div>

        <div className="space-y-1.5 max-h-[340px] overflow-y-auto pr-1">
          {conversations.length === 0 ? (
            <p className="text-xs text-[#7c698a] py-3">
              No saved sessions yet. Send a message to start.
            </p>
          ) : (
            conversations.map((conv) => {
              const isSelected = activeConversationId === conv.id;
              const isEditing = editingConvId === conv.id;

              return (
                <div
                  key={conv.id}
                  className={`group rounded-2xl border transition-colors ${
                    isSelected
                      ? 'border-[#b98ed4] bg-white/95 shadow-sm'
                      : 'border-transparent hover:bg-white/60'
                  }`}
                >
                  {isEditing ? (
                    <div className="flex items-center gap-1 p-2">
                      <input
                        type="text"
                        value={editingTitle}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleRenameConversation(conv.id);
                          if (e.key === 'Escape') setEditingConvId(null);
                        }}
                        className="flex-1 min-w-0 rounded-lg border border-[#d6c2e2] bg-white px-2 py-1 text-xs text-[#2c1e35] focus:outline-none"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => void handleRenameConversation(conv.id)}
                        aria-label="Save title"
                        className="p-1 text-emerald-700 hover:bg-emerald-50 rounded cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingConvId(null)}
                        aria-label="Cancel rename"
                        className="p-1 text-[#736080] hover:bg-stone-100 rounded cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-1 px-3 py-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          abortControllerRef.current?.abort();
                          activeTurnSeqRef.current += 1;
                          isSubmittingRef.current = false;
                          setChatStreaming(false);
                          setStreamingText('');
                          setLiveToolCalls([]);
                          setLastFailedPrompt(null);
                          onActiveConversationChange(conv.id);
                          setClarification(null);
                          setStreamError(null);
                          setModeBanner(null);
                        }}
                        className="flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <span
                          className={`block truncate text-xs ${
                            isSelected ? 'font-bold text-[#2c1e35]' : 'font-medium text-[#534260]'
                          }`}
                        >
                          {conv.title}
                        </span>
                        <span className="mt-0.5 block text-[10px] uppercase tracking-wider text-[#8d799b]">
                          {conv.mode} mode
                        </span>
                      </button>
                      <div className="flex items-center gap-1 opacity-70 group-hover:opacity-100 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingConvId(conv.id);
                            setEditingTitle(conv.title);
                          }}
                          aria-label={`Rename ${conv.title}`}
                          className="p-1 text-[#7a6688] hover:text-[#2c1e35] rounded cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteConversation(conv.id)}
                          aria-label={`Delete ${conv.title}`}
                          className="p-1 text-[#7a6688] hover:text-rose-700 rounded cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Soft Preference Memories */}
        <div className="border-t border-[#e8daee] pt-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-[0.14em] text-[#5f4f6b]">
              Soft Memories
            </h3>
            <span className="text-[10px] text-[#8d799b]">{memories.length}</span>
          </div>
          {memories.length === 0 ? (
            <p className="text-xs text-[#7c698a]">
              Genie remembers soft cuisine & spice habits here (hard safety lives in Profile).
            </p>
          ) : (
            <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
              {memories.map((mem) => (
                <div
                  key={mem.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[#eadcf0] bg-white/80 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="block font-semibold text-[#2c1e35] truncate">
                      {mem.key.replace(/_/g, ' ')}
                    </span>
                    <span className="block text-[#695676] truncate">{mem.value}</span>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await deleteMemory(token, mem.id);
                        onMemoriesChange((prev) => prev.filter((item) => item.id !== mem.id));
                      } catch (err) {
                        if (isUnauthorizedError(err)) onUnauthorized();
                      }
                    }}
                    aria-label={`Remove memory ${mem.key}`}
                    className="p-1 text-[#8d799b] hover:text-rose-700 cursor-pointer shrink-0"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>

      {/* Main Genie Chat Studio */}
      <section className="lg:col-span-9 min-w-0 rounded-3xl tg-glass-strong flex flex-col h-[calc(100dvh-7.5rem)] min-h-[540px] max-h-[820px] overflow-hidden">
        {/* Studio Header */}
        <div className="shrink-0 border-b border-[#e5cef3] bg-white/65 px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#6d28d9] via-[#a855f7] to-[#ec4899] text-white shadow-md shadow-[#9333ea]/25">
              <Sparkles className="h-5 w-5" />
            </span>
            <div>
              <h1 className="text-lg font-bold text-[#2c1e35] leading-tight">
                {activeConversation?.title ?? 'Twiggy Genie Culinary Studio'}
              </h1>
              <p className="text-xs text-[#695676]">
                Profile Lock: <strong className="uppercase">{userProfile.diet}</strong> ·{' '}
                {userProfile.city}
                {userProfile.allergens.length > 0
                  ? ` · Excludes ${userProfile.allergens.join(', ')}`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* LLM / Basic Mode Selector */}
            <div className="inline-flex rounded-xl bg-[#f1e7f7] p-1 border border-[#e3d2ec]">
              <button
                type="button"
                onClick={() => void handleModeToggle('llm')}
                className={`rounded-lg px-3 py-1 text-xs font-semibold transition-all cursor-pointer ${
                  chatMode === 'llm'
                    ? 'bg-white text-[#2c1e35] shadow-sm'
                    : 'text-[#695676] hover:text-[#2c1e35]'
                }`}
              >
                Genie LLM
              </button>
              <button
                type="button"
                onClick={() => void handleModeToggle('basic')}
                className={`rounded-lg px-3 py-1 text-xs font-semibold transition-all cursor-pointer ${
                  chatMode === 'basic'
                    ? 'bg-white text-[#2c1e35] shadow-sm'
                    : 'text-[#695676] hover:text-[#2c1e35]'
                }`}
              >
                Basic Mode
              </button>
            </div>

            {/* Voice Reply Toggle (Browser Speech Synthesis) */}
            {ttsSupported && (
              <button
                type="button"
                onClick={() => setTtsEnabled((prev) => !prev)}
                aria-pressed={ttsEnabled}
                aria-label={ttsEnabled ? 'Disable spoken replies' : 'Enable spoken replies'}
                title={ttsEnabled ? 'Spoken replies on (click to mute)' : 'Spoken replies off'}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  ttsEnabled
                    ? 'border-[#b98ed4] bg-[#f4ebfa] text-[#3a2449]'
                    : 'border-[#e3d2ec] bg-white/75 text-[#695676] hover:text-[#2c1e35]'
                }`}
              >
                {ttsEnabled ? (
                  <Volume2 className={`h-3.5 w-3.5 ${isSpeaking ? 'text-[#6b3fa0] animate-pulse' : ''}`} />
                ) : (
                  <VolumeX className="h-3.5 w-3.5" />
                )}
                <span>{isSpeaking ? 'Speaking' : ttsEnabled ? 'Voice On' : 'Voice Off'}</span>
              </button>
            )}

            {cart && cart.itemCount > 0 && (
              <button
                type="button"
                onClick={onPreviewOrderClick}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#8c5a20] to-[#c6923a] px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 cursor-pointer"
              >
                <FileCheck2 className="h-3.5 w-3.5" />
                Preview Receipt ({cart.itemCount})
              </button>
            )}
          </div>
        </div>

        {/* Contextual Time & Weather Strip */}
        {contextInfo && (
          <div className="shrink-0 border-b border-[#e7d3f5] bg-[#faf3ff]/75 px-4 sm:px-6 py-2 text-xs text-[#54356e] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 min-w-0">
              <span className="inline-flex items-center gap-1.5 font-medium text-[#2a153a]">
                <Clock className="h-3.5 w-3.5 text-[#9333ea] shrink-0" />
                {contextInfo.city} · {contextInfo.localTimeDisplay} ({contextInfo.mealLabel})
              </span>
              {contextInfo.weather.status === 'available' ? (
                <span className="inline-flex items-center gap-1.5 text-[#54356e]">
                  <Cloud className="h-3.5 w-3.5 text-[#db2777] shrink-0" />
                  {contextInfo.weather.temperatureC}°C · {contextInfo.weather.summary}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-[#7c5c94]">
                  <CloudOff className="h-3.5 w-3.5 text-[#9a7bb5] shrink-0" />
                  Weather unavailable (local time context only)
                </span>
              )}
            </div>
            {!chatStreaming && (
              <button
                type="button"
                onClick={() => void sendMessageText(`Suggest ${contextInfo.mealLabel.toLowerCase()} options in ${contextInfo.city} right now`)}
                className="text-xs font-semibold text-[#7e22ce] hover:text-[#be185d] underline underline-offset-2 cursor-pointer whitespace-nowrap"
              >
                Suggest for {contextInfo.mealLabel}
              </button>
            )}
          </div>
        )}

        {/* Mode / Fallback Notice Banner */}
        {modeBanner && (modeBanner.fallbackUsed || modeBanner.mode === 'basic') && (
          <div className="shrink-0 border-b border-amber-200/80 bg-amber-50/85 px-4 sm:px-6 py-2 text-xs text-amber-950 flex items-center justify-between gap-2">
            <span>
              <strong>{modeBanner.fallbackUsed ? 'Deterministic Basic Mode Fallback:' : 'Basic Mode Active:'}</strong>{' '}
              {modeBanner.reason ?? 'Deterministic structured assistant handling your safety & ordering workflow.'}
            </span>
          </div>
        )}

        {/* Messages Scroll Area */}
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain tg-scrollbar px-4 sm:px-6 pt-6 pb-5 space-y-5">
          {messages.length === 0 && !chatStreaming && (
            <div className="h-full flex flex-col items-center justify-center text-center max-w-lg mx-auto space-y-5">
              <div className="flex h-16 w-16 items-center justify-center rounded-3xl bg-gradient-to-br from-[#eddcfb] via-[#fae2ec] to-[#f9ebd1] text-[#6b3fa0] shadow-md">
                <Sparkles className="h-8 w-8" />
              </div>
              <div className="space-y-2">
                <h2 className="text-xl font-bold text-[#2c1e35]">
                  Tell Genie what you are craving
                </h2>
                <p className="text-sm text-[#695676]">
                  Speak in English, Hindi, or Hinglish. Every tool call runs through deterministic policy checks with visible decision traces.
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {QUICK_SUGGESTIONS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => void sendMessageText(chip)}
                    className="rounded-xl border border-[#e3d2ec] bg-white/85 px-3.5 py-2 text-xs font-medium text-[#3a2449] hover:bg-white hover:border-[#b98ed4] transition-all cursor-pointer shadow-sm"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] sm:max-w-[84%] rounded-2xl px-4.5 py-3.5 text-sm leading-relaxed min-w-0 ${
                    isUser
                      ? 'bg-gradient-to-r from-[#5b21b6] via-[#86198f] to-[#be185d] text-white rounded-br-sm shadow-md shadow-[#7e22ce]/20'
                      : 'bg-white/92 text-[#2a153a] rounded-bl-sm border border-[#e5cef3] shadow-[0_10px_28px_-18px_rgba(107,33,168,0.28)]'
                  }`}
                >
                  {isUser ? (
                    <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                  ) : (
                    <ChatMessageBody content={msg.content} onViewMenu={onViewMenu} />
                  )}
                </div>

                {!isUser && msg.toolTraces && msg.toolTraces.length > 0 && (
                  <div className="w-full max-w-[92%] sm:max-w-[84%] min-w-0">
                    <McpTracePanel traces={msg.toolTraces} defaultExpanded={false} />
                  </div>
                )}
              </div>
            );
          })}

          {chatStreaming && (
            <div className="flex flex-col items-start space-y-2 min-w-0">
              <div className="max-w-[92%] sm:max-w-[84%] rounded-2xl rounded-bl-sm bg-white/92 border border-[#d9b8ef] px-4.5 py-3.5 text-sm text-[#2a153a] shadow-[0_10px_28px_-18px_rgba(107,33,168,0.28)] min-w-0">
                {streamingText ? (
                  <ChatMessageBody content={streamingText} onViewMenu={onViewMenu} />
                ) : (
                  <span className="inline-flex items-center gap-2 text-[#5e3f78]">
                    <span className="h-2 w-2 rounded-full bg-gradient-to-r from-[#9333ea] to-[#ec4899] animate-pulse shrink-0" />
                    {(() => {
                      const running = liveToolCalls.find((t) => t.status === 'running');
                      if (running) {
                        return `Running ${running.toolName.replace(/_/g, ' ')} with safety checks...`;
                      }
                      if (liveToolCalls.length > 0) {
                        return 'Synthesizing verified menu & safety recommendations...';
                      }
                      return modeBanner?.mode === 'basic'
                        ? 'Processing request deterministically...'
                        : 'Genie is consulting verified kitchens and safety rules...';
                    })()}
                  </span>
                )}
              </div>
              {liveToolCalls.length > 0 && (
                <div className="w-full max-w-[92%] sm:max-w-[84%] min-w-0">
                  <McpTracePanel traces={[]} liveCalls={liveToolCalls} defaultExpanded={false} />
                </div>
              )}
            </div>
          )}

          {clarification && !chatStreaming && (
            <div className="rounded-2xl border border-[#e4c89b] bg-[#fdf6e9]/90 p-4 space-y-3 max-w-xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#9c6b21]">
                Clarification Requested
              </p>
              <p className="text-sm text-[#2c1e35]">{clarification.message}</p>
              {clarification.options && clarification.options.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {clarification.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => void sendMessageText(opt)}
                      className="rounded-xl border border-[#d9b273] bg-white px-3 py-1.5 text-xs font-semibold text-[#6b4715] hover:bg-[#fcf2de] cursor-pointer"
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {streamError && !chatStreaming && (
            <div
              role="alert"
              className="rounded-2xl border border-rose-200 bg-rose-50/90 p-4 flex flex-wrap items-center justify-between gap-3 max-w-xl"
            >
              <div className="flex items-center gap-2.5 text-sm text-rose-900">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-700" />
                <span>{streamError}</span>
              </div>
              {lastFailedPrompt && (
                <button
                  type="button"
                  disabled={chatStreaming}
                  onClick={() => void sendMessageText(lastFailedPrompt, { isRetry: true })}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Retry
                </button>
              )}
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Voice Status / Transcript / Error Strip */}
        {(voiceState !== 'idle' || voiceNotice) && (
          <div
            role={voiceNotice ? 'alert' : 'status'}
            className={`border-t px-4 sm:px-5 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
              voiceNotice
                ? 'border-amber-200/80 bg-amber-50/90 text-amber-950'
                : 'border-[#dfd0eb] bg-[#f7f0fb]/90 text-[#3a2449]'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              {voiceState === 'listening' ? (
                <>
                  <span className="h-2.5 w-2.5 rounded-full bg-rose-500 animate-pulse shrink-0" />
                  <span className="font-semibold shrink-0">
                    Listening ({voiceLang === 'hi-IN' ? 'Hindi' : 'English / Hinglish'}):
                  </span>
                  <span className="truncate text-[#5b4868]">
                    {voiceInterimTranscript || 'Speak your food request…'}
                  </span>
                </>
              ) : voiceState === 'processing' ? (
                <>
                  <span className="h-2.5 w-2.5 rounded-full bg-[#6b3fa0] animate-pulse shrink-0" />
                  <span className="font-semibold">Sending voice request…</span>
                </>
              ) : (
                <>
                  <MicOff className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                  <span>{voiceNotice}</span>
                </>
              )}
            </div>
            {voiceState === 'listening' ? (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => stopVoiceRecognition({ cancel: true })}
                  className="rounded-lg border border-[#d6c2e2] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#5b4868] hover:text-[#2c1e35] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : voiceNotice ? (
              <button
                type="button"
                onClick={() => setVoiceNotice(null)}
                aria-label="Dismiss voice notice"
                className="p-0.5 text-amber-800 hover:text-amber-950 cursor-pointer shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        )}

        {/* Input Composer */}
        <form
          onSubmit={handleFormSubmit}
          className="shrink-0 border-t border-[#e5cef3] bg-white/85 backdrop-blur-md p-3.5 sm:p-4 flex items-center gap-2 sm:gap-2.5"
        >
          {/* Voice Language Selector (en-IN / hi-IN) */}
          <label className="sr-only" htmlFor="voice-lang-select">
            Voice recognition language
          </label>
          <select
            id="voice-lang-select"
            value={voiceLang}
            onChange={(e) => {
              const next = e.target.value as VoiceLanguageCode;
              if (voiceState === 'listening') {
                stopVoiceRecognition({ cancel: true });
              }
              setVoiceLang(next);
            }}
            disabled={chatStreaming}
            title="Select voice recognition language"
            className="rounded-xl border border-[#dfcfe7] bg-white px-2 py-3 text-xs font-semibold text-[#4a355b] focus:border-[#6b3fa0] focus:outline-none disabled:opacity-50 cursor-pointer shrink-0"
          >
            {VOICE_LANGUAGES.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.shortLabel}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder="Ask in English, Hindi, or Hinglish... e.g. 'Jain dosa under ₹350'"
            disabled={chatStreaming}
            className="flex-1 min-w-0 rounded-xl border border-[#dfcfe7] bg-white px-4 py-3 text-sm text-[#2c1e35] placeholder:text-[#9683a3] focus:border-[#6b3fa0] focus:outline-none focus:ring-2 focus:ring-[#6b3fa0]/15"
          />

          {/* Push-to-talk Microphone Control */}
          <button
            type="button"
            onClick={handleStartVoiceInput}
            disabled={chatStreaming || voiceState === 'processing' || !voiceSupported}
            aria-label={
              !voiceSupported
                ? 'Voice input unavailable in this browser'
                : voiceState === 'listening'
                  ? 'Stop recording and send'
                  : `Start voice input (${voiceLang})`
            }
            aria-pressed={voiceState === 'listening'}
            title={
              !voiceSupported
                ? 'Browser speech recognition is unavailable — please use text input.'
                : voiceState === 'listening'
                  ? 'Click to stop & send transcript'
                  : `Push to talk (${voiceLang === 'hi-IN' ? 'Hindi hi-IN' : 'English / Hinglish en-IN'})`
            }
            className={`inline-flex items-center justify-center rounded-xl border px-3.5 py-3 transition-colors cursor-pointer shrink-0 disabled:opacity-45 disabled:cursor-not-allowed ${
              voiceState === 'listening'
                ? 'border-rose-300 bg-rose-600 text-white shadow-sm hover:bg-rose-700'
                : 'border-[#dfcfe7] bg-white text-[#5b4868] hover:border-[#b98ed4] hover:text-[#2c1e35]'
            }`}
          >
            {voiceState === 'listening' ? (
              <Square className="h-4 w-4 fill-current" />
            ) : !voiceSupported ? (
              <MicOff className="h-4 w-4" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </button>

          {chatStreaming ? (
            <button
              type="button"
              onClick={() => {
                abortControllerRef.current?.abort();
                stopAllAudioActivity();
              }}
              className="rounded-xl border border-[#dfcfe7] bg-white px-4 py-3 text-xs font-semibold text-[#5f4f6b] hover:text-[#2c1e35] cursor-pointer shrink-0"
            >
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={!chatInput.trim()}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#5b21b6] via-[#9333ea] to-[#db2777] px-4 sm:px-5 py-3 text-sm font-semibold text-white shadow-md shadow-[#9333ea]/25 hover:opacity-95 disabled:opacity-45 transition-opacity cursor-pointer whitespace-nowrap shrink-0"
            >
              <Send className="h-4 w-4" />
              <span className="hidden sm:inline">Send</span>
            </button>
          )}
        </form>
      </section>
    </div>
  );
}
