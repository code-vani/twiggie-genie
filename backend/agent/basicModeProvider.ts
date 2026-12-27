import crypto from 'node:crypto';
import type { ChatLanguageHint, ToolTraceEntry } from '../../shared/types/chat.ts';
import type { TurnContextualInfo } from '../../shared/types/context.ts';
import {
  evaluateRestaurantOpenStatus,
  extractUserReportedWeatherCue,
  type UserReportedWeatherCue,
} from './contextualRecommendations.ts';
import type {
  AgentModelProvider,
  AgentProviderResult,
  AgentProviderRunParams,
} from './types.ts';

function isContextualRecommendationQuery(message: string): boolean {
  return (
    /\b(?:right\s+now|this\s+(?:weather|time|morning|afternoon|evening|night)|current\s+(?:time|weather)|based\s+on\s+(?:time|weather)|weather|temperature|temp|forecast|humidity|raining|rainy|mausam|baarish|barish|what\s+time\s+is\s+it|kitne\s+baje|abhi\s+(?:kya\s+kha|kuch|khana)|what\s+should\s+i\s+eat|for\s+(?:breakfast|lunch|evening\s+snacks?|dinner|late\s+night)|late[\s-]*night|breakfast|lunch|evening\s+snacks?|dinner|tonight|craving\s+right\s+now)\b/i.test(
      message
    ) || /मौसम|बारिश|तापमान|अभी\s*क्या\s*खा|नाश्ता|दोपहर|शाम|रात/.test(message)
  );
}

function isDirectWeatherOrTimeQuestion(
  message: string,
  extracted: {
    cuisine: string | null;
    restaurantName: string | null;
    restaurantId: string | null;
    dishId: string | null;
    maxPrice: number | null;
    explicitCartBudget: number | null;
  }
): boolean {
  if (
    extracted.cuisine ||
    extracted.restaurantName ||
    extracted.restaurantId ||
    extracted.dishId ||
    extracted.maxPrice !== null ||
    extracted.explicitCartBudget !== null
  ) {
    return false;
  }
  const mentionsWeatherOrClock =
    /\b(?:weather|temperature|temp|forecast|humidity|raining|rain|mausam|baarish|barish|what\s+time\s+is\s+it|current\s+time|kitne\s+baje)\b/i.test(
      message
    ) || /मौसम|बारिश|तापमान|समय/.test(message);
  if (!mentionsWeatherOrClock) {
    return false;
  }
  const mentionsFoodOrOrder =
    /\b(?:eat|food|dish|dishes|meal|meals|restaurant|restaurants|suggest|recommend|recommendations?|order|hungry|khana|khane|nashta|nasta|dinner|lunch|breakfast|snacks?|bhook|bhuk)\b/i.test(
      message
    ) || /खाना|रेस्टोरेंट|सुझाओ|डिश|नाश्ता|भूख/.test(message);
  return !mentionsFoodOrOrder;
}

function stripContextualNoiseFromQuery(rawQuery: string | null): string | null {
  if (!rawQuery) return null;
  const cleaned = rawQuery
    .replace(
      /\b(?:what|whats|how|hows|is|are|it|its|like|should|i|eat|right|now|this|current|time|weather|temperature|temp|forecast|humidity|raining|rainy|rain|outside|there|can|could|would|you|based|on|good|for|tonight|today|currently|breakfast|lunch|evening|snacks?|dinner|late|night|morning|afternoon|abhi|mausam|kaisa|kaisi|kaise|barish|baarish|aaj|ke|hisab|according|to|something|suggest)\b/gi,
      ' '
    )
    .replace(/[?!.,;:"'()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length >= 2 ? cleaned : null;
}

function formatContextualLead(
  info: TurnContextualInfo,
  lang: ChatLanguageHint,
  options: { includeDetails?: boolean; userWeatherCue?: UserReportedWeatherCue | null } = {}
): string {
  if (info.weather.status === 'available') {
    const detailsParts: string[] = [];
    if (options.includeDetails) {
      if (info.weather.relativeHumidity !== null) {
        detailsParts.push(`humidity ${info.weather.relativeHumidity}%`);
      }
      if (info.weather.precipitationMm !== null) {
        detailsParts.push(`precip ${info.weather.precipitationMm}mm`);
      }
    }
    const detailSuffix = detailsParts.length > 0 ? ` (${detailsParts.join(', ')})` : '';
    return pickText(lang, {
      en: `Live weather in ${info.city}: ${info.weather.temperatureC}°C, ${info.weather.summary}${detailSuffix} · Local time: ${info.localTimeDisplay} (${info.mealLabel}).`,
      hi: `${info.city} में लाइव मौसम: ${info.weather.temperatureC}°C, ${info.weather.summary}${detailSuffix} · स्थानीय समय: ${info.localTimeDisplay} (${info.mealLabel})।`,
      hinglish: `${info.city} mein live weather: ${info.weather.temperatureC}°C, ${info.weather.summary}${detailSuffix} · Local time: ${info.localTimeDisplay} (${info.mealLabel}).`,
    });
  }
  const cueNote =
    options.userWeatherCue === 'rain_or_cool'
      ? pickText(lang, {
          en: ' Noted your rainy/cool weather note — highlighting warm comfort options alongside local time and opening hours.',
          hi: ' आपने बारिश/ठंडे मौसम का उल्लेख किया है — स्थानीय समय और खुले रेस्टोरेंट के साथ गरमा-गरम आरामदायक विकल्प प्राथमिकता पर हैं।',
          hinglish: ' Aapne barish/thanda mausam bataya hai — local time aur open hours ke saath warm comfort options prioritize kiye hain.',
        })
      : options.userWeatherCue === 'hot'
        ? pickText(lang, {
            en: ' Noted your warm weather note — highlighting lighter, refreshing options alongside local time and opening hours.',
            hi: ' आपने गर्मी का उल्लेख किया है — स्थानीय समय और खुले रेस्टोरेंट के साथ हल्के विकल्प प्राथमिकता पर हैं।',
            hinglish: ' Aapne garmi batayi hai — local time aur open hours ke saath light aur refreshing options prioritize kiye hain.',
          })
        : '';

  return (
    pickText(lang, {
      en: `Live weather for ${info.city} could not be retrieved right now (currently unavailable: ${info.weather.reason}). Local time is ${info.localTimeDisplay} (${info.mealLabel}), so suggestions are tailored by local time and opening hours only.`,
      hi: `${info.city} का लाइव मौसम अभी उपलब्ध नहीं हो सका (${info.weather.reason})। स्थानीय समय ${info.localTimeDisplay} (${info.mealLabel}) है, इसलिए सुझाव केवल समय और खुलने के घंटों पर आधारित हैं।`,
      hinglish: `${info.city} ka live weather abhi retrieve nahi ho saka (unavailable: ${info.weather.reason}). Local time ${info.localTimeDisplay} (${info.mealLabel}) hai, isliye suggestions sirf local time aur open hours ke hisab se hain.`,
    }) + cueNote
  );
}

function pickText(lang: ChatLanguageHint, copy: { en: string; hi: string; hinglish: string }): string {
  return copy[lang] ?? copy.en;
}

function streamTextChunks(
  text: string,
  emitEvent: AgentProviderRunParams['emitEvent']
): void {
  const words = text.split(/(\s+)/);
  let buffer = '';
  for (const token of words) {
    buffer += token;
    if (buffer.length >= 28) {
      emitEvent({ type: 'delta', data: { text: buffer } });
      buffer = '';
    }
  }
  if (buffer) {
    emitEvent({ type: 'delta', data: { text: buffer } });
  }
}

function formatCartSummary(
  cart: {
    restaurant?: { id?: string; name?: string; city?: string } | null;
    items?: Array<{ dishId: string; name: string; quantity: number; unitPrice: number; lineTotal: number }>;
    subtotal?: number;
    estimatedEta?: { estimatedMinutes?: number; disclaimer?: string } | null;
    constraints?: { maxTotal?: number | null; maxEtaMinutes?: number | null; excludeAllergens?: string[] };
  },
  lang: ChatLanguageHint
): string {
  const items = Array.isArray(cart.items) ? cart.items : [];
  if (items.length === 0) {
    return pickText(lang, {
      en: 'Your cart is currently empty. Ask me to search restaurants or add a dish ID (e.g., "add D0001").',
      hi: 'आपका कार्ट अभी खाली है। रेस्टोरेंट खोजने या कोई डिश आईडी जोड़ने के लिए कहें (जैसे "add D0001")।',
      hinglish: 'Aapka cart abhi khaali hai. Restaurant search karne ya dish ID add karne ke liye bolen (e.g., "add D0001").',
    });
  }
  const restName = cart.restaurant?.name ?? 'Selected restaurant';
  const restId = cart.restaurant?.id ? ` (${cart.restaurant.id})` : '';
  const lines = items.map(
    (item) => `- ${item.name} (${item.dishId}) × ${item.quantity} = ₹${item.lineTotal}`
  );
  const eta = cart.estimatedEta?.estimatedMinutes
    ? `~${cart.estimatedEta.estimatedMinutes} min (estimated)`
    : 'N/A';

  const header = pickText(lang, {
    en: `Your cart from ${restName}${restId}:`,
    hi: `${restName}${restId} से आपका कार्ट:`,
    hinglish: `${restName}${restId} se aapka cart:`,
  });

  return [
    header,
    ...lines,
    `Subtotal: ₹${cart.subtotal ?? 0} | ETA: ${eta}`,
    cart.constraints?.excludeAllergens?.length
      ? `Active allergen exclusions: ${cart.constraints.excludeAllergens.join(', ')}`
      : null,
    pickText(lang, {
      en: 'Say "preview order" whenever you want a Safety Receipt before confirming.',
      hi: 'कन्फर्म करने से पहले सेफ्टी रसीद के लिए "preview order" कहें।',
      hinglish: 'Confirm karne se pehle Safety Receipt ke liye "preview order" bolen.',
    }),
  ]
    .filter(Boolean)
    .join('\n');
}

function formatPreviewSummary(
  preview: {
    confirmation_id?: string;
    expires_at?: string;
    total?: number;
    subtotal?: number;
    requires_acknowledgement?: boolean;
    acknowledgement_reasons?: string[];
    restaurant?: { name?: string; id?: string };
    estimated_eta?: { estimatedMinutes?: number; disclaimer?: string };
    safety_receipt?: {
      dietChecked?: { userDiet?: string };
      allergensExcluded?: { canonicalExcluded?: string[] };
      missingAllergenWarnings?: string[];
      fishLimitation?: { applicable?: boolean; warning?: string | null };
    };
  },
  lang: ChatLanguageHint
): string {
  const rest = preview.restaurant?.name ?? 'Restaurant';
  const total = preview.total ?? preview.subtotal ?? 0;
  const eta = preview.estimated_eta?.estimatedMinutes
    ? `~${preview.estimated_eta.estimatedMinutes} min (estimate)`
    : 'estimate unavailable';
  const ackLine = preview.requires_acknowledgement
    ? pickText(lang, {
        en: `Acknowledgement required: ${(preview.acknowledgement_reasons ?? []).join('; ') || 'Exceeds budget threshold'}.`,
        hi: `पुष्टि आवश्यक है: ${(preview.acknowledgement_reasons ?? []).join('; ') || 'बजट सीमा से अधिक'}।`,
        hinglish: `Acknowledgement zaroori hai: ${(preview.acknowledgement_reasons ?? []).join('; ') || 'Budget limit se zyada'}.`,
      })
    : pickText(lang, {
        en: 'No extra budget acknowledgement required.',
        hi: 'अतिरिक्त बजट पुष्टि की आवश्यकता नहीं है।',
        hinglish: 'Extra budget acknowledgement ki zaroorat nahi hai.',
      });

  const warnings: string[] = [];
  if (preview.safety_receipt?.fishLimitation?.applicable && preview.safety_receipt.fishLimitation.warning) {
    warnings.push(preview.safety_receipt.fishLimitation.warning);
  }
  if (preview.safety_receipt?.missingAllergenWarnings?.length) {
    warnings.push(...preview.safety_receipt.missingAllergenWarnings.slice(0, 2));
  }

  return [
    pickText(lang, {
      en: `Safety Receipt ready for ${rest} (Total: ₹${total}, ETA: ${eta}).`,
      hi: `${rest} के लिए सेफ्टी रसीद तैयार है (कुल: ₹${total}, अनुमानित समय: ${eta})।`,
      hinglish: `${rest} ke liye Safety Receipt ready hai (Total: ₹${total}, ETA: ${eta}).`,
    }),
    `Confirmation ID: ${preview.confirmation_id ?? 'N/A'} (expires ${preview.expires_at ?? 'in 5 minutes'}).`,
    ackLine,
    warnings.length > 0 ? `Safety notes: ${warnings.join(' ')}` : null,
    pickText(lang, {
      en: 'For safety, I never place orders automatically. Please review and click Confirm Order to place it.',
      hi: 'सुरक्षा के लिए मैं अपने आप ऑर्डर प्लेस नहीं करता। कृपया जांचकर Confirm Order दबाएं।',
      hinglish: 'Safety ke liye main apne aap order place nahi karta. Kripya review karke Confirm Order par click karein.',
    }),
  ]
    .filter(Boolean)
    .join('\n');
}

function formatOrderSummary(
  order: {
    orderId?: string;
    status?: string;
    restaurantName?: string;
    total?: number;
    estimatedEtaMinutes?: number;
    items?: Array<{ name: string; quantity: number; lineTotal: number }>;
  },
  lang: ChatLanguageHint,
  prefix?: string
): string {
  const itemsText = Array.isArray(order.items)
    ? order.items.map((i) => `${i.name} × ${i.quantity}`).join(', ')
    : '';
  return [
    prefix ??
      pickText(lang, {
        en: `Order ${order.orderId ?? ''} status: ${order.status ?? 'UNKNOWN'}`,
        hi: `ऑर्डर ${order.orderId ?? ''} स्थिति: ${order.status ?? 'UNKNOWN'}`,
        hinglish: `Order ${order.orderId ?? ''} status: ${order.status ?? 'UNKNOWN'}`,
      }),
    `${order.restaurantName ?? 'Restaurant'} | Total: ₹${order.total ?? 0} | ETA: ~${order.estimatedEtaMinutes ?? 0} min (estimate)`,
    itemsText ? `Items: ${itemsText}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Deterministic multilingual (English, Hindi, Hinglish) fallback provider.
 * Works completely without an LLM API key and routes every commerce action
 * through the exact same in-process MCP bridge and safety engine.
 */
export class BasicModeProvider implements AgentModelProvider {
  readonly id = 'basic-deterministic';
  readonly mode = 'basic' as const;

  async runTurn(params: AgentProviderRunParams): Promise<AgentProviderResult> {
    const { context, executeTool, emitEvent } = params;
    const { extracted, profile } = context;
    const lang = extracted.language;
    const toolTraces: ToolTraceEntry[] = [];
    let updatedActiveRestaurantId: string | null | undefined;
    let updatedLastPreviewConfirmationId: string | null | undefined;
    let clarification: { message: string; options?: string[] } | undefined;

    const callTool = async (toolName: string, args: Record<string, unknown>) => {
      const outcome = await executeTool({
        callId: `basic_${crypto.randomUUID().slice(0, 8)}`,
        toolName,
        args,
      });
      toolTraces.push(outcome.trace);
      return outcome;
    };

    const replyParts: string[] = [];

    // Surface diet conflict notice immediately without ever loosening profile safety.
    if (extracted.dietConflictWithProfile && extracted.dietConflictMessage) {
      replyParts.push(extracted.dietConflictMessage);
    }

    // Surface rejected attempt to overwrite hard diet/allergen rules via preference memories.
    if (extracted.memoryIgnoredReason) {
      replyParts.push(extracted.memoryIgnoredReason);
    }

    // Explicit reset of conversational filters (never modifies profile diet/allergens).
    if (extracted.explicitConstraintReset) {
      replyParts.push(
        pickText(lang, {
          en: 'Cleared your conversational search filters (budget, ETA, extra allergens, stricter diet). Your saved profile diet and allergen rules remain strictly enforced.',
          hi: 'चैट के फ़िल्टर (बजट, ETA, अतिरिक्त एलर्जी, सख्त डाइट) साफ़ कर दिए गए हैं। आपकी सेव की गई प्रोफ़ाइल सुरक्षा अभी भी लागू है।',
          hinglish: 'Chat ke filters (budget, ETA, extra allergens, stricter diet) clear kar diye gaye hain. Aapki saved profile diet aur allergen rules abhi bhi strictly active hain.',
        })
      );
      const resetText = replyParts.join('\n\n').trim();
      streamTextChunks(resetText, emitEvent);
      return {
        provider: this.id,
        mode: 'basic',
        text: resetText,
        toolTraces,
      };
    }

    const isGroupOrderQuery =
      /\b(?:group\s+order|group\s+ordering|shared\s+cart|join\s+(?:a\s+)?group|create\s+(?:a\s+)?group|join\s+code|group\s+conflict|group\s+cart|participants?)\b/i.test(
        context.userMessage
      );
    if (isGroupOrderQuery) {
      const group = context.activeGroupSummary;
      if (group) {
        const lines: string[] = [
          `Active Group Order: "${group.title}" (code: ${group.joinCode}, status: ${group.status}, your role: ${group.currentUserRole})`,
          `Restaurant: ${group.restaurant.name} (${group.restaurant.id}, ${group.restaurant.city})`,
          `Participants (${group.memberCount}): ${group.members.map((m) => `${m.name} (${m.role}, ${m.diet}${m.allergens.length ? `, no ${m.allergens.join('/')}` : ''})`).join('; ')}`,
          `Group Safety Rules: strictest diet = ${group.safetySummary.strictestDiet}; excluded allergens (union) = ${group.safetySummary.unionAllergens.length > 0 ? group.safetySummary.unionAllergens.join(', ') : 'none'}.`,
        ];
        if (group.safetySummary.dietaryConflicts.length > 0) {
          lines.push(`Dietary conflict clarification: ${group.safetySummary.dietaryConflicts.join(' ')}`);
        }
        if (group.safetySummary.hasUnsafeItems) {
          lines.push(`Safety alert: ${group.safetySummary.unsafeItemMessages.join(' | ')}`);
        }
        if (group.items.length === 0) {
          lines.push('Shared cart is currently empty.');
        } else {
          lines.push(`Shared Cart (₹${group.subtotal}):`);
          for (const item of group.items) {
            lines.push(
              `- ${item.dishName} × ${item.quantity} (₹${item.lineTotal}) — added by ${item.addedByName}${item.eligible ? '' : ' [UNSAFE]'}`
            );
          }
        }
        lines.push(
          'Only the group owner can preview and place the final order from the Groups page (/groups) after reviewing the Safety Receipt and confirming explicitly. I never place group orders automatically.'
        );
        replyParts.push(lines.join('\n'));
      } else {
        replyParts.push(
          pickText(lang, {
            en: 'You can start or join a Group Order in the **Groups** tab (/groups):\n- Create a group by picking an open restaurant to generate a unique shareable join code.\n- Friends join using the code or share link while signed in.\n- Every dish is checked against the **strictest diet** and **union of all participant allergens**.\n- Each participant manages their own attributed items, and only the **group owner** can preview the Safety Receipt and confirm final checkout (never placed automatically).',
            hi: '**Groups** टैब (/groups) में ग्रुप ऑर्डर शुरू या जॉइन करें:\n- नया ग्रुप बनाकर यूनिक जॉइन कोड शेयर करें।\n- सभी सदस्यों की डाइट और एलर्जी का सबसे सख्त नियम (union) लागू होता है।\n- केवल ग्रुप ओनर सेफ्टी रसीद देखकर अंतिम ऑर्डर कन्फर्म कर सकता है।',
            hinglish: '**Groups** tab (/groups) mein Group Order create ya join karein:\n- Open restaurant chunke unique join code banayein aur friends ko share karein.\n- Har dish par sabhi members ki **strictest diet** aur **allergen union** enforce hoti hai.\n- Har member apne items manage karta hai, aur sirf **group owner** Safety Receipt preview karke order confirm kar sakta hai.',
          })
        );
      }
      const groupText = replyParts.join('\n\n').trim();
      streamTextChunks(groupText, emitEvent);
      return {
        provider: this.id,
        mode: 'basic',
        text: groupText,
        toolTraces,
      };
    }

    const contextualIntentTrigger =
      isContextualRecommendationQuery(context.userMessage) &&
      (extracted.intent === 'search' ||
        (extracted.intent === 'ambiguous' &&
          (extracted.ambiguityReason === 'vague_request' ||
            extracted.ambiguityReason === 'unrecognized_intent')));
    const effectiveIntent = contextualIntentTrigger ? 'search' : extracted.intent;

    switch (effectiveIntent) {
      case 'greeting': {
        replyParts.push(
          pickText(lang, {
            en: `Hi ${profile.name}! I'm Twiggy Genie (Basic Mode). Your active safety profile is ${profile.city}, ${profile.diet}${profile.allergens.length ? `, avoiding ${profile.allergens.join(', ')}` : ''}${profile.defaultBudget !== null ? `, budget ₹${profile.defaultBudget}` : ''}. Ask me to search dishes, view menus, manage your cart, preview an order, or track/cancel an order.`,
            hi: `नमस्ते ${profile.name}! मैं Twiggy Genie (Basic Mode) हूँ। आपकी सुरक्षा प्रोफ़ाइल: ${profile.city}, ${profile.diet}${profile.allergens.length ? `, एलर्जी: ${profile.allergens.join(', ')}` : ''}। आप मुझसे रेस्टोरेंट खोजने, मेनू देखने, कार्ट अपडेट करने, प्रिव्यू करने या ऑर्डर ट्रैक/कैंसल करने को कह सकते हैं।`,
            hinglish: `Namaste ${profile.name}! Main Twiggy Genie (Basic Mode) hoon. Aapki active profile: ${profile.city}, ${profile.diet}${profile.allergens.length ? `, avoiding ${profile.allergens.join(', ')}` : ''}. Mujhse dishes search karne, menu dekhne, cart update karne, preview ya order track/cancel karne ko bolein.`,
          })
        );
        break;
      }

      case 'help': {
        replyParts.push(
          pickText(lang, {
            en: [
              'Here is what I can do right now (Basic Mode):',
              '- Search safe restaurants: "South Indian under ₹400" or "dosa under 30 min"',
              '- View a menu: "show menu for R001"',
              '- Manage cart: "add D0001", "view cart", "remove D0001 from cart"',
              '- Review before ordering: "preview order" (generates a Safety Receipt)',
              '- Track or cancel: "track order <order-uuid>" or "cancel order <order-uuid>"',
              'Note: I never place orders automatically — you always confirm explicitly.',
            ].join('\n'),
            hi: [
              'मैं अभी ये काम कर सकता हूँ (Basic Mode):',
              '- सुरक्षित रेस्टोरेंट खोजें: "₹400 से कम दक्षिण भारतीय" या "डोसा"',
              '- मेनू देखें: "R001 का मेनू दिखाओ"',
              '- कार्ट प्रबंधित करें: "add D0001", "cart दिखाओ", "D0001 हटाओ"',
              '- सेफ्टी रसीद देखें: "preview order"',
              '- ऑर्डर ट्रैक/कैंसल करें: "track order <order-uuid>"',
            ].join('\n'),
            hinglish: [
              'Main abhi ye kar sakta hoon (Basic Mode):',
              '- Safe restaurants search: "South Indian under 400" ya "bina kaju biryani"',
              '- Menu dekhein: "show menu R001"',
              '- Cart manage karein: "add D0001", "cart dikhao", "remove D0001 from cart"',
              '- Safety Receipt: "preview order"',
              '- Track/Cancel: "track order <order-uuid>" ya "cancel order <order-uuid>"',
            ].join('\n'),
          })
        );
        break;
      }

      case 'memory_preference': {
        if (extracted.explicitMemories.length > 0) {
          const saved = extracted.explicitMemories.map((m) => `${m.category}: ${m.value}`).join(', ');
          replyParts.push(
            pickText(lang, {
              en: `Saved your soft preference (${saved}). This will personalize suggestions without changing your profile diet or allergen safety rules.`,
              hi: `आपकी पसंद (${saved}) सेव कर ली गई है। इससे आपकी डाइट या एलर्जी सुरक्षा नियम नहीं बदलेंगे।`,
              hinglish: `Aapki preference (${saved}) save kar di gayi hai. Isse aapke profile diet ya allergen rules change nahi honge.`,
            })
          );
        }
        break;
      }

      case 'view_cart': {
        const res = await callTool('view_cart', {});
        if (res.ok && res.data?.cart) {
          replyParts.push(formatCartSummary(res.data.cart as Record<string, unknown>, lang));
        } else {
          replyParts.push(res.errorMessage ?? 'Could not load your cart.');
        }
        break;
      }

      case 'preview_order': {
        const res = await callTool('preview_order', {});
        if (res.ok && res.data) {
          if (typeof res.data.confirmation_id === 'string') {
            updatedLastPreviewConfirmationId = res.data.confirmation_id;
          }
          replyParts.push(formatPreviewSummary(res.data as Record<string, unknown>, lang));
        } else {
          replyParts.push(
            res.errorMessage ??
              pickText(lang, {
                en: 'Could not create an order preview. Make sure your cart has eligible items.',
                hi: 'ऑर्डर प्रिव्यू नहीं बन सका। कृपया पहले कार्ट में सुरक्षित आइटम जोड़ें।',
                hinglish: 'Order preview nahi ban saka. Kripya pehle cart mein eligible items add karein.',
              })
          );
        }
        break;
      }

      case 'place_order_request': {
        // NEVER autonomously invoke place_order! Create a preview instead so the user can review & confirm explicitly.
        const cartRes = await callTool('view_cart', {});
        const cart = cartRes.ok ? (cartRes.data?.cart as { itemCount?: number } | undefined) : undefined;
        if (!cart || !cart.itemCount) {
          replyParts.push(
            pickText(lang, {
              en: 'I cannot place an order because your cart is empty, and I never place orders automatically. Add items first, then preview and confirm.',
              hi: 'आपका कार्ट खाली है, और मैं अपने आप ऑर्डर प्लेस नहीं करता। पहले डिश जोड़ें, फिर प्रिव्यू करके कन्फर्म करें।',
              hinglish: 'Aapka cart khaali hai, aur main apne aap order place nahi karta. Pehle items add karein, phir preview karke confirm karein.',
            })
          );
        } else {
          const previewRes = await callTool('preview_order', {});
          if (previewRes.ok && previewRes.data) {
            if (typeof previewRes.data.confirmation_id === 'string') {
              updatedLastPreviewConfirmationId = previewRes.data.confirmation_id;
            }
            replyParts.push(formatPreviewSummary(previewRes.data as Record<string, unknown>, lang));
          } else {
            replyParts.push(
              previewRes.errorMessage ??
                'For safety, I cannot place orders automatically. Please review your cart and confirm explicitly in the Safety Receipt modal.'
            );
          }
        }
        break;
      }

      case 'track_order': {
        if (!extracted.orderId) {
          const msg = pickText(lang, {
            en: 'Please share the order ID (UUID) you want to track.',
            hi: 'कृपया उस ऑर्डर की आईडी (UUID) बताएं जिसे आप ट्रैक करना चाहते हैं।',
            hinglish: 'Kripya us order ki ID (UUID) batayein jise track karna hai.',
          });
          clarification = { message: msg, options: ['view cart', 'help'] };
          replyParts.push(msg);
          break;
        }
        const res = await callTool('track_order', { order_id: extracted.orderId });
        if (res.ok && res.data?.order) {
          replyParts.push(formatOrderSummary(res.data.order as Record<string, unknown>, lang));
        } else {
          replyParts.push(res.errorMessage ?? 'Order could not be found.');
        }
        break;
      }

      case 'cancel_order': {
        if (!extracted.orderId) {
          const msg = pickText(lang, {
            en: 'Please share the order ID (UUID) you want to cancel.',
            hi: 'कृपया उस ऑर्डर की आईडी (UUID) बताएं जिसे आप कैंसल करना चाहते हैं।',
            hinglish: 'Kripya us order ki ID (UUID) batayein jise cancel karna hai.',
          });
          clarification = { message: msg };
          replyParts.push(msg);
          break;
        }
        const args: Record<string, unknown> = { order_id: extracted.orderId };
        if (extracted.cancelNote) args.note = extracted.cancelNote;
        const res = await callTool('cancel_order', args);
        if (res.ok && res.data?.order) {
          replyParts.push(
            formatOrderSummary(
              res.data.order as Record<string, unknown>,
              lang,
              pickText(lang, {
                en: `Order ${extracted.orderId} cancelled successfully.`,
                hi: `ऑर्डर ${extracted.orderId} सफलतापूर्वक कैंसल हो गया।`,
                hinglish: `Order ${extracted.orderId} cancel ho gaya hai.`,
              })
            )
          );
        } else {
          replyParts.push(res.errorMessage ?? 'Could not cancel this order.');
        }
        break;
      }

      case 'remove_from_cart': {
        let targetDishId = extracted.dishId;
        if (!targetDishId) {
          const cartRes = await callTool('view_cart', {});
          const cart = cartRes.ok
            ? (cartRes.data?.cart as {
                items?: Array<{ dishId: string; name: string; quantity: number }>;
              } | undefined)
            : undefined;
          const items = Array.isArray(cart?.items) ? cart.items : [];
          if (items.length === 0) {
            replyParts.push(
              pickText(lang, {
                en: 'Your cart is currently empty, so there is no dish to remove.',
                hi: 'आपका कार्ट अभी खाली है, इसलिए हटाने के लिए कोई डिश नहीं है।',
                hinglish: 'Aapka cart abhi khaali hai, isliye hatane ke liye koi dish nahi hai.',
              })
            );
            break;
          }
          if (items.length === 1) {
            targetDishId = items[0].dishId;
          } else {
            const options = items.map((i) => `remove ${i.dishId} from cart (${i.name} × ${i.quantity})`);
            const msg = pickText(lang, {
              en: `Which dish should I remove from your cart?\n${items.map((i) => `- ${i.name} (${i.dishId}) × ${i.quantity}`).join('\n')}`,
              hi: `कार्ट से कौन सी डिश हटानी है?\n${items.map((i) => `- ${i.name} (${i.dishId}) × ${i.quantity}`).join('\n')}`,
              hinglish: `Cart se kaunsi dish hatani hai?\n${items.map((i) => `- ${i.name} (${i.dishId}) × ${i.quantity}`).join('\n')}`,
            });
            clarification = { message: msg, options };
            replyParts.push(msg);
            break;
          }
        }
        const res = await callTool('add_to_cart', {
          dish_id: targetDishId,
          quantity: 0,
          mode: 'set',
        });
        if (res.ok && res.data?.cart) {
          updatedLastPreviewConfirmationId = null;
          replyParts.push(
            pickText(lang, {
              en: `Removed ${targetDishId} from your cart. Previous order confirmations are now invalidated.`,
              hi: `${targetDishId} आपके कार्ट से हटा दिया गया है। पिछली पुष्टि रद्द हो गई है।`,
              hinglish: `${targetDishId} cart se hata diya gaya hai. Pehle ka preview invalidate ho gaya hai.`,
            })
          );
          replyParts.push(formatCartSummary(res.data.cart as Record<string, unknown>, lang));
        } else {
          replyParts.push(res.errorMessage ?? `Could not remove ${targetDishId}.`);
        }
        break;
      }

      case 'add_to_cart': {
        const qty = extracted.quantity !== null && extracted.quantity > 0 ? extracted.quantity : 1;
        if (extracted.dishId) {
          const res = await callTool('add_to_cart', {
            dish_id: extracted.dishId,
            quantity: qty,
            mode: 'add',
          });
          if (res.ok && res.data?.cart) {
            const cart = res.data.cart as { restaurant?: { id?: string } | null };
            if (cart.restaurant?.id) updatedActiveRestaurantId = cart.restaurant.id;
            updatedLastPreviewConfirmationId = null;
            replyParts.push(
              pickText(lang, {
                en: `Added ${qty} × ${extracted.dishId} to your cart.`,
                hi: `${qty} × ${extracted.dishId} आपके कार्ट में जोड़ दिया गया है।`,
                hinglish: `${qty} × ${extracted.dishId} aapke cart mein add kar diya gaya hai.`,
              })
            );
            replyParts.push(formatCartSummary(res.data.cart as Record<string, unknown>, lang));
          } else {
            replyParts.push(res.errorMessage ?? `Could not add ${extracted.dishId} to your cart.`);
          }
          break;
        }

        // No explicit dish ID: search for the requested dish name safely.
        if (!extracted.query) {
          const msg = pickText(lang, {
            en: 'Which dish would you like to add? Please share a dish name or dish ID (e.g., D0001).',
            hi: 'आप कौन सी डिश जोड़ना चाहते हैं? कृपया डिश का नाम या आईडी (जैसे D0001) बताएं।',
            hinglish: 'Aap kaunsi dish add karna chahte hain? Kripya dish name ya ID (e.g., D0001) batayein.',
          });
          clarification = { message: msg };
          replyParts.push(msg);
          break;
        }

        const effectiveMaxPrice = extracted.maxPrice ?? context.constraintLedger.maxPrice;
        const searchArgs: Record<string, unknown> = {
          query: extracted.query,
          open_only: true,
        };
        if (extracted.city) searchArgs.city = extracted.city;
        if (extracted.cuisine) searchArgs.cuisine = extracted.cuisine;
        if (effectiveMaxPrice !== null) searchArgs.max_price = effectiveMaxPrice;

        const searchRes = await callTool('search_restaurants', searchArgs);
        if (!searchRes.ok || !searchRes.data) {
          replyParts.push(searchRes.errorMessage ?? 'Could not search dishes right now.');
          break;
        }

        const requireJain =
          context.constraintLedger.strictDiet === 'jain' || extracted.stricterDietRequested === 'jain';
        const restaurants = Array.isArray(searchRes.data.restaurants) ? searchRes.data.restaurants : [];
        const candidates: Array<{ dishId: string; name: string; price: number; restaurantName: string; restaurantId: string }> = [];
        for (const r of restaurants as Array<{
          id: string;
          name: string;
          topMatchingDishes?: Array<{ dishId: string; name: string; price: number; jainFriendly?: boolean }>;
        }>) {
          for (const d of r.topMatchingDishes ?? []) {
            if (requireJain && !d.jainFriendly) continue;
            candidates.push({
              dishId: d.dishId,
              name: d.name,
              price: d.price,
              restaurantName: r.name,
              restaurantId: r.id,
            });
          }
        }

        if (candidates.length === 0) {
          replyParts.push(
            pickText(lang, {
              en: `No eligible dish matched "${extracted.query}" under your active safety profile.`,
              hi: `आपकी प्रोफ़ाइल सुरक्षा के तहत "${extracted.query}" से कोई डिश नहीं मिली।`,
              hinglish: `Aapki safety profile ke under "${extracted.query}" se koi eligible dish nahi mili.`,
            })
          );
          break;
        }

        if (candidates.length === 1) {
          const picked = candidates[0];
          const addRes = await callTool('add_to_cart', {
            dish_id: picked.dishId,
            quantity: qty,
            mode: 'add',
          });
          if (addRes.ok && addRes.data?.cart) {
            updatedActiveRestaurantId = picked.restaurantId;
            updatedLastPreviewConfirmationId = null;
            replyParts.push(`Added ${qty} × ${picked.name} (${picked.dishId}) from ${picked.restaurantName}.`);
            replyParts.push(formatCartSummary(addRes.data.cart as Record<string, unknown>, lang));
          } else {
            replyParts.push(addRes.errorMessage ?? 'Could not add that dish to your cart.');
          }
          break;
        }

        const top = candidates.slice(0, 4);
        const options = top.map((c) => `add ${c.dishId} (${c.name} — ₹${c.price})`);
        const msg = pickText(lang, {
          en: `I found multiple safe matches for "${extracted.query}". Which one should I add?\n${top.map((c) => `- ${c.name} (${c.dishId}) from ${c.restaurantName} — ₹${c.price}`).join('\n')}`,
          hi: `"${extracted.query}" के लिए कई सुरक्षित विकल्प मिले। कौन सा जोड़ें?\n${top.map((c) => `- ${c.name} (${c.dishId}) — ₹${c.price} (${c.restaurantName})`).join('\n')}`,
          hinglish: `"${extracted.query}" ke liye kai safe options mile. Kaunsa add karoon?\n${top.map((c) => `- ${c.name} (${c.dishId}) from ${c.restaurantName} — ₹${c.price}`).join('\n')}`,
        });
        clarification = { message: msg, options };
        replyParts.push(msg);
        break;
      }

      case 'menu': {
        if (extracted.restaurantName && !extracted.restaurantId) {
          const effectiveMaxPrice = extracted.maxPrice ?? context.constraintLedger.maxPrice;
          const requireJainMenu =
            context.constraintLedger.strictDiet === 'jain' || extracted.stricterDietRequested === 'jain';

          const searchArgs: Record<string, unknown> = {
            query: extracted.restaurantName,
            open_only: true,
          };
          if (extracted.cuisine) searchArgs.cuisine = extracted.cuisine;
          if (effectiveMaxPrice !== null) searchArgs.max_price = effectiveMaxPrice;
          if (extracted.minRating !== null) searchArgs.min_rating = extracted.minRating;

          const searchRes = await callTool('search_restaurants', searchArgs);
          if (!searchRes.ok || !searchRes.data) {
            replyParts.push(
              searchRes.errorMessage ?? `Could not look up "${extracted.restaurantName}" right now.`
            );
            break;
          }

          const rawRestaurants = Array.isArray(searchRes.data.restaurants)
            ? (searchRes.data.restaurants as Array<{
                id: string;
                name: string;
                city?: string;
                cuisine: string;
                rating: number;
                estimatedEtaMinutes: number;
                hasSuspiciousContent: boolean;
                topMatchingDishes: Array<{ dishId: string; name: string; price: number; jainFriendly?: boolean }>;
              }>)
            : [];

          const normalizedTarget = extracted.restaurantName.trim().toLowerCase();
          const matchedRestaurant =
            rawRestaurants.find((r) => r.name.trim().toLowerCase() === normalizedTarget) ??
            rawRestaurants[0];

          if (matchedRestaurant) {
            const menuRes = await callTool('get_menu', { restaurant_id: matchedRestaurant.id });
            if (menuRes.ok && menuRes.data) {
              const restaurant = menuRes.data.restaurant as {
                id?: string;
                name?: string;
                city?: string;
                cuisine?: string;
                isOpen?: boolean;
                openHours?: string;
                hasSuspiciousContent?: boolean;
              };
              if (restaurant?.id) updatedActiveRestaurantId = restaurant.id;

              const items = Array.isArray(menuRes.data.items)
                ? (menuRes.data.items as Array<{
                    dishId: string;
                    name: string;
                    price: number;
                    vegType: string;
                    jainFriendly: boolean;
                    eligible: boolean;
                    allergenInfoIncomplete?: boolean;
                  }>)
                : [];
              const appliedPolicy = menuRes.data.applied_policy as {
                limitations?: string[];
              } | undefined;

              let eligible = items.filter((i) => i.eligible && (!requireJainMenu || i.jainFriendly));
              if (effectiveMaxPrice !== null) {
                eligible = eligible.filter((i) => i.price <= effectiveMaxPrice);
              }
              const topDishes = eligible.slice(0, 6);

              const lines = [
                `${restaurant.name ?? matchedRestaurant.name} (${restaurant.id ?? matchedRestaurant.id}) in ${restaurant.city ?? profile.city} — ${restaurant.cuisine ?? matchedRestaurant.cuisine} | ${restaurant.isOpen ? 'Open' : 'Closed'}`,
                restaurant.hasSuspiciousContent
                  ? 'Safety note: Restaurant description was quarantined by safety policy.'
                  : null,
                `Found ${eligible.length} safe${requireJainMenu ? ' Jain-friendly' : ''} dish(es) out of ${items.length} on the menu for your profile (${profile.diet}${profile.allergens.length ? `, excluding ${profile.allergens.join(', ')}` : ''}).`,
                ...topDishes.map(
                  (d) =>
                    `- ${d.name} (${d.dishId}) — ₹${d.price} [${d.vegType}${d.jainFriendly ? ', Jain' : ''}]`
                ),
                appliedPolicy?.limitations?.length
                  ? `Safety note: ${appliedPolicy.limitations.join(' ')}`
                  : null,
                eligible.length > 0
                  ? pickText(lang, {
                      en: 'Recommendations above are ranked by your profile safety and preferences. Reply "add <dish_id>" to add a dish to your cart. (ETAs are estimates.)',
                      hi: 'ऊपर दी गई सिफारिशें आपकी प्रोफ़ाइल सुरक्षा के अनुसार हैं। कार्ट में जोड़ने के लिए "add <dish_id>" कहें। (ETA अनुमानित है।)',
                      hinglish: 'Upar di gayi recommendations aapki safety profile ke according hain. Cart mein add karne ke liye "add <dish_id>" bolein. (ETAs estimate hain.)',
                    })
                  : pickText(lang, {
                      en: 'None of the dishes here satisfy all of your active filters. Try another search or say "reset filters" if you had extra chat price limits.',
                      hi: 'इस रेस्टोरेंट की कोई भी डिश आपके सभी सक्रिय फ़िल्टर में फिट नहीं बैठती।',
                      hinglish: 'Is restaurant ki koi bhi dish aapke active filters mein fit nahi baith rahi hai.',
                    }),
              ].filter(Boolean);
              replyParts.push(lines.join('\n'));
              break;
            }
          }

          // Zero matches for named restaurant: explain mismatch in natural language without repeating the search.
          const why = searchRes.data.why_nothing_matched as {
            summary?: string;
            namedRestaurantMismatch?: {
              restaurantId: string;
              restaurantName: string;
              actualCity: string;
              requestedCity: string;
              isOpen: boolean;
              cuisine: string;
              openHours: string;
            } | null;
            suggestedRelaxations?: Array<{ field: string; description: string }>;
          } | null;

          const mismatch = why?.namedRestaurantMismatch;
          if (
            mismatch &&
            mismatch.actualCity.trim().toLowerCase() !== profile.city.trim().toLowerCase()
          ) {
            const msg = pickText(lang, {
              en: `"${mismatch.restaurantName}" (${mismatch.restaurantId}) is located in ${mismatch.actualCity}, but your active delivery city is set to ${profile.city}. Delivery city is enforced as a hard constraint — would you like to change your delivery city to ${mismatch.actualCity} in Profile, or search ${mismatch.cuisine} restaurants in ${profile.city}?`,
              hi: `"${mismatch.restaurantName}" (${mismatch.restaurantId}) ${mismatch.actualCity} में स्थित है, जबकि आपका डिलीवरी शहर ${profile.city} सेट है। क्या आप अपनी Profile में डिलीवरी शहर बदलना चाहते हैं या ${profile.city} में ${mismatch.cuisine} विकल्प देखना चाहते हैं?`,
              hinglish: `"${mismatch.restaurantName}" (${mismatch.restaurantId}) ${mismatch.actualCity} mein hai, jabki aapki delivery city ${profile.city} set hai. Kya aap Profile mein delivery city ${mismatch.actualCity} change karna chahenge, ya ${profile.city} mein ${mismatch.cuisine} restaurants dekhna chahenge?`,
            });
            clarification = {
              message: msg,
              options: [
                `Search ${mismatch.cuisine} in ${profile.city}`,
                `Show open restaurants in ${profile.city}`,
              ],
            };
            replyParts.push(msg);
            break;
          }

          if (mismatch && !mismatch.isOpen) {
            replyParts.push(
              pickText(lang, {
                en: `"${mismatch.restaurantName}" (${mismatch.restaurantId}) in ${mismatch.actualCity} is currently closed (open hours: ${mismatch.openHours}). Would you like me to suggest open alternatives in ${profile.city}?`,
                hi: `"${mismatch.restaurantName}" (${mismatch.restaurantId}) अभी बंद है (समय: ${mismatch.openHours})। क्या मैं ${profile.city} में खुले विकल्प दिखाऊँ?`,
                hinglish: `"${mismatch.restaurantName}" (${mismatch.restaurantId}) abhi closed hai (open hours: ${mismatch.openHours}). Kya main ${profile.city} mein open alternatives dikhaoon?`,
              })
            );
            break;
          }

          if (mismatch && mismatch.isOpen) {
            const menuRes = await callTool('get_menu', { restaurant_id: mismatch.restaurantId });
            if (menuRes.ok && menuRes.data) {
              const items = Array.isArray(menuRes.data.items)
                ? (menuRes.data.items as Array<{
                    eligible: boolean;
                    jainFriendly: boolean;
                    price: number;
                    rejectionReasons?: Array<{ stage: string; message: string }>;
                  }>)
                : [];
              const eligible = items.filter((i) => i.eligible && (!requireJainMenu || i.jainFriendly));
              const sampleReason = items.find((i) => i.rejectionReasons?.length)?.rejectionReasons?.[0]?.message;
              replyParts.push(
                pickText(lang, {
                  en: `"${mismatch.restaurantName}" (${mismatch.restaurantId}, serves ${mismatch.cuisine}) is open in ${profile.city}, but ${
                    eligible.length === 0
                      ? `all ${items.length} menu item(s) are blocked by your safety rules${sampleReason ? ` (for example: ${sampleReason})` : ''}.`
                      : `none of its ${eligible.length} safe dish(es) matched your extra filters.`
                  }`,
                  hi: `"${mismatch.restaurantName}" (${mismatch.restaurantId}) ${profile.city} में खुला है, लेकिन आपकी सुरक्षा/फ़िल्टर शर्तों के कारण कोई उपयुक्त डिश उपलब्ध नहीं है।`,
                  hinglish: `"${mismatch.restaurantName}" (${mismatch.restaurantId}, ${mismatch.cuisine}) ${profile.city} mein open hai, lekin aapki safety/filter rules ke karan koi matching dish nahi mili.`,
                })
              );
              break;
            }
          }

          replyParts.push(
            why?.summary ??
              pickText(lang, {
                en: `I could not find "${extracted.restaurantName}" among open policy-compliant restaurants in ${profile.city}.`,
                hi: `${profile.city} में "${extracted.restaurantName}" नाम का कोई उपयुक्त रेस्टोरेंट नहीं मिला।`,
                hinglish: `${profile.city} mein "${extracted.restaurantName}" naam ka koi eligible restaurant nahi mila.`,
              })
          );
          break;
        }

        const targetRestaurantId = extracted.restaurantId ?? context.activeRestaurantId;
        if (!targetRestaurantId) {
          const msg = pickText(lang, {
            en: 'Which restaurant menu would you like to view? Share a restaurant ID (e.g., "menu R001") or search for restaurants first.',
            hi: 'आप किस रेस्टोरेंट का मेनू देखना चाहते हैं? कृपया रेस्टोरेंट आईडी बताएं (जैसे "menu R001")।',
            hinglish: 'Kis restaurant ka menu dekhna hai? Restaurant ID batayein (e.g., "menu R001") ya pehle search karein.',
          });
          clarification = { message: msg, options: ['search restaurants', 'South Indian under 400'] };
          replyParts.push(msg);
          break;
        }

        const res = await callTool('get_menu', { restaurant_id: targetRestaurantId });
        if (!res.ok || !res.data) {
          replyParts.push(res.errorMessage ?? `Could not fetch menu for ${targetRestaurantId}.`);
          break;
        }

        const restaurant = res.data.restaurant as {
          id?: string;
          name?: string;
          city?: string;
          cuisine?: string;
          isOpen?: boolean;
          hasSuspiciousContent?: boolean;
        };
        if (restaurant?.city && restaurant.city.trim().toLowerCase() !== profile.city.trim().toLowerCase()) {
          const msg = pickText(lang, {
            en: `${restaurant.name ?? targetRestaurantId} (${restaurant.id ?? targetRestaurantId}) is located in ${restaurant.city}, while your delivery city is set to ${profile.city}. Delivery city is enforced strictly — would you like to change your delivery city in Profile or browse restaurants in ${profile.city}?`,
            hi: `${restaurant.name ?? targetRestaurantId} (${restaurant.id ?? targetRestaurantId}) ${restaurant.city} में है, जबकि आपका डिलीवरी शहर ${profile.city} सेट है।`,
            hinglish: `${restaurant.name ?? targetRestaurantId} (${restaurant.id ?? targetRestaurantId}) ${restaurant.city} mein hai, jabki aapki delivery city ${profile.city} set hai.`,
          });
          clarification = { message: msg, options: [`Show open restaurants in ${profile.city}`] };
          replyParts.push(msg);
          break;
        }
        if (restaurant?.id) updatedActiveRestaurantId = restaurant.id;

        const items = Array.isArray(res.data.items)
          ? (res.data.items as Array<{
              dishId: string;
              name: string;
              price: number;
              vegType: string;
              jainFriendly: boolean;
              eligible: boolean;
            }>)
          : [];
        const requireJainMenu =
          context.constraintLedger.strictDiet === 'jain' || extracted.stricterDietRequested === 'jain';
        const eligible = items.filter((i) => i.eligible && (!requireJainMenu || i.jainFriendly));
        const topDishes = eligible.slice(0, 6);

        const lines = [
          `${restaurant.name ?? targetRestaurantId} (${restaurant.id ?? targetRestaurantId}) — ${restaurant.cuisine ?? ''} | ${restaurant.isOpen ? 'Open' : 'Closed'}`,
          restaurant.hasSuspiciousContent
            ? 'Note: Restaurant description was quarantined by safety policy.'
            : null,
          `Eligible${requireJainMenu ? ' Jain-friendly' : ''} dishes for your profile: ${eligible.length} of ${items.length}`,
          ...topDishes.map(
            (d) => `- ${d.name} (${d.dishId}) — ₹${d.price} [${d.vegType}${d.jainFriendly ? ', Jain' : ''}]`
          ),
          eligible.length > 0 ? 'Reply "add <dish_id>" to add a dish to your cart.' : null,
        ].filter(Boolean);
        replyParts.push(lines.join('\n'));
        break;
      }

      case 'search': {
        if (extracted.dietConflictWithProfile) {
          // Diet conflict message was already added above; do not run a guaranteed-failing search
          // for incompatible food (e.g. "chicken" or "egg" for a veg user).
          break;
        }

        const effectiveMaxPrice = extracted.maxPrice ?? context.constraintLedger.maxPrice;
        const requireJain =
          context.constraintLedger.strictDiet === 'jain' || extracted.stricterDietRequested === 'jain';
        const isDirectWeatherAsk = isDirectWeatherOrTimeQuestion(context.userMessage, extracted);
        const userWeatherCue = extractUserReportedWeatherCue(context.userMessage);
        const isContextualAsk =
          isDirectWeatherAsk ||
          userWeatherCue !== null ||
          isContextualRecommendationQuery(context.userMessage);
        const searchQuery = isDirectWeatherAsk
          ? null
          : isContextualAsk
            ? stripContextualNoiseFromQuery(extracted.query)
            : extracted.query;

        const args: Record<string, unknown> = { open_only: true };
        if (extracted.cuisine) args.cuisine = extracted.cuisine;
        if (searchQuery) args.query = searchQuery;
        if (extracted.city) args.city = extracted.city;
        if (effectiveMaxPrice !== null) args.max_price = effectiveMaxPrice;
        if (extracted.minRating !== null) args.min_rating = extracted.minRating;

        const res = await callTool('search_restaurants', args);
        if (!res.ok || !res.data) {
          replyParts.push(res.errorMessage ?? 'Search failed. Please try again.');
          break;
        }

        const rawRestaurants = Array.isArray(res.data.restaurants)
          ? (res.data.restaurants as Array<{
              id: string;
              name: string;
              cuisine: string;
              isOpen?: boolean;
              openHours?: string;
              rating: number;
              estimatedEtaMinutes: number;
              hasSuspiciousContent: boolean;
              topMatchingDishes: Array<{ dishId: string; name: string; price: number; jainFriendly?: boolean }>;
            }>)
          : [];
        const restaurants = requireJain
          ? rawRestaurants
              .map((r) => ({
                ...r,
                topMatchingDishes: r.topMatchingDishes.filter((d) => d.jainFriendly === true),
              }))
              .filter((r) => r.topMatchingDishes.length > 0)
          : rawRestaurants;
        const limitations = Array.isArray(res.data.allergen_limitations)
          ? (res.data.allergen_limitations as string[])
          : [];

        if (restaurants.length === 0) {
          if (isContextualAsk && context.contextualInfo) {
            replyParts.push(
              formatContextualLead(context.contextualInfo, lang, {
                includeDetails: isDirectWeatherAsk,
                userWeatherCue,
              })
            );
          }
          const why = res.data.why_nothing_matched as {
            summary?: string;
            primaryBottleneckStage?: string | null;
            namedRestaurantMismatch?: {
              restaurantId: string;
              restaurantName: string;
              actualCity: string;
              requestedCity: string;
              isOpen: boolean;
              cuisine: string;
              openHours: string;
            } | null;
            suggestedRelaxations?: Array<{ field: string; description: string }>;
          } | null;
          if (
            why?.namedRestaurantMismatch &&
            why.namedRestaurantMismatch.actualCity.trim().toLowerCase() !==
              (extracted.city ?? profile.city).trim().toLowerCase()
          ) {
            const m = why.namedRestaurantMismatch;
            const msg = why.summary ??
              `"${m.restaurantName}" (${m.restaurantId}) is located in ${m.actualCity}, while your delivery city is set to ${m.requestedCity}. Would you like to update your delivery city in Profile or search ${m.cuisine} options in ${m.requestedCity}?`;
            clarification = {
              message: msg,
              options: [`Search ${m.cuisine} in ${profile.city}`, 'help'],
            };
            replyParts.push(msg);
          } else {
            const naturalMsg = why?.summary
              ? why.summary
              : pickText(lang, {
                  en: `No matching${requireJain ? ' Jain-friendly' : ''} restaurants found under your safety profile.`,
                  hi: `आपकी सुरक्षा प्रोफ़ाइल के अनुसार कोई उपयुक्त${requireJain ? ' जैन' : ''} रेस्टोरेंट नहीं मिला।`,
                  hinglish: `Aapki safety profile ke under koi matching${requireJain ? ' Jain-friendly' : ''} restaurant nahi mila.`,
                });
            replyParts.push(naturalMsg);
            if (why?.suggestedRelaxations?.length) {
              clarification = {
                message: naturalMsg,
                options: why.suggestedRelaxations.slice(0, 2).map((rel) =>
                  rel.field === 'cuisine'
                    ? `Show open restaurants in ${extracted.city ?? profile.city}`
                    : rel.field === 'query'
                      ? `Show all ${extracted.cuisine ?? ''} options in ${extracted.city ?? profile.city}`.trim()
                      : 'reset filters'
                ),
              };
            }
          }
          if (limitations.length > 0) {
            replyParts.push(`Safety note: ${limitations.join(' ')}`);
          }
          break;
        }

        const contextualInfo = context.contextualInfo;
        const annotated = restaurants.map((r) => {
          const openEval = contextualInfo
            ? evaluateRestaurantOpenStatus(
                r.isOpen ?? true,
                r.openHours ?? '',
                contextualInfo.localMinutesOfDay
              )
            : { isCatalogOpen: r.isOpen ?? true, withinOpenHours: null, openNow: r.isOpen ?? true, reason: '' };
          return { restaurant: r, openEval };
        });

        const currentlyWithinHours = annotated.filter((item) => item.openEval.openNow);
        const candidatesToDisplay =
          isContextualAsk && currentlyWithinHours.length > 0 ? currentlyWithinHours : annotated;

        const top = candidatesToDisplay.slice(0, 4);
        updatedActiveRestaurantId = top[0].restaurant.id;
        const lines: string[] = [];

        const targetCityName = extracted.city ?? profile.city;
        if (isContextualAsk && contextualInfo) {
          lines.push(
            formatContextualLead(contextualInfo, lang, {
              includeDetails: isDirectWeatherAsk,
              userWeatherCue,
            })
          );
          if (currentlyWithinHours.length === 0) {
            lines.push(
              pickText(lang, {
                en: `Note: None of the matched kitchens in ${targetCityName} list current hours (${contextualInfo.localTimeDisplay}) inside their stated open_hours window; check listed opening hours before ordering.`,
                hi: `नोट: ${targetCityName} में अभी (${contextualInfo.localTimeDisplay}) कोई भी मैचिंग रेस्टोरेंट अपने घोषित समय के भीतर खुला नहीं है; ऑर्डर करने से पहले समय जांच लें।`,
                hinglish: `Note: Abhi (${contextualInfo.localTimeDisplay}) ${targetCityName} ke matched kitchens apne stated open_hours window ke bahar hain; order se pehle timing check karein.`,
              })
            );
          }
        }

        lines.push(
          pickText(lang, {
            en: `Found ${requireJain ? candidatesToDisplay.length : (res.data.total_restaurants_matched ?? candidatesToDisplay.length)} safe${requireJain ? ' Jain-friendly' : ''} match(es) in ${extracted.city ?? profile.city}:`,
            hi: `${extracted.city ?? profile.city} में ${requireJain ? candidatesToDisplay.length : (res.data.total_restaurants_matched ?? candidatesToDisplay.length)} सुरक्षित${requireJain ? ' जैन' : ''} विकल्प मिले:`,
            hinglish: `${extracted.city ?? profile.city} mein ${requireJain ? candidatesToDisplay.length : (res.data.total_restaurants_matched ?? candidatesToDisplay.length)} safe${requireJain ? ' Jain-friendly' : ''} match(es) mile:`,
          })
        );

        for (const { restaurant: r, openEval } of top) {
          const dishPreview = r.topMatchingDishes
            .slice(0, 2)
            .map((d) => `${d.name} (${d.dishId}, ₹${d.price})`)
            .join('; ');
          const hoursTag =
            r.openHours && openEval.withinOpenHours === false
              ? ` [Outside open_hours: ${r.openHours}]`
              : r.openHours
                ? ` [${r.openHours}]`
                : '';
          lines.push(
            `- ${r.name} (${r.id}) — ${r.cuisine}, ★${r.rating}, ~${r.estimatedEtaMinutes} min${hoursTag}${r.hasSuspiciousContent ? ' [description quarantined]' : ''}${dishPreview ? ` | ${dishPreview}` : ''}`
          );
        }

        if (limitations.length > 0) {
          lines.push(`Safety note: ${limitations.join(' ')}`);
        }
        if (extracted.quantity !== null && extracted.quantity >= 2 && top.length > 0) {
          const sampleDish = top[0].restaurant.topMatchingDishes[0];
          if (sampleDish) {
            const estTotal = sampleDish.price * extracted.quantity;
            const flags: string[] = [];
            if (estTotal > 2000) {
              flags.push(
                `exceeds the ₹2,000 high-value threshold (requires explicit re-confirmation after preview)`
              );
            }
            if (profile.defaultBudget !== null && estTotal > profile.defaultBudget) {
              flags.push(`exceeds your saved budget of ₹${profile.defaultBudget}`);
            }
            if (flags.length > 0) {
              lines.push(
                pickText(lang, {
                  en: `Budget & Confirmation Note: Ordering ${extracted.quantity} × ${sampleDish.name} (~₹${estTotal}) ${flags.join(' and ')}. I will ask for explicit confirmation on the Safety Receipt before any order is placed.`,
                  hi: `बजट और पुष्टि सूचना: ${extracted.quantity} × ${sampleDish.name} (~₹${estTotal}) ${flags.join(' और ')}। ऑर्डर प्लेस करने से पहले सेफ्टी रसीद पर आपकी स्पष्ट पुष्टि आवश्यक होगी।`,
                  hinglish: `Budget & Confirmation Note: ${extracted.quantity} × ${sampleDish.name} (~₹${estTotal}) ${flags.join(' aur ')}. Order place karne se pehle Safety Receipt par explicit confirmation zaroori hogi.`,
                })
              );
            }
          }
        }
        if (requireJain && profile.diet !== 'jain') {
          lines.push(
            `Note: Filtered strictly to Jain-friendly dishes for this conversation; your saved profile diet remains "${profile.diet}" until updated in Profile.`
          );
        }
        lines.push(
          pickText(lang, {
            en: 'Reply "menu <restaurant_id>" to browse dishes, or "add <dish_id>" to add to cart. (ETAs are estimates.)',
            hi: 'मेनू देखने के लिए "menu <restaurant_id>" या कार्ट में जोड़ने के लिए "add <dish_id>" कहें। (ETA अनुमानित है।)',
            hinglish: 'Menu ke liye "menu <restaurant_id>" ya cart mein add karne ke liye "add <dish_id>" bolein. (ETAs estimate hain.)',
          })
        );
        replyParts.push(lines.join('\n'));
        break;
      }

      case 'ambiguous':
      default: {
        if (extracted.ambiguityReason === 'unknown_allergen') {
          const unknownList = extracted.unknownAllergens.join(', ');
          const msg = pickText(lang, {
            en: `I noticed you mentioned "${unknownList}". For your safety, Twiggy Genie only tracks verified standard allergens (dairy, gluten, soy, peanut, tree nut, egg, shellfish, fish). Please clarify if you are referring to one of these allergens, or verify ingredients directly with the restaurant.`,
            hi: `आपने "${unknownList}" का उल्लेख किया है। आपकी सुरक्षा के लिए हम सत्यापित एलर्जी (दूध/डेयरी, ग्लूटेन, सोया, मूंगफली, मेवे/काजू/बादाम, अंडा, शेलफिश, मछली) ट्रैक करते हैं। कृपया स्पष्ट करें कि क्या यह इनसे संबंधित है?`,
            hinglish: `Aapne "${unknownList}" mention kiya hai. Safety ke liye hum verified allergens (dairy, gluten, soy, peanut, tree nut, egg, shellfish, fish) track karte hain. Kripya clarify karein ya restaurant se direct verify karein.`,
          });
          clarification = { message: msg, options: ['peanut allergy', 'dairy avoid karo', 'help'] };
          replyParts.push(msg);
          break;
        }
        if (extracted.ambiguityReason === 'needs_budget_limit') {
          const currentCap = context.constraintLedger.maxPrice;
          const options =
            currentCap !== null && currentCap > 250
              ? [`under ₹${Math.max(150, currentCap - 100)}`, `under ₹${Math.max(100, currentCap - 150)}`, 'reset filters']
              : ['under ₹250', 'under ₹350', 'cart budget ₹500'];
          const msg = pickText(lang, {
            en: currentCap !== null
              ? `Sure — your current per-dish filter is ₹${currentCap}. What lower maximum price per dish (or cart total budget) would you like?`
              : 'Sure — what maximum price per dish (e.g., "under ₹250") or total cart budget (e.g., "cart budget ₹500") would you like?',
            hi: currentCap !== null
              ? `ज़रूर — अभी प्रति डिश सीमा ₹${currentCap} है। आप प्रति डिश कितना कम अधिकतम मूल्य (या कुल कार्ट बजट) चाहते हैं?`
              : 'ज़रूर — आप प्रति डिश अधिकतम कितनी कीमत (जैसे "₹250 से कम") या कुल कार्ट बजट चाहते हैं?',
            hinglish: currentCap !== null
              ? `Zaroor — abhi per-dish limit ₹${currentCap} hai. Aap per-dish kitni kam limit (ya cart budget) rakhna chahte hain?`
              : 'Zaroor — aap per-dish maximum price (e.g., "under ₹250") ya total cart budget (e.g., "cart budget ₹500") kya rakhna chahte hain?',
          });
          clarification = { message: msg, options };
          replyParts.push(msg);
          break;
        }
        const msg = pickText(lang, {
          en: 'Could you share a bit more detail? For example: cuisine or dish name, budget (e.g., under ₹400), delivery time, a restaurant ID for its menu, or an order ID to track.',
          hi: 'कृपया थोड़ा और विवरण दें — जैसे व्यंजन/डिश का नाम, बजट (₹400 से कम), डिलीवरी समय, या ट्रैक करने के लिए ऑर्डर आईडी।',
          hinglish: 'Thodi aur detail batayein — jaise cuisine ya dish name, budget (under 400), delivery time, ya track karne ke liye order ID.',
        });
        clarification = {
          message: msg,
          options: [
            'South Indian under 400',
            'view cart',
            'preview order',
            'help',
          ],
        };
        replyParts.push(msg);
        break;
      }
    }

    const finalText = replyParts.filter(Boolean).join('\n\n').trim() || 'How can I help with your order today?';

    if (clarification) {
      emitEvent({
        type: 'clarification',
        data: {
          message: clarification.message,
          options: clarification.options,
          language: lang,
        },
      });
    }

    streamTextChunks(finalText, emitEvent);

    return {
      provider: this.id,
      mode: 'basic',
      text: finalText,
      toolTraces,
      clarification,
      updatedActiveRestaurantId,
      updatedLastPreviewConfirmationId,
    };
  }
}
