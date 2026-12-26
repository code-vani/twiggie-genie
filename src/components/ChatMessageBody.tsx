import { Fragment, type ReactNode } from 'react';
import { ArrowRight, Clock, ShieldCheck, Star, UtensilsCrossed } from 'lucide-react';

/**
 * Renders inline formatting (**bold**, __bold__, *italic*, `code`) safely as React nodes
 * without dangerouslySetInnerHTML or raw Markdown punctuation.
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*([^*]+?)\*\*|__([^_]+?)__|`([^`]+?)`|\*([^*\n]+?)\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      const plain = text.slice(lastIndex, match.index).replace(/\*\*/g, '');
      if (plain) nodes.push(<Fragment key={`${keyPrefix}-t-${idx++}`}>{plain}</Fragment>);
    }

    if (match[2] !== undefined || match[3] !== undefined) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${idx++}`} className="font-semibold text-[#2a153a]">
          {match[2] ?? match[3]}
        </strong>
      );
    } else if (match[4] !== undefined) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${idx++}`}
          className="rounded-md bg-[#f3e6fb] px-1.5 py-0.5 text-[12.5px] font-mono text-[#5a2682]"
        >
          {match[4]}
        </code>
      );
    } else if (match[5] !== undefined) {
      nodes.push(
        <em key={`${keyPrefix}-i-${idx++}`} className="italic text-[#4c2866]">
          {match[5]}
        </em>
      );
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    const tail = text.slice(lastIndex).replace(/\*\*/g, '');
    if (tail) nodes.push(<Fragment key={`${keyPrefix}-e-${idx++}`}>{tail}</Fragment>);
  }

  return nodes;
}

export interface RecommendationCardData {
  id: string;
  number?: string;
  restaurantName: string;
  dishName?: string;
  cuisine?: string;
  rating?: string;
  eta?: string;
  price?: string;
  dietaryTags: string[];
  note?: string;
  highlights?: string;
}

interface ParsedBlock {
  type: 'recommendations' | 'bullet-list' | 'heading' | 'paragraph' | 'divider';
  cards?: RecommendationCardData[];
  items?: string[];
  level?: number;
  text?: string;
}

function stripMd(input: string): string {
  return input
    .replace(/\*\*([^*]+?)\*\*/g, '$1')
    .replace(/__([^_]+?)__/g, '$1')
    .replace(/\*([^*\n]+?)\*/g, '$1')
    .replace(/`([^`]+?)`/g, '$1')
    .replace(/\*\*/g, '')
    .trim();
}

function extractRating(text: string): string | undefined {
  const m =
    /(?:rated|rating[:\s]*)\s*([1-5](?:\.\d)?)(?:\s*\/?\s*5)?/i.exec(text) ??
    /([1-5](?:\.\d)?)\s*(?:⭐|★|\bstars?\b)/i.exec(text) ??
    /(?:⭐|★)\s*([1-5](?:\.\d)?)/i.exec(text);
  return m?.[1];
}

function extractEta(text: string): string | undefined {
  const m = /(?:est\.?\s*eta[:\s]*)?~?\s*(\d{1,3})\s*(?:-\s*\d{1,3})?\s*(?:mins?|minutes?)(?:\s*eta)?/i.exec(
    text
  );
  return m ? `~${m[1]} min` : undefined;
}

function extractPrice(text: string): string | undefined {
  const m = /₹\s*(\d{2,5})/.exec(text);
  return m ? `₹${m[1]}` : undefined;
}

function extractDietaryTags(text: string): string[] {
  const tags: string[] = [];
  const lower = text.toLowerCase();
  const patterns: Array<[RegExp, string]> = [
    [/\bdairy[-\s]?free\b/, 'Dairy-free'],
    [/\bgluten[-\s]?free\b/, 'Gluten-free'],
    [/\bnut[-\s]?free\b/, 'Nut-free'],
    [/\bpeanut[-\s]?free\b/, 'Peanut-free'],
    [/\bsoy[-\s]?free\b/, 'Soy-free'],
    [/\begg[-\s]?free\b/, 'Egg-free'],
    [/\bshellfish[-\s]?free\b/, 'Shellfish-free'],
    [/\bfish[-\s]?free\b/, 'Fish-free'],
    [/\bjain\b/, 'Jain'],
    [/\beggetarian\b/, 'Eggetarian'],
    [/\bnon[-\s]?veg(?:etarian)?\b/, 'Non-Veg'],
    [/\bpure\s+veg\b|\bvegetarian\b|\bveg\b/, 'Veg'],
    [/\bvegan\b/, 'Vegan'],
    [/\ballergen[-\s]?safe\b/, 'Allergen-safe'],
  ];

  for (const [regex, label] of patterns) {
    if (regex.test(lower) && !tags.includes(label)) {
      if (label === 'Veg' && (tags.includes('Non-Veg') || tags.includes('Jain'))) continue;
      tags.push(label);
    }
  }
  return tags.slice(0, 3);
}

function isLikelyRestaurantName(name: string): boolean {
  const cleaned = stripMd(name).trim();
  if (!cleaned || cleaned.length < 3 || cleaned.length > 52) return false;
  if (/^(both|either|neither|these|those|this|that|here|there|option|please|would|note|tip)/i.test(cleaned)) {
    return false;
  }
  return /^[A-Z][A-Za-z0-9'&.\-\s]+$/.test(cleaned);
}

/**
 * Extracts unnumbered inline restaurant/dish recommendations like:
 * "How about a warm, savory snack like a **Chicken Kathi Roll** from **Dosa Cafe 21** (Rated 4.7 ⭐, ~26 mins ETA) or **Chaat Corner 45** (Rated 4.4 ⭐, ~21 mins ETA)? Both options are dairy-free and match your non-vegetarian preference."
 */
function parseInlineRecommendations(
  paragraph: string,
  seed: number
): { lead?: string; cards: RecommendationCardData[]; trail?: string } | null {
  const cleanPara = paragraph.replace(/\n+/g, ' ').trim();
  // Must contain at least one parenthetical meta segment with rating or ETA
  const metaRegex = /\(([^()]{4,80})\)/g;
  const matches: Array<{ index: number; end: number; meta: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = metaRegex.exec(cleanPara)) !== null) {
    const meta = m[1];
    if (extractRating(meta) || extractEta(meta)) {
      matches.push({ index: m.index, end: m.index + m[0].length, meta });
    }
  }
  if (matches.length === 0) return null;

  const sharedTags = extractDietaryTags(cleanPara);
  const cards: RecommendationCardData[] = [];
  let firstCardStart = matches[0].index;
  let sharedDish: string | undefined;

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const prevEnd = i === 0 ? 0 : matches[i - 1].end;
    const before = cleanPara.slice(prevEnd, cur.index);

    // Pattern A: "... <Dish> from <Restaurant> "
    const dishFromMatch =
      /(?:(?:like\s+(?:a|an)\s+|try\s+(?:a|an|the)\s+|with\s+(?:a|an)\s+|enjoy\s+(?:a|an)\s+|order\s+(?:a|an)\s+|for\s+(?:a|an)\s+)?(\*\*[^*]+\*\*|[A-Z][A-Za-z0-9'&\-\s]{2,36})\s+from\s+)(\*\*[^*]+\*\*|[A-Z][A-Za-z0-9'&.\-\s]{2,42})\s*$/.exec(
        before
      );
    // Pattern B: "... or/and/, <Restaurant> " (subsequent card sharing dish or standalone)
    const restOnlyMatch =
      /(?:^|[\s,;]|(?:\bor\b|\band\b))\s*(\*\*[^*]+\*\*|[A-Z][A-Za-z0-9'&.\-]{1,24}(?:\s+(?:[A-Z][A-Za-z0-9'&.\-]*|\d+)){0,4})\s*$/.exec(
        before
      );
    // Pattern C: "... <Restaurant> — <Dish>" or "<Restaurant>: <Dish>"
    const restColonDishMatch =
      /(?:^|[\s,;]|(?:\bor\b|\band\b))\s*(\*\*[^*]+\*\*|[A-Z][A-Za-z0-9'&.\-\s]{2,40})\s*(?:—|–|:|-)\s*(\*\*[^*]+\*\*|[A-Za-z][A-Za-z0-9'&\-\s]{2,38})\s*$/.exec(
        before
      );

    let restaurantName = '';
    let dishName: string | undefined;
    let matchStart = cur.index;

    if (dishFromMatch) {
      dishName = stripMd(dishFromMatch[1]).replace(/^(?:a|an|the)\s+/i, '').trim();
      restaurantName = stripMd(dishFromMatch[2]).trim();
      sharedDish = dishName;
      matchStart = prevEnd + dishFromMatch.index;
    } else if (restColonDishMatch && isLikelyRestaurantName(restColonDishMatch[1])) {
      restaurantName = stripMd(restColonDishMatch[1]).trim();
      dishName = stripMd(restColonDishMatch[2]).trim();
      matchStart = prevEnd + restColonDishMatch.index;
    } else if (restOnlyMatch) {
      const candidate = stripMd(restOnlyMatch[1])
        .replace(/^(?:try|visit|check out|from|or|and)\s+/i, '')
        .trim();
      if (isLikelyRestaurantName(candidate)) {
        restaurantName = candidate;
        dishName = i > 0 ? sharedDish : undefined;
        matchStart = prevEnd + restOnlyMatch.index;
      }
    }

    if (!restaurantName || !isLikelyRestaurantName(restaurantName)) continue;

    // Trim leading connector words on the very first card so prose lead stays natural
    if (cards.length === 0) {
      firstCardStart = matchStart;
    }

    const metaClean = stripMd(cur.meta);
    const localTags = extractDietaryTags(metaClean);
    const tags = localTags.length > 0 ? localTags : sharedTags;

    cards.push({
      id: `inline-${seed}-${i}`,
      restaurantName,
      dishName,
      rating: extractRating(metaClean),
      eta: extractEta(metaClean),
      price: extractPrice(metaClean),
      dietaryTags: tags,
    });
  }

  if (cards.length === 0) return null;

  let lead = cleanPara.slice(0, firstCardStart).trim();
  // Clean dangling phrases like "How about a warm, savory snack like a" -> keep readable
  lead = lead
    .replace(/\b(?:or|and|like\s+a|like\s+an|like)\s*$/i, '')
    .replace(/[,:;—–-]+\s*$/, '')
    .trim();
  if (lead && !/[.!?]$/.test(lead)) {
    lead = `${lead}:`;
  }

  const lastEnd = matches[matches.length - 1].end;
  const trail = cleanPara
    .slice(lastEnd)
    .replace(/^\s*[?.!,;:]+\s*/, '')
    .trim();

  // Extract a clean shared dietary note if the trailing sentence mentions safety info
  const sharedNote =
    trail && /(dairy|gluten|peanut|nut|soy|egg|shellfish|fish|diet|veg|jain|match|safe)/i.test(trail)
      ? trail
      : undefined;

  return {
    lead: lead.length >= 6 ? lead : undefined,
    cards: cards.map((card) => ({
      ...card,
      note: sharedNote && cards.length === 1 ? stripMd(sharedNote) : undefined,
    })),
    trail: trail && cards.length > 1 ? trail : sharedNote && cards.length === 1 ? undefined : trail || undefined,
  };
}

function parseStructuredCard(
  titleRaw: string,
  detailsRaw: string[],
  id: string,
  number?: string
): RecommendationCardData | null {
  const titleClean = stripMd(titleRaw);
  const combined = `${titleClean} ${detailsRaw.map(stripMd).join(' ')}`;

  const hasRating = Boolean(extractRating(combined));
  const hasEta = Boolean(extractEta(combined));
  const hasHighlights = detailsRaw.some((d) =>
    /^(rating|est\.?\s*eta|eta|highlights?|dish(?:es)?|price|cuisine|diet|allergen|note)/i.test(
      stripMd(d)
    )
  );

  // Only promote into a recommendation card if it genuinely looks like a restaurant or dish entry
  if (!hasRating && !hasEta && !hasHighlights) {
    return null;
  }

  // Extract restaurant name and optional cuisine in parentheses: "Dosa Cafe 21 (Street Food)"
  let restaurantName = titleClean;
  let cuisine: string | undefined;
  let dishName: string | undefined;
  let highlights: string | undefined;
  let note: string | undefined;

  const restCuisineMatch = /^([^(—–:]+?)\s*\(([^)]+)\)(?:\s*[—–:-]\s*(.+))?$/.exec(titleClean);
  if (restCuisineMatch) {
    restaurantName = restCuisineMatch[1].trim();
    const paren = restCuisineMatch[2].trim();
    if (!extractRating(paren) && !extractEta(paren) && !extractPrice(paren)) {
      cuisine = paren;
    }
    if (restCuisineMatch[3]) {
      dishName = restCuisineMatch[3].trim();
    }
  } else if (titleClean.includes(' — ') || titleClean.includes(' – ')) {
    const parts = titleClean.split(/\s+[—–]\s+/);
    restaurantName = parts[0].trim();
    dishName = parts.slice(1).join(' · ').trim();
  }

  for (const rawDetail of detailsRaw) {
    const d = stripMd(rawDetail);
    const hlMatch = /^(?:highlights?|top\s+dish(?:es)?|dish(?:es)?|recommended)[:\s]+(.+)$/i.exec(d);
    if (hlMatch) {
      highlights = hlMatch[1].trim();
      if (!dishName) {
        const firstDish = highlights.split(',')[0]?.trim();
        if (firstDish && firstDish.length <= 48) {
          dishName = firstDish;
        }
      }
      continue;
    }
    const cuisineMatch = /^cuisine[:\s]+(.+)$/i.exec(d);
    if (cuisineMatch) {
      cuisine = cuisineMatch[1].trim();
      continue;
    }
    if (/^(?:rating|est\.?\s*eta|eta)[:\s]/i.test(d)) {
      continue;
    }
    note = note ? `${note} · ${d}` : d;
  }

  // Handle "Dish at/from Restaurant" titles
  const dishFrom = /^(.+?)\s+from\s+(.+)$/i.exec(restaurantName);
  if (dishFrom && isLikelyRestaurantName(dishFrom[2])) {
    dishName = dishFrom[1].trim();
    restaurantName = dishFrom[2].trim();
  }

  return {
    id,
    number,
    restaurantName: restaurantName || titleClean,
    dishName,
    cuisine,
    rating: extractRating(combined),
    eta: extractEta(combined),
    price: extractPrice(combined),
    dietaryTags: extractDietaryTags(combined),
    highlights: highlights && highlights !== dishName ? highlights : undefined,
    note,
  };
}

function parseBlocks(raw: string): ParsedBlock[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: ParsedBlock[] = [];
  let i = 0;
  let cardSeed = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (/^([-*_]){3,}$/.test(trimmed)) {
      blocks.push({ type: 'divider' });
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: stripMd(headingMatch[2]),
      });
      i += 1;
      continue;
    }

    // Group consecutive numbered items
    if (/^(\d+)[.)]\s+(.+)$/.test(trimmed)) {
      const groupCards: RecommendationCardData[] = [];
      const fallbackItems: string[] = [];
      let allCards = true;

      while (i < lines.length) {
        const curTrimmed = lines[i].trim();
        const nm = /^(\d+)[.)]\s+(.+)$/.exec(curTrimmed);
        if (!nm) break;

        const number = nm[1];
        const title = nm[2].trim();
        const details: string[] = [];
        i += 1;

        while (i < lines.length) {
          const nextLine = lines[i];
          const nextTrimmed = nextLine.trim();
          if (!nextTrimmed) {
            const lookahead = lines[i + 1]?.trim() ?? '';
            if (/^[-*•]\s+/.test(lookahead) && /^\s+/.test(lines[i + 1] ?? '')) {
              i += 1;
              continue;
            }
            if (/^(\d+)[.)]\s+/.test(lookahead)) {
              i += 1;
            }
            break;
          }
          const subBullet = /^[-*•]\s+(.+)$/.exec(nextTrimmed);
          if (subBullet) {
            details.push(subBullet[1].trim());
            i += 1;
            continue;
          }
          if (/^\s{2,}\S/.test(nextLine) && !/^\d+[.)]\s+/.test(nextTrimmed)) {
            details.push(nextTrimmed);
            i += 1;
            continue;
          }
          break;
        }

        const parsed = parseStructuredCard(title, details, `num-${cardSeed++}`, number);
        if (parsed) {
          groupCards.push(parsed);
        } else {
          allCards = false;
          fallbackItems.push(details.length > 0 ? `${title} — ${details.join(' · ')}` : title);
        }
      }

      if (groupCards.length > 0 && allCards) {
        blocks.push({ type: 'recommendations', cards: groupCards });
      } else {
        if (groupCards.length > 0) {
          blocks.push({ type: 'recommendations', cards: groupCards });
        }
        if (fallbackItems.length > 0) {
          blocks.push({ type: 'bullet-list', items: fallbackItems });
        }
      }
      continue;
    }

    // Group bullet items; promote to recommendation cards if entries contain rating/ETA/restaurant metadata
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      const bulletCards: RecommendationCardData[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const bulletMatch = /^[-*•]\s+(.+)$/.exec(cur);
        if (!bulletMatch) break;
        const body = bulletMatch[1].trim();
        items.push(body);
        const maybeCard = parseStructuredCard(body, [], `bul-${cardSeed++}`);
        if (maybeCard) bulletCards.push(maybeCard);
        i += 1;
      }
      if (bulletCards.length > 0 && bulletCards.length === items.length) {
        blocks.push({ type: 'recommendations', cards: bulletCards });
      } else {
        blocks.push({ type: 'bullet-list', items });
      }
      continue;
    }

    // Collect contiguous plain lines into one paragraph
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^([-*_]){3,}$/.test(cur) ||
        /^(#{1,4})\s+/.test(cur) ||
        /^(\d+)[.)]\s+/.test(cur) ||
        /^[-*•]\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }

    const joined = paraLines.join('\n');
    const inlineParsed = parseInlineRecommendations(joined, cardSeed++);
    if (inlineParsed) {
      if (inlineParsed.lead) {
        blocks.push({ type: 'paragraph', text: inlineParsed.lead });
      }
      blocks.push({ type: 'recommendations', cards: inlineParsed.cards });
      if (inlineParsed.trail) {
        blocks.push({ type: 'paragraph', text: inlineParsed.trail });
      }
    } else {
      blocks.push({ type: 'paragraph', text: joined });
    }
  }

  return blocks;
}

interface ChatMessageBodyProps {
  content: string;
  onViewMenu?: (restaurantName: string) => void;
}

/**
 * Formats assistant messages cleanly: renders Markdown safely without raw syntax,
 * and upgrades both numbered and unnumbered restaurant/dish suggestions into
 * interactive recommendation cards with a View Menu action.
 */
export function ChatMessageBody({ content, onViewMenu }: ChatMessageBodyProps) {
  const blocks = parseBlocks(content);

  if (blocks.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3.5 text-[14px] leading-[1.65] text-[#2a153a] max-w-[70ch]">
      {blocks.map((block, idx) => {
        if (block.type === 'divider') {
          return <hr key={`hr-${idx}`} className="border-[#ead8f5] my-2" />;
        }

        if (block.type === 'heading') {
          const sizeClass =
            block.level === 1
              ? 'text-[15.5px] font-bold tracking-tight text-[#251234]'
              : 'text-[14px] font-bold tracking-tight text-[#431d63]';
          return (
            <h3 key={`h-${idx}`} className={sizeClass}>
              {block.text}
            </h3>
          );
        }

        if (block.type === 'recommendations' && block.cards && block.cards.length > 0) {
          const gridClass =
            block.cards.length >= 2
              ? 'grid grid-cols-1 sm:grid-cols-2 gap-3'
              : 'grid grid-cols-1 gap-3';
          return (
            <div key={`recs-${idx}`} className={gridClass}>
              {block.cards.map((card) => (
                <article
                  key={card.id}
                  data-recommendation-card="true"
                  className="group relative flex flex-col justify-between gap-3 rounded-2xl border border-[#e3cbf3] bg-gradient-to-br from-white via-[#fdf8ff] to-[#fff5fa] p-4 shadow-[0_12px_28px_-18px_rgba(116,42,163,0.38)] hover:border-[#c38ce8] hover:shadow-[0_18px_36px_-18px_rgba(147,51,184,0.45)] transition-all"
                >
                  <div className="space-y-2.5 min-w-0">
                    {/* Restaurant Title & Optional Number */}
                    <div className="flex items-start gap-2.5">
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#7e3af2] via-[#b443b8] to-[#ec4899] text-[11px] font-bold text-white shadow-sm shadow-[#7e3af2]/25">
                        {card.number ?? <UtensilsCrossed className="h-3.5 w-3.5" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <h4 className="text-[14.5px] font-bold text-[#251234] leading-snug truncate">
                          {card.restaurantName}
                        </h4>
                        {card.cuisine && (
                          <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#8b4ba8] truncate">
                            {card.cuisine}
                          </p>
                        )}
                      </div>
                      {card.price && (
                        <span className="shrink-0 rounded-lg bg-[#f6eafe] border border-[#e3cdf5] px-2 py-0.5 text-xs font-bold text-[#5d2687] tabular-nums">
                          {card.price}
                        </span>
                      )}
                    </div>

                    {/* Dish Name */}
                    {card.dishName && (
                      <p className="text-[13px] font-semibold text-[#54236f] leading-snug">
                        {card.dishName}
                      </p>
                    )}

                    {/* Meta Row: Rating & ETA */}
                    {(card.rating || card.eta) && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-[#5c4070] tabular-nums">
                        {card.rating && (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-amber-50 border border-amber-200/80 px-2 py-0.5 text-amber-900 font-semibold">
                            <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                            {card.rating}
                          </span>
                        )}
                        {card.eta && (
                          <span className="inline-flex items-center gap-1 text-[#5c4070]">
                            <Clock className="h-3.5 w-3.5 text-[#a044a8]" />
                            {card.eta}
                          </span>
                        )}
                      </div>
                    )}

                    {/* Dietary Safety Line */}
                    {card.dietaryTags.length > 0 && (
                      <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-emerald-800">
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                        <span className="truncate">{card.dietaryTags.join(' · ')}</span>
                      </div>
                    )}

                    {/* Extra highlights or notes */}
                    {card.highlights && (
                      <p className="text-xs text-[#694c7e] leading-snug">
                        <span className="font-semibold text-[#47255f]">Also popular:</span>{' '}
                        {card.highlights}
                      </p>
                    )}
                    {card.note && (
                      <p className="text-xs text-[#694c7e] leading-snug">{card.note}</p>
                    )}
                  </div>

                  {/* Card Footer Action */}
                  {onViewMenu && (
                    <div className="pt-2 border-t border-[#efe2f7]">
                      <button
                        type="button"
                        onClick={() => onViewMenu(card.restaurantName)}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#5b21b6] via-[#9333ea] to-[#db2777] px-3 py-2 text-xs font-semibold text-white shadow-sm shadow-[#9333ea]/25 hover:opacity-95 transition-opacity cursor-pointer"
                      >
                        <span>View Menu</span>
                        <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          );
        }

        if (block.type === 'bullet-list') {
          return (
            <ul key={`ul-${idx}`} className="space-y-1.5 pl-1">
              {(block.items ?? []).map((item, iIdx) => (
                <li
                  key={`li-${idx}-${iIdx}`}
                  className="relative pl-4 text-[13.5px] text-[#3f2352] leading-relaxed before:absolute before:left-0.5 before:top-[0.62em] before:h-1.5 before:w-1.5 before:rounded-full before:bg-gradient-to-br before:from-[#9333ea] before:to-[#ec4899]"
                >
                  {renderInline(item, `li-${idx}-${iIdx}`)}
                </li>
              ))}
            </ul>
          );
        }

        const lines = (block.text ?? '').split('\n');
        return (
          <p key={`p-${idx}`} className="text-[14px] leading-[1.68] text-[#2a153a]">
            {lines.map((line, lIdx) => (
              <Fragment key={`pl-${idx}-${lIdx}`}>
                {lIdx > 0 && <br />}
                {renderInline(line, `p-${idx}-${lIdx}`)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
