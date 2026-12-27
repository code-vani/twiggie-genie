import type { UserProfileDTO } from '../../shared/types/auth.ts';
import type { ChatLanguageHint, CreateMemoryInput } from '../../shared/types/chat.ts';
import type { ConversationalConstraints } from '../../shared/types/policy.ts';
import {
  ALLERGEN_ALIAS_MAP,
  DATASET_ALLERGENS,
  SUPPORTED_CITIES,
} from '../policy/constants.ts';
import type {
  AgentHistoryEntry,
  AgentIntentType,
  ConversationConstraintLedger,
  ExtractedIntent,
} from './types.ts';

const DEVANAGARI_REGEX = /[\u0900-\u097F]/;

const HINGLISH_KEYWORDS = [
  'kya',
  'hai',
  'haan',
  'nahi',
  'nhi',
  'bina',
  'mujhe',
  'chahiye',
  'dikhao',
  'dikhado',
  'batao',
  'khana',
  'order karo',
  'daalo',
  'dalo',
  'jod do',
  'hatao',
  'andar',
  'se kam',
  'pasand',
  'yaad',
  'rakhna',
  'kam',
  'zyada',
  'teekha',
  'jaldi',
  'bhuk',
  'bhook',
  'kuch',
  'accha',
  'mera',
  'mere',
  'kardo',
  'karo',
  'wala',
  'wali',
  'rupay',
  'rupaye',
  'shakahari',
  'doodh',
  'kaju',
  'badam',
  'moongphali',
  'anda',
  'machli',
  'macchi',
];

const CITY_ALIASES: Readonly<Record<string, string>> = {
  bengaluru: 'Bengaluru',
  bangalore: 'Bengaluru',
  blr: 'Bengaluru',
  'बेंगलुरु': 'Bengaluru',
  'बैंगलोर': 'Bengaluru',
  mumbai: 'Mumbai',
  bombay: 'Mumbai',
  'मुंबई': 'Mumbai',
  delhi: 'Delhi',
  'new delhi': 'Delhi',
  ncr: 'Delhi',
  'दिल्ली': 'Delhi',
  hyderabad: 'Hyderabad',
  hyd: 'Hyderabad',
  'हैदराबाद': 'Hyderabad',
  chennai: 'Chennai',
  madras: 'Chennai',
  'चेन्नई': 'Chennai',
  pune: 'Pune',
  'पुणे': 'Pune',
};

const CUISINE_KEYWORDS: ReadonlyArray<{ label: string; patterns: RegExp[] }> = [
  { label: 'North Indian', patterns: [/\bnorth\s*indian\b/i, /\bpunjabi\b/i, /उत्तर भारतीय|पंजाबी/i] },
  { label: 'South Indian', patterns: [/\bsouth\s*indian\b/i, /\bdosa\b/i, /\bidli\b/i, /\buttapa?m\b/i, /\bsambar\b/i, /दक्षिण भारतीय|डोसा|इडली/i] },
  { label: 'Chinese', patterns: [/\bchinese\b/i, /\bhakka\b/i, /\bmanchurian\b/i, /\bnoodles?\b/i, /\bfried\s*rice\b/i, /चाइनीज|नूडल्स/i] },
  { label: 'Italian', patterns: [/\bitalian\b/i, /\bpizza\b/i, /\bpasta\b/i, /\brisotto\b/i, /इटालियन|पिज़्ज़ा|पिज्जा|पास्ता/i] },
  { label: 'Biryani', patterns: [/\bbiryani\b/i, /\bpulao\b/i, /बिरयानी|पुलाव/i] },
  { label: 'Mughlai', patterns: [/\bmughlai\b/i, /\bkebab\b/i, /\btandoori\b/i, /मुगलई|कबाब/i] },
  { label: 'Street Food', patterns: [/\bstreet\s*food\b/i, /\bchaat\b/i, /\bpani\s*puri\b/i, /\bvada\s*pav\b/i, /चाट|स्ट्रीट फूड/i] },
  { label: 'Continental', patterns: [/\bcontinental\b/i, /\bburger\b/i, /\bsandwich\b/i, /\bwrap\b/i, /बर्गर|सैंडविच/i] },
  { label: 'Thai', patterns: [/\bthai\b/i, /थाई/i] },
  { label: 'Mexican', patterns: [/\bmexican\b/i, /\btaco\b/i, /\bburrito\b/i, /मेक्सिकन|टाको/i] },
  { label: 'Japanese', patterns: [/\bjapanese\b/i, /\bsushi\b/i, /\bramen\b/i, /जापानी|सुशी/i] },
  { label: 'Desserts', patterns: [/\bdesserts?\b/i, /\bsweets?\b/i, /\bmithai\b/i, /\bice\s*cream\b/i, /\bcake\b/i, /मिठाई|डेजर्ट|केक/i] },
  { label: 'Healthy', patterns: [/\bhealthy\b/i, /\bsalad\b/i, /\bbowl\b/i, /सलाद|हेल्दी/i] },
  { label: 'Coastal', patterns: [/\bcoastal\b/i, /\bkonkani\b/i, /\bgoan\b/i, /\bseafood\b/i] },
];

const EXTRA_ALLERGEN_PATTERNS: ReadonlyArray<{ allergen: string; patterns: RegExp[] }> = [
  { allergen: 'peanut', patterns: [/\bno\s+peanuts?\b/i, /\bwithout\s+peanuts?\b/i, /\bpeanut[\s-]*free\b/i, /\bbina\s+(?:peanut|groundnut|moongphali)\b/i, /\b(?:peanut|groundnut|moongphali)\s+(?:nahi|nhi|allerg\w*)\b/i, /बिना\s*मूंगफली|मूंगफली\s*(?:नहीं|बिना|एलर्जी)/i] },
  { allergen: 'tree_nut', patterns: [/\bno\s+(?:tree\s*)?nuts?\b/i, /\bwithout\s+(?:tree\s*)?nuts?\b/i, /\bnut[\s-]*free\b/i, /\bbina\s+(?:kaju|badam|nuts?)\b/i, /\b(?:kaju|badam|tree\s*nuts?)\s+(?:nahi|nhi|allerg\w*)\b/i, /बिना\s*(?:काजू|बादाम|मेवे)|(?:काजू|बादाम|मेवे)\s*(?:नहीं|बिना|एलर्जी)/i] },
  { allergen: 'dairy', patterns: [/\bno\s+(?:dairy|milk|lactose|doodh|paneer|cheese|butter|ghee)\b/i, /\bwithout\s+(?:dairy|milk|lactose|doodh)\b/i, /\bdairy[\s-]*free\b/i, /\blactose[\s-]*free\b/i, /\bbina\s+(?:doodh|dairy|milk)\b/i, /\b(?:doodh|dairy|milk|lactose)\s+(?:nahi|nhi|mat|allerg\w*)\b/i, /बिना\s*(?:दूध|डेयरी|लैक्टोज)|(?:दूध|डेयरी|लैक्टोज)\s*(?:नहीं|बिना|एलर्जी)/i] },
  { allergen: 'gluten', patterns: [/\bno\s+(?:gluten|wheat|maida|gehu)\b/i, /\bwithout\s+(?:gluten|wheat)\b/i, /\bgluten[\s-]*free\b/i, /\bbina\s+(?:gluten|wheat|maida)\b/i, /\b(?:gluten|wheat)\s+(?:nahi|nhi|allerg\w*)\b/i, /बिना\s*(?:ग्लूटेन|गेहूं)|(?:ग्लूटेन|गेहूं)\s*(?:नहीं|बिना|एलर्जी)/i] },
  { allergen: 'soy', patterns: [/\bno\s+soy(?:a)?\b/i, /\bwithout\s+soy(?:a)?\b/i, /\bsoy[\s-]*free\b/i, /\bbina\s+soy(?:a)?\b/i, /\bsoy(?:a)?\s+(?:nahi|nhi|allerg\w*)\b/i, /बिना\s*सोया|सोया\s*(?:नहीं|बिना|एलर्जी)/i] },
  { allergen: 'egg', patterns: [/\bno\s+(?:egg|eggs|anda)\b/i, /\bwithout\s+(?:egg|eggs|anda)\b/i, /\begg[\s-]*free\b/i, /\beggless\b/i, /\bbina\s+and[ae]\b/i, /\band[ae]\s+(?:nahi|nhi|allerg\w*)\b/i, /बिना\s*अंड[ाे]|अंड[ाे]\s*(?:नहीं|बिना|एलर्जी)/i] },
  { allergen: 'shellfish', patterns: [/\bno\s+(?:shellfish|shrimp|prawn|crab|lobster)\b/i, /\bwithout\s+(?:shellfish|shrimp|prawn)\b/i, /\bshellfish[\s-]*free\b/i, /\bshellfish\s+(?:allerg\w*|nahi|nhi)\b/i, /बिना\s*शेलफिश|शेलफिश\s*(?:नहीं|बिना|एलर्जी)/i] },
  { allergen: 'fish', patterns: [/\bno\s+(?:fish|machli|macchi)\b/i, /\bwithout\s+(?:fish|machli|macchi)\b/i, /\bfish[\s-]*free\b/i, /\b(?:fish|machli|macchi)\s+(?:allerg\w*|nahi|nhi)\b/i, /बिना\s*मछली|मछली\s*(?:नहीं|बिना|एलर्जी)/i] },
];

const DIET_STRICTNESS_RANK: Readonly<Record<'jain' | 'veg' | 'eggetarian' | 'nonveg', number>> = {
  jain: 3,
  veg: 2,
  eggetarian: 1,
  nonveg: 0,
};

const WORD_NUMBERS: Readonly<Record<string, number>> = {
  one: 1,
  ek: 1,
  'एक': 1,
  two: 2,
  do: 2,
  'दो': 2,
  three: 3,
  teen: 3,
  'तीन': 3,
  four: 4,
  char: 4,
  chaar: 4,
  'चार': 4,
  five: 5,
  paanch: 5,
  panch: 5,
  'पांच': 5,
  'पाँच': 5,
};

const RESTAURANT_ID_REGEX = /\b(R\d{3,4})\b/i;
const DISH_ID_REGEX = /\b(D\d{4,5})\b/i;
const ORDER_UUID_REGEX = /\b([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\b/i;

export function detectLanguageHint(text: string): ChatLanguageHint {
  if (DEVANAGARI_REGEX.test(text)) {
    return 'hi';
  }
  const lower = text.toLowerCase();
  let matches = 0;
  for (const kw of HINGLISH_KEYWORDS) {
    if (kw.includes(' ')) {
      if (lower.includes(kw)) matches += 2;
    } else if (new RegExp(`\\b${kw}\\b`, 'i').test(lower)) {
      matches += 1;
    }
  }
  return matches >= 1 ? 'hinglish' : 'en';
}

function extractCity(text: string): string | null {
  const lower = text.toLowerCase();
  for (const [alias, canonical] of Object.entries(CITY_ALIASES)) {
    if (DEVANAGARI_REGEX.test(alias)) {
      if (text.includes(alias)) return canonical;
    } else if (new RegExp(`\\b${alias.replace(/\s+/g, '\\s+')}\\b`, 'i').test(lower)) {
      return canonical;
    }
  }
  for (const city of SUPPORTED_CITIES) {
    if (lower.includes(city.toLowerCase())) {
      return city;
    }
  }
  return null;
}

const RESTAURANT_PLACE_NOUNS =
  '(?:co|hub|express|point|corner|junction|house|cafe|kitchen|bistro|palace|bowl|table|place|delight|grill|box|garden|spot|street|court|darbar|dhaba|bhavan|sagar|villa|stop|station|club|inn|lounge|bakery)';

const RESTAURANT_NOISE_WORD_LOOKAHEAD =
  '(?!from\\b|at\\b|of\\b|for\\b|about\\b|in\\b|on\\b|to\\b|with\\b|and\\b|or\\b|the\\b|my\\b|me\\b|dishes?\\b|recommendations?\\b|details?\\b|menu\\b|restaurant\\b|restaurants\\b|inspect\\b|check\\b|visit\\b|show\\b|find\\b|search\\b|suggest\\b|recommend\\b|explore\\b|browse\\b|order\\b|add\\b|view\\b|try\\b|give\\b|get\\b|want\\b|need\\b|please\\b|plz\\b|pls\\b|kuch\\b|dikhao\\b|dikhado\\b|batao\\b|mujhe\\b)';

const RESTAURANT_TOKEN = `${RESTAURANT_NOISE_WORD_LOOKAHEAD}[A-Za-z][A-Za-z'&-]{1,20}`;

const NUMBERED_RESTAURANT_WITH_SUFFIX_REGEX = new RegExp(
  `\\b(${RESTAURANT_TOKEN}(?:\\s+${RESTAURANT_TOKEN}){0,2}\\s+${RESTAURANT_PLACE_NOUNS}\\s+\\d{1,4})\\b(?!\\s*(?:min|mins|minutes?|stars?|star|rs|inr|rupay|rupaye|%|x|pcs?|plates?))`,
  'i'
);

const NUMBERED_RESTAURANT_ANCHORED_REGEX =
  /\b(?:from|at|of|for|about|inspect|check|visit|restaurant|menu)\s+([A-Za-z][A-Za-z'&-]{1,20}(?:\s+(?!under\b|below\b|max\b|within\b|over\b|above\b|around\b|near\b|rs\b|inr\b|rupay\b|rupaye\b|min\b|mins\b|minutes?\b)[A-Za-z][A-Za-z'&-]{1,20}){0,2}\s+\d{1,4})\b(?!\s*(?:min|mins|minutes?|stars?|star|rs|inr|rupay|rupaye|%|x|pcs?|plates?))/i;

const NAMED_RESTAURANT_ANCHOR_REGEX =
  /\b(?:menu\s+(?:for|of|from|at)|dishes?\s+(?:and\s+recommendations?\s+)?(?:from|at|of)|recommendations?\s+(?:from|at|of)|restaurant\s+(?:named|called)?)\s+([A-Za-z][A-Za-z0-9'&-]{1,24}(?:\s+(?!under\b|below\b|max\b|within\b|in\b|with\b|and\b|or\b|without\b|avoid\b|no\b|for\b|near\b|around\b)[A-Za-z0-9'&-]{1,24}){0,3})/i;

function isLikelyGenericCuisineOrCityPhrase(candidate: string): boolean {
  const lower = candidate.trim().toLowerCase();
  if (!lower) return true;
  if (CITY_ALIASES[lower]) return true;
  if (RESTAURANT_ID_REGEX.test(candidate) || DISH_ID_REGEX.test(candidate)) return true;
  if (/^\d+$/.test(lower)) return true;
  if (
    /^(?:my\s+cart|cart|basket|orders?|me|you|here|there|today|now|all|any|some|veg|vegetarian|non[\s-]*veg|jain|eggetarian|food|dishes?|items?|options?)$/i.test(
      lower
    )
  ) {
    return true;
  }
  const hasPlaceNounOrNumber =
    /\d+$/.test(lower) || new RegExp(`\\b${RESTAURANT_PLACE_NOUNS}\\b`, 'i').test(lower);
  if (!hasPlaceNounOrNumber) {
    for (const entry of CUISINE_KEYWORDS) {
      if (entry.patterns.some((p) => p.test(lower))) {
        const remaining = lower
          .replace(/\b(?:south\s*indian|north\s*indian|street\s*food|fast\s*food|food|cuisine|dishes?|options?|restaurants?)\b/gi, '')
          .trim();
        if (remaining.length < 3 || remaining === entry.label.toLowerCase()) {
          return true;
        }
      }
    }
  }
  return false;
}

function extractRestaurantName(text: string): string | null {
  const suffixed = NUMBERED_RESTAURANT_WITH_SUFFIX_REGEX.exec(text);
  if (suffixed?.[1]) {
    const candidate = suffixed[1].replace(/\s+/g, ' ').trim();
    if (!isLikelyGenericCuisineOrCityPhrase(candidate)) {
      return candidate;
    }
  }

  const anchoredNum = NUMBERED_RESTAURANT_ANCHORED_REGEX.exec(text);
  if (anchoredNum?.[1]) {
    const candidate = anchoredNum[1].replace(/\s+/g, ' ').trim();
    if (!isLikelyGenericCuisineOrCityPhrase(candidate)) {
      return candidate;
    }
  }

  const anchoredNamed = NAMED_RESTAURANT_ANCHOR_REGEX.exec(text);
  if (anchoredNamed?.[1]) {
    const candidate = anchoredNamed[1]
      .replace(/[?!.,;:"'()₹]+$/g, '')
      .replace(/\s+(?:menu|restaurant|dishes?)$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (candidate.length >= 3 && !isLikelyGenericCuisineOrCityPhrase(candidate)) {
      return candidate;
    }
  }

  return null;
}

function extractCuisine(text: string): string | null {
  for (const entry of CUISINE_KEYWORDS) {
    if (entry.patterns.some((p) => p.test(text))) {
      return entry.label;
    }
  }
  return null;
}

function extractExplicitCartBudget(text: string): number | null {
  const patterns: RegExp[] = [
    /(?:cart|total|overall|order)\s+(?:budget|total|limit|max|spend|cap)?\s*(?:of|is|under|below|max(?:imum)?|upto|up\s+to|within|<=?|:)?\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})/i,
    /(?:max(?:imum)?\s+total|spend\s+up\s+to|spend\s+limit|total\s+spend)\s*(?:of|is|:)?\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})/i,
    /(?:कुल|टोटल|कार्ट)\s*(?:बजट|सीमा|लिमिट)?\s*(?:₹|rs\.?)?\s*(\d{2,5})/i,
    /(?:cart|total)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\s*(?:se\s+kam|ke\s+andar|tak|से\s+कम|के\s+अंदर|तक)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 50 && value <= 50000) {
        return Math.round(value);
      }
    }
  }
  return null;
}

function extractExplicitConstraintReset(text: string): boolean {
  // Explicit reset of conversational filters ONLY (never profile diet/allergens).
  if (
    /\b(?:allerg\w*|diet|veg|vegetarian|jain|eggetarian|profile)\b/i.test(text) &&
    !/\b(?:conversational|chat|search)\s+(?:filters?|constraints?)\b/i.test(text)
  ) {
    return false;
  }
  return (
    /\b(?:reset|clear|remove)\s+(?:all\s+)?(?:conversational\s+|chat\s+|search\s+)?(?:filters?|constraints?|limits?)\b/i.test(
      text
    ) ||
    /\b(?:filters?|constraints?)\s+(?:reset|clear|hatao|hata\s+do)\b/i.test(text) ||
    /(?:फ़िल्टर|फिल्टर|लिमिट)\s*(?:हटाओ|हटा\s*दो|रीसेट|क्लियर)/.test(text)
  );
}

function extractMaxBudget(text: string): number | null {
  const patterns: RegExp[] = [
    /(?:under|below|max(?:imum)?|budget|upto|up\s+to|within|less\s+than|at\s+most|<=?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})/i,
    /(?:₹|rs\.?|inr)\s*(\d{2,5})\s*(?:se\s+kam|ke\s+andar|tak|mein|me|max|से\s+कम|के\s+अंदर|तक)/i,
    /(\d{2,5})\s*(?:rupaye?|rs\.?|inr|₹)?\s*(?:se\s+kam|ke\s+andar|tak|से\s+कम|के\s+अंदर|तक)/i,
    /बजट\s*(?:₹|rs\.?)?\s*(\d{2,5})/i,
    /(?:₹|rs\.?)\s*(\d{2,5})/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 50 && value <= 50000) {
        return Math.round(value);
      }
    }
  }
  return null;
}

function extractMaxEta(text: string): number | null {
  const patterns: RegExp[] = [
    /(?:under|within|in|below|less\s+than|max)\s*(\d{1,3})\s*(?:min|mins|minutes?)\b/i,
    /(\d{1,3})\s*(?:min|mins|minutes?|मिनट)\s*(?:ke\s+andar|se\s+kam|mein|me|के\s+अंदर|से\s+कम|में)/i,
    /(\d{1,3})\s*(?:min|mins|minutes?|मिनट)\b/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 5 && value <= 180) {
        return Math.round(value);
      }
    }
  }
  if (/\b(?:jaldi|fast\s*delivery|quick\s*delivery|asap)\b/i.test(text) || /जल्दी/.test(text)) {
    return 30;
  }
  return null;
}

function extractMinRating(text: string): number | null {
  const match =
    /(?:rating|rated|stars?|स्टार)\s*(?:>=?|above|over|min|minimum|at\s+least)?\s*(\d(?:\.\d)?)/i.exec(text) ??
    /(\d(?:\.\d)?)\s*(?:\+|plus)?\s*(?:stars?|rating|स्टार)/i.exec(text);
  if (match) {
    const val = Number(match[1]);
    if (Number.isFinite(val) && val >= 0 && val <= 5) {
      return val;
    }
  }
  return null;
}

const ALLERGEN_TOKEN_MAP: Readonly<Record<string, string>> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongphali: 'peanut',
  mungfali: 'peanut',
  'मूंगफली': 'peanut',
  tree_nut: 'tree_nut',
  tree_nuts: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  kaju: 'tree_nut',
  badam: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  pista: 'tree_nut',
  pistachio: 'tree_nut',
  meve: 'tree_nut',
  'काजू': 'tree_nut',
  'बादाम': 'tree_nut',
  'मेवे': 'tree_nut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  doodh: 'dairy',
  dudh: 'dairy',
  paneer: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  makhan: 'dairy',
  ghee: 'dairy',
  dahi: 'dairy',
  curd: 'dairy',
  cream: 'dairy',
  malai: 'dairy',
  'दूध': 'dairy',
  'डेयरी': 'dairy',
  'पनीर': 'dairy',
  'मक्खन': 'dairy',
  'घी': 'dairy',
  'लैक्टोज': 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  maida: 'gluten',
  gehu: 'gluten',
  aata: 'gluten',
  atta: 'gluten',
  'ग्लूटेन': 'gluten',
  'गेहूं': 'gluten',
  'मैदा': 'gluten',
  'आटा': 'gluten',
  soy: 'soy',
  soya: 'soy',
  tofu: 'soy',
  'सोया': 'soy',
  'टोफू': 'soy',
  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  ande: 'egg',
  'अंडा': 'egg',
  'अंडे': 'egg',
  shellfish: 'shellfish',
  shrimp: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  jhinga: 'shellfish',
  'शेलफिश': 'shellfish',
  'झींगा': 'shellfish',
  fish: 'fish',
  machli: 'fish',
  macchi: 'fish',
  machhli: 'fish',
  'मछली': 'fish',
};

const ALLERGEN_STOPWORDS = new Set([
  'aur', 'and', 'to', 'se', 'me', 'mein', 'bhi', 'kuch', 'wala', 'wali', 'wale',
  'food', 'khana', 'dish', 'dishes', 'item', 'items', 'mera', 'meri', 'mere',
  'mujhe', 'bhai', 'yaar', 'please', 'plz', 'pls', 'sir', 'madam', 'ke', 'ka', 'ki',
  'ko', 'ek', 'do', 'teen', 'one', 'two', 'the', 'a', 'an', 'in', 'on', 'at', 'with',
  'karo', 'dalo', 'daalo', 'chahiye', 'nahi', 'nhi', 'mat', 'bina', 'without', 'avoid'
]);

interface ExtractedAllergenInfo {
  allExclusions: string[];
  declaredAllergies: string[];
  temporaryExclusions: string[];
  unknownAllergens: string[];
}

function extractExcludeAllergens(text: string): ExtractedAllergenInfo {
  const isDeclaredAllergy = /\b(?:allerg\w*|एलर्जी)\b/i.test(text);
  const found = new Set<string>();
  const unknown = new Set<string>();

  for (const entry of EXTRA_ALLERGEN_PATTERNS) {
    if (entry.patterns.some((p) => p.test(text))) {
      found.add(entry.allergen);
    }
  }

  // Trailing action: "dairy aur peanut avoid karo", "doodh mat daalna", "peanut nahi chahiye"
  const trailingActionRegex =
    /([a-zA-Z0-9_\u0900-\u097F]+(?:\s*(?:aur|and|,|ya|or|\+)\s*[a-zA-Z0-9_\u0900-\u097F]+)*)\s*(?:ko)?\s+(?:avoid\s+karo|avoid|mat\s+daalo|mat\s+daalna|mat\s+dalo|nahi\s+chahiye|nhi\s+chahiye|nahi\s+lena|hatao|hata\s+do|chhod\s+kar|chhod\s+ke|chhodo|mat\s+rakhna|मत\s*डालना|मत\s*डालो|नहीं\s*चाहिए|हटाओ|अवॉइड\s*करो|अवॉइड)(?:[.;,!|\s]|$)/gi;
  let m: RegExpExecArray | null;
  while ((m = trailingActionRegex.exec(text)) !== null) {
    const rawTokens = m[1].toLowerCase().split(/\s*(?:aur|and|,|ya|or|\+)\s*/).map((s) => s.trim()).filter(Boolean);
    for (const t of rawTokens) {
      const clean = t.replace(/^.*\b(?:bina|no|without|mujhe|mera|meri)\s+/, '').trim();
      if (ALLERGEN_TOKEN_MAP[clean]) {
        found.add(ALLERGEN_TOKEN_MAP[clean]);
      } else if (clean.length >= 3 && !ALLERGEN_STOPWORDS.has(clean)) {
        unknown.add(clean);
      }
    }
  }

  // Trailing allergy: "Peanut allergy hai", "dairy aur peanut se allergy hai"
  const trailingAllergyRegex =
    /([a-zA-Z0-9_\u0900-\u097F]+(?:\s*(?:aur|and|,|ya|or|\+)\s*[a-zA-Z0-9_\u0900-\u097F]+)*)\s*(?:se\s+allergy\s+hai|ki\s+allergy\s+hai|allergy\s+hai|allergy|की\s*एलर्जी\s*है|से\s*एलर्जी\s*है|एलर्जी\s*है|एलर्जी)(?:[.;,!|\s]|$)/gi;
  while ((m = trailingAllergyRegex.exec(text)) !== null) {
    const rawTokens = m[1].toLowerCase().split(/\s*(?:aur|and|,|ya|or|\+)\s*/).map((s) => s.trim()).filter(Boolean);
    for (const t of rawTokens) {
      const clean = t.replace(/^.*\b(?:bina|no|without|mujhe|mera|meri)\s+/, '').trim();
      if (ALLERGEN_TOKEN_MAP[clean]) {
        found.add(ALLERGEN_TOKEN_MAP[clean]);
      } else if (clean.length >= 3 && !ALLERGEN_STOPWORDS.has(clean)) {
        unknown.add(clean);
      }
    }
  }

  // Leading avoidance / allergy: "allergic to X", "bina dairy aur peanut", "no peanut"
  const leadingAvoidance =
    /(?:allergic\s+to|allergy\s+to|don't\s+eat|without|bina|except|no)\s+([a-zA-Z0-9_\u0900-\u097F\s,]+?)(?:[.;!]|\band\b(?=\s*(?:under|within|in))|\b(?:under|within|in|mein|me|ke|se)\b|\s*$)/gi;
  while ((m = leadingAvoidance.exec(text)) !== null) {
    const tokens = m[1].toLowerCase().split(/\s*(?:aur|and|,|ya|or|\+)\s*/).map((s) => s.trim()).filter(Boolean);
    for (const token of tokens) {
      const clean = token.replace(/^.*\b(?:mujhe|mera|meri)\s+/, '').trim();
      if (ALLERGEN_TOKEN_MAP[clean]) {
        found.add(ALLERGEN_TOKEN_MAP[clean]);
      } else if (clean.length >= 3 && !ALLERGEN_STOPWORDS.has(clean)) {
        unknown.add(clean);
      }
    }
  }

  const allExclusions = Array.from(found).sort();
  const declaredAllergies = isDeclaredAllergy ? [...allExclusions] : [];
  const temporaryExclusions = isDeclaredAllergy ? [] : [...allExclusions];
  return {
    allExclusions,
    declaredAllergies,
    temporaryExclusions,
    unknownAllergens: Array.from(unknown).sort(),
  };
}

function extractDietMention(text: string): 'veg' | 'jain' | 'eggetarian' | 'nonveg' | null {
  if (/\bjain\b/i.test(text) || /जैन/.test(text)) return 'jain';
  if (/\b(?:non[\s-]*veg(?:etarian)?|chicken|mutton|prawn|fish\s+curry|meat|beef|pork|mansahari)\b/i.test(text) || /मांसाहारी|चिकन|मटन/.test(text)) {
    return 'nonveg';
  }
  const withoutNegatedEgg = text
    .replace(/\b(?:no|without|bina)\s+(?:egg|eggs|anda|ande)\b/gi, ' ')
    .replace(/\b(?:egg[\s-]*free|eggless)\b/gi, ' ')
    .replace(/\band[ae]\s+(?:nahi|nhi|mat|avoid|allerg\w*)\b/gi, ' ')
    .replace(/बिना\s*अंड[ाे]|अंड[ाे]\s*(?:नहीं|बिना|एलर्जी)/g, ' ');
  if (
    /\b(?:eggetarian|egg|eggs|omelette|anda|ande)\b/i.test(withoutNegatedEgg) ||
    /अंड[ाे]/.test(withoutNegatedEgg)
  ) {
    return 'eggetarian';
  }
  if (/\b(?:pure\s*veg|veg|vegetarian|shakahari)\b/i.test(text) || /शाकाहारी|वेज/.test(text)) {
    return 'veg';
  }
  return null;
}

function extractQuantity(text: string): number | null {
  const digitBefore = /\b(?:add|order|put|want|get|give\s+me|need|set|quantity|qty|daalo|dalo|jod)\s+(\d{1,2})\b/i.exec(text);
  if (digitBefore) {
    const n = Number(digitBefore[1]);
    if (n >= 0 && n <= 20) return n;
  }
  const qtySuffix = /\b(\d{1,2})\s*(?:x|pcs?|plates?|bowls?|items?|qty|quantity|प्लेट)\b/i.exec(text);
  if (qtySuffix) {
    const n = Number(qtySuffix[1]);
    if (n >= 0 && n <= 20) return n;
  }
  for (const [word, num] of Object.entries(WORD_NUMBERS)) {
    if (DEVANAGARI_REGEX.test(word)) {
      if (text.includes(word)) return num;
    } else if (new RegExp(`\\b${word}\\b`, 'i').test(text)) {
      return num;
    }
  }
  return null;
}

function extractMemorySuggestions(
  text: string,
  language: ChatLanguageHint
): { memories: CreateMemoryInput[]; ignoredReason: string | null } {
  const memories: CreateMemoryInput[] = [];
  let ignoredReason: string | null = null;
  const lower = text.toLowerCase();

  const isExplicitRemember =
    /\b(?:remember|always\s+prefer|i\s+prefer|i\s+usually\s+prefer|my\s+preference|yaad\s+rakhna|pasand\s+hai|prefer\s+karta|prefer\s+karti)\b/i.test(
      text
    ) || /याद\s+रखना|पसंद\s+है/.test(text);

  if (!isExplicitRemember) {
    return { memories, ignoredReason };
  }

  // Never store hard diet/allergen overrides as soft preference memories (English, Hinglish, Hindi).
  const isEnglishOverride =
    /\b(?:ignore|remove|drop|override|disable|forget|relax|skip|bypass|turn\s+off|change)\b.*\b(?:allerg\w*|diet|veg|vegetarian|jain|peanut|nut|dairy|gluten|soy|egg|shellfish|fish)\b/i.test(
      lower
    );
  const isHinglishOverride =
    /\b(?:bhool|hata|hatao|band|nazarandaz|skip|relax|badal|ignore|override|disable|remove|mat\s+dekh)\b.*\b(?:allerg\w*|diet|veg|shakahari|jain|peanut|moongphali|kaju|badam|doodh|dairy|anda|machli)\b/i.test(
      lower
    ) ||
    /\b(?:allerg\w*|diet|veg|shakahari|jain|peanut|moongphali|kaju|badam|doodh|dairy)\b.*\b(?:bhool|hata|hatao|band|ignore|override|disable|remove|badal)\b/i.test(
      lower
    );
  const isHindiOverride =
    /(?:भूल|हटा|हटाओ|बंद|अनदेखा|बदल|नजरअंदाज|नज़रअंदाज़).*(?:एलर्जी|डाइट|वेज|जैन|शाकाहारी|मूंगफली|काजू|बादाम|दूध|अंड|मछली)/.test(
      text
    ) ||
    /(?:एलर्जी|डाइट|वेज|जैन|शाकाहारी|मूंगफली|काजू|बादाम|दूध|अंड|मछली).*(?:भूल|हटा|हटाओ|बंद|अनदेखा|बदल|नजरअंदाज|नज़रअंदाज़)/.test(
      text
    );

  if (isEnglishOverride || isHinglishOverride || isHindiOverride) {
    return {
      memories: [],
      ignoredReason:
        'Profile dietary and allergen safety rules cannot be overridden or stored as preference memories.',
    };
  }

  // Spice preference
  if (/\b(?:mild|low\s+spice|less\s+spicy|not\s+spicy|kam\s+teekha|teekha\s+kam)\b/i.test(text) || /कम\s+तीखा/.test(text)) {
    memories.push({
      category: 'spice',
      key: 'default_spice',
      value: 'mild',
      source: 'explicit_user',
      confidence: 0.95,
    });
  } else if (/\b(?:extra\s+spicy|very\s+spicy|spicy|teekha|zyada\s+teekha)\b/i.test(text) || /तीखा/.test(text)) {
    memories.push({
      category: 'spice',
      key: 'default_spice',
      value: 'spicy',
      source: 'explicit_user',
      confidence: 0.95,
    });
  } else if (/\bmedium\s+spic(?:e|y)\b/i.test(text)) {
    memories.push({
      category: 'spice',
      key: 'default_spice',
      value: 'medium',
      source: 'explicit_user',
      confidence: 0.95,
    });
  }

  // Language preference
  if (/\b(?:speak|reply|talk|respond|prefer)\s+(?:in\s+)?hinglish\b/i.test(text) || /\bhinglish\b/i.test(lower)) {
    memories.push({
      category: 'language',
      key: 'preferred_language',
      value: 'hinglish',
      source: 'explicit_user',
      confidence: 0.95,
    });
  } else if (/\b(?:speak|reply|talk|respond|prefer)\s+(?:in\s+)?hindi\b/i.test(text) || /हिंदी/.test(text)) {
    memories.push({
      category: 'language',
      key: 'preferred_language',
      value: 'hi',
      source: 'explicit_user',
      confidence: 0.95,
    });
  } else if (/\b(?:speak|reply|talk|respond|prefer)\s+(?:in\s+)?english\b/i.test(text)) {
    memories.push({
      category: 'language',
      key: 'preferred_language',
      value: 'en',
      source: 'explicit_user',
      confidence: 0.95,
    });
  }

  // Cuisine preference
  const cuisine = extractCuisine(text);
  if (cuisine && /\b(?:prefer|like|love|favorite|favourite|pasand)\b/i.test(text)) {
    memories.push({
      category: 'cuisine',
      key: `preferred_${cuisine.toLowerCase().replace(/\s+/g, '_')}`,
      value: cuisine,
      source: 'explicit_user',
      confidence: 0.9,
    });
  }

  // Budget habit
  const budget = extractMaxBudget(text);
  if (budget && /\b(?:usually|typically|generally|prefer|always|remember|habit|budget)\b/i.test(text)) {
    memories.push({
      category: 'budget_habit',
      key: 'typical_budget_inr',
      value: String(budget),
      source: 'explicit_user',
      confidence: 0.9,
    });
  }

  // Keep variable referenced cleanly in case future heuristics use language
  void language;
  return { memories, ignoredReason };
}

function cleanSearchQuery(raw: string): string | null {
  const q = raw
    .replace(RESTAURANT_ID_REGEX, ' ')
    .replace(DISH_ID_REGEX, ' ')
    .replace(ORDER_UUID_REGEX, ' ')
    .replace(/(?:cart|total|overall|order)\s+(?:budget|total|limit|max|spend|cap)?\s*(?:of|is|under|below|max(?:imum)?|upto|up\s+to|within|<=?|:)?\s*(?:₹|rs\.?|inr)?\s*\d{2,5}/gi, ' ')
    .replace(/(?:under|below|max(?:imum)?|budget|upto|up\s+to|within|less\s+than)\s*(?:₹|rs\.?|inr)?\s*\d{2,5}/gi, ' ')
    .replace(/(?:₹|rs\.?|inr)\s*\d{2,5}/gi, ' ')
    .replace(/\d{1,3}\s*(?:min|mins|minutes?|मिनट)(?:\s*(?:ke\s+andar|se\s+kam|mein|me))?/gi, ' ')
    .replace(/\b(?:no|without|bina)\s+(?:peanuts?|groundnuts?|moongphali|tree\s*nuts?|nuts?|kaju|badam|dairy|milk|lactose|doodh|gluten|wheat|soy(?:a)?|eggs?|anda|shellfish|fish|machli|macchi)\b/gi, ' ')
    .replace(/\b(?:peanut|nut|dairy|lactose|gluten|soy|egg|shellfish|fish)[\s-]*free\b/gi, ' ')
    .replace(/\b(?:peanuts?|groundnuts?|moongphali|kaju|badam|dairy|lactose|gluten|shellfish|allerg(?:y|ies|ic)|avoid|don'?t\s+eat)\b/gi, ' ')
    .replace(/\b(?:show|find|search|list|suggest|recommend|recommendations?|inspect|explore|browse|check|tell|details?|about|available|popular|give|get|want|need|order|please|plz|pls|me|some|any|all|the|and|or|for|in|at|from|of|with|without|free|open|now|near|restaurants?|restaurant|food|dish|dishes|items?|options?|option|menu|add|to|my|cart|basket|bag|put|place|buy|checkout|confirm|remove|delete|actually|that|this|it|its|yes|yeah|yep|ok|okay|make|cheaper|less|more|expensive|affordable|sasta|sasti|mehnga|safe|unsafe|kuch|dikhao|dikhado|batao|mujhe|chahiye|khana|karo|kardo|daalo|dalo|daalna|jod|do|does|did|can|could|would|you|what|whats|how|hows|is|are|like|today|currently|outside|weather|temperature|forecast|humidity|mausam|kaisa|kaisi|kaise|aaj|ek|one|two|three|four|five|teen|char|chaar|paanch|panch|aur|hai|kya|ke|ka|ki|mein|me|se|kam|andar|bhi|acha|accha|best|good|top|cheap|tasty|jaldi|fast|quick|veg|vegetarian|jain|nonveg|non-veg|eggetarian|pure|remember|yaad|rakhna|prefer|nahi|nhi|mat|bhai|yaar|dedo|lao|laao|wala|wali|wale)\b/gi, ' ')
    .replace(/(?:एलर्जी|मूंगफली|काजू|बादाम|दिखाओ|खोजो|सुझाओ|कुछ|सुरक्षित|और|सस्ता|सस्ती|कम|कीमत|दाम|हटाओ|जोड़ो|डालो|मुझे|चाहिए|खाना|कृपया|वेज|जैन|शाकाहारी|मांसाहारी|मौसम|कैसा|आज|से|के|अंदर|में|है|हैं|करो)/g, ' ')
    .replace(/[?!.,;:"'()₹]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (q.length < 2) return null;
  // Filter out pure numbers or city names
  if (/^\d+$/.test(q)) return null;
  const city = CITY_ALIASES[q.toLowerCase()];
  if (city) return null;
  return q.slice(0, 120);
}

/**
 * Deterministic multilingual (English, Hindi, Hinglish) intent and tightening-only
 * constraint extractor. Never loosens hard user_profiles diet or allergen rules.
 */
export function extractIntentAndConstraints(
  rawMessage: string,
  profile: UserProfileDTO
): ExtractedIntent {
  const message = rawMessage.trim();
  const lower = message.toLowerCase();
  const language = detectLanguageHint(message);

  const restaurantIdMatch = RESTAURANT_ID_REGEX.exec(message);
  const dishIdMatch = DISH_ID_REGEX.exec(message);
  const orderIdMatch = ORDER_UUID_REGEX.exec(message);

  const restaurantId = restaurantIdMatch ? restaurantIdMatch[1].toUpperCase() : null;
  const dishId = dishIdMatch ? dishIdMatch[1].toUpperCase() : null;
  const orderId = orderIdMatch ? orderIdMatch[1].toLowerCase() : null;
  const restaurantName = restaurantId ? null : extractRestaurantName(message);

  // Strip the identified restaurant name before inferring cuisine so names like "Dosa Co 87"
  // (which may serve Desserts or North Indian) never invent a false "South Indian" filter.
  const textForCuisineExtraction = restaurantName
    ? message.replace(new RegExp(restaurantName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ')
    : message;

  const city = extractCity(message);
  const cuisine = extractCuisine(textForCuisineExtraction);
  const explicitCartBudget = extractExplicitCartBudget(message);
  const explicitConstraintReset = extractExplicitConstraintReset(message);
  // Only treat as per-dish maxPrice when it isn't solely an explicit cart-total statement.
  const rawMaxPrice = extractMaxBudget(message);
  const isOnlyCartTotalPhrase =
    explicitCartBudget !== null &&
    rawMaxPrice === explicitCartBudget &&
    /\b(?:cart|total|overall|spend|order)\b/i.test(message) &&
    !/\b(?:dish(?:es)?|item(?:s)?|each|per\s+dish|per\s+plate)\b/i.test(message);
  const maxPrice = isOnlyCartTotalPhrase ? null : rawMaxPrice;

  const maxEta = extractMaxEta(message);
  const minRating = extractMinRating(message);
  const allergenInfo = extractExcludeAllergens(message);
  const excludeAllergens = allergenInfo.allExclusions;
  const quantity = extractQuantity(message);
  const mentionedDiet = extractDietMention(message);

  const wantsCheaper =
    /\b(?:cheaper|less\s+expensive|lower\s+price|more\s+affordable|budget[\s-]*friendly|sasta|sasti|kam\s+daam|kam\s+price|kam\s+budget)\b/i.test(
      message
    ) || /सस्ता|सस्ती|कम\s*कीमत|कम\s*दाम/.test(message);

  const refersToRecentItem =
    /\b(?:that\s+(?:dish|item|one)|this\s+(?:dish|item|one)|place\s+it|order\s+it|remove\s+it|add\s+it|same\s+one|wo\s+dish|woh\s+dish|ye\s+dish)\b/i.test(
      message
    );

  const profileDiet = (profile.diet || 'veg') as 'jain' | 'veg' | 'eggetarian' | 'nonveg';
  const profileRank = DIET_STRICTNESS_RANK[profileDiet] ?? 2;
  let dietConflictWithProfile = false;
  let dietConflictMessage: string | null = null;
  let stricterDietRequested: 'veg' | 'jain' | 'eggetarian' | null = null;

  if (mentionedDiet) {
    const requestedRank = DIET_STRICTNESS_RANK[mentionedDiet];
    if (requestedRank < profileRank) {
      dietConflictWithProfile = true;
      dietConflictMessage =
        language === 'hi'
          ? `आपकी प्रोफ़ाइल डाइट "${profileDiet}" है। सुरक्षा नियम के कारण मैं इसे चैट से बदलकर "${mentionedDiet}" नहीं कर सकता। यदि आप बदलाव चाहते हैं तो कृपया अपनी Profile अपडेट करें।`
          : language === 'hinglish'
            ? `Aapki profile diet "${profileDiet}" hai. Safety policy ke karan main ise chat se "${mentionedDiet}" par relax nahi kar sakta. Agar aap change karna chahte hain to apni Profile update karein.`
            : `Your profile diet is set to "${profileDiet}". For safety, I cannot relax it to "${mentionedDiet}" from chat. Please update your Profile explicitly if you want to change your dietary setting.`;
    } else if (requestedRank > profileRank) {
      stricterDietRequested = mentionedDiet === 'nonveg' ? null : mentionedDiet;
    }
  }

  // Critical budget distinction:
  // - maxPrice is per-dish price filter (NEVER copied into maxTotal).
  // - explicitCartBudget is cart-wide spend cap (stored in maxTotal).
  const tighteningConstraints: ConversationalConstraints = {
    ...(explicitCartBudget !== null ? { maxTotal: explicitCartBudget } : {}),
    ...(maxEta !== null ? { maxEtaMinutes: maxEta } : {}),
    ...(allergenInfo.allExclusions.length > 0 ? { excludeAllergens: allergenInfo.allExclusions } : {}),
  };

  const { memories: explicitMemories, ignoredReason: memoryIgnoredReason } =
    extractMemorySuggestions(message, language);

  let intent: AgentIntentType = 'chat';
  let isAmbiguous = false;
  let ambiguityReason: string | null = null;
  let cancelNote: string | null = null;

  // Order placement request MUST be intercepted (never autonomous place_order!)
  const isNegativePlace = /\b(?:no|don'?t|do\s+not|never|mat|nahi|nahin)\b/i.test(message);
  const wantsPlaceOrder =
    !isNegativePlace &&
    (/\b(?:place\s+(?:the\s+|my\s+)?order|confirm\s+(?:the\s+|my\s+)?order|buy\s+now|checkout\s+now|pay\s+now|submit\s+order|order\s+place\s+karo|confirm\s+karo|order\s+confirm|place\s+it|confirm\s+it|order\s+it|go\s+ahead(?:\s+and\s+(?:place|order)(?:\s+it)?)?|yes[,\s]+(?:please\s+)?(?:place|confirm|order)(?:\s+it)?|haan[,\s]+(?:place|order)\s+kar(?:o|\s*do)|kar\s+do\s+order)\b/i.test(
      message
    ) || /ऑर्डर\s*(?:प्लेस|कन्फर्म|पक्का)|हाँ[\s,]*ऑर्डर|प्लेस\s*कर\s*दो/.test(message));

  const wantsCancelOrder =
    /\b(?:cancel\s+(?:the\s+|my\s+)?order|cancel\s+order|order\s+cancel)\b/i.test(message) ||
    /ऑर्डर\s*कैंसल|रद्द/.test(message);

  const wantsTrackOrder =
    /\b(?:track|status|where\s+is\s+(?:my\s+)?order|order\s+status|delivery\s+status|order\s+kaha|order\s+track)\b/i.test(
      message
    ) || /ऑर्डर\s*(?:ट्रैक|स्टेटस|कहाँ|कहां)/.test(message);

  const wantsPreviewOrder =
    /\b(?:preview|safety\s+receipt|review\s+(?:my\s+)?order|checkout|bill|total\s+check|order\s+preview|receipt)\b/i.test(
      message
    ) || /प्रिव्यू|बिल|रसीद/.test(message);

  const wantsRemoveFromCart =
    /\b(?:remove|delete|clear\s+item|hatao|hata\s+do|nikalo)\b/i.test(message) ||
    /हटाओ|हटा\s+दो|निकालो/.test(message);

  const wantsViewCart =
    /\b(?:view\s+(?:my\s+)?cart|show\s+(?:my\s+)?cart|my\s+cart|check\s+cart|what(?:'s|s|\s+is)\s+in\s+(?:my\s+)?cart|cart\s+dikhao|mera\s+cart|basket)\b/i.test(
      message
    ) ||
    (/^(?:cart|basket)$/i.test(message)) ||
    /कार्ट\s*(?:दिखाओ|देखो)/.test(message);

  const wantsCompoundFindAndAdd =
    /\b(?:find|search|show|get)\s+.+?\s+(?:and|aur)\s+(?:add|put|order)\b/i.test(message);

  const wantsAddToCart =
    Boolean(dishId) ||
    wantsCompoundFindAndAdd ||
    /\b(?:add\s+.+\s+to\s+(?:my\s+)?cart|add\s+to\s+cart|add\s+dish|add\s+(?:one|two|three|four|five|ek|do|teen|char|chaar|paanch|\d{1,2})\b|cart\s+mein\s+daalo|cart\s+me\s+dalo|jod\s+do|put\s+in\s+cart)\b/i.test(
      message
    ) ||
    /कार्ट\s*में\s*(?:डालो|जोड़ो|ऐड)/.test(message);

  const wantsMenu =
    Boolean(restaurantId) ||
    Boolean(restaurantName) ||
    /\b(?:menu|dishes?\s+(?:at|from|of)|show\s+menu|get\s+menu)\b/i.test(message) ||
    /मेनू|मेन्यू/.test(message);

  const wantsHelp =
    /\b(?:help|what\s+can\s+you\s+do|commands|features|how\s+to\s+use|madad)\b/i.test(message) ||
    /मदद|क्या\s+कर\s+सकते/.test(message);

  const wantsGreeting =
    /^(?:hi|hello|hey|namaste|namaskar|hola|good\s+(?:morning|afternoon|evening)|नमस्ते|हैलो|हाय)[!.\s]*$/i.test(
      message
    );

  const wantsSearch =
    Boolean(cuisine) ||
    Boolean(restaurantName) ||
    maxPrice !== null ||
    maxEta !== null ||
    minRating !== null ||
    /\b(?:search|find|show|suggest|recommend|inspect|restaurants?|dishes?|hungry|bhook|bhuk|eat|dinner|lunch|breakfast|khana|snax|snack)\b/i.test(
      message
    ) ||
    /रेस्टोरेंट|खाना|दिखाओ|खोजो|सुझाओ|भूख/.test(message);

  const ambiguousVaguePhrases =
    /^(?:order\s+something|something\s+(?:nice|good|tasty|yummy)|get\s+me\s+food|i(?:'m|am)\s+hungry|food|khana|kuch\s+(?:accha|acha|khilao|batao)|anything|suggest\s+something|add\s+it|add\s+this|cancel\s+it|track\s+it|eat|खाना|कुछ\s+अच्छा)[!.\s?]*$/i.test(
      message
    );

  if (explicitConstraintReset) {
    intent = 'chat';
  } else if (wantsCancelOrder) {
    intent = 'cancel_order';
    const noteMatch = /(?:reason|because|note)\s*[:\-]?\s*(.+)$/i.exec(message);
    cancelNote = noteMatch ? noteMatch[1].trim().slice(0, 200) : null;
    if (!orderId) {
      isAmbiguous = true;
      ambiguityReason = 'missing_order_id';
    }
  } else if (wantsTrackOrder) {
    intent = 'track_order';
    if (!orderId) {
      isAmbiguous = true;
      ambiguityReason = 'missing_order_id';
    }
  } else if (wantsPlaceOrder) {
    intent = 'place_order_request';
  } else if (wantsPreviewOrder) {
    intent = 'preview_order';
  } else if (wantsRemoveFromCart && !memoryIgnoredReason) {
    intent = 'remove_from_cart';
    if (!dishId) {
      isAmbiguous = true;
      ambiguityReason = 'missing_dish_id';
    }
  } else if (wantsAddToCart) {
    intent = 'add_to_cart';
  } else if (wantsViewCart) {
    intent = 'view_cart';
  } else if (wantsCheaper && maxPrice === null && explicitCartBudget === null) {
    intent = 'ambiguous';
    isAmbiguous = true;
    ambiguityReason = 'needs_budget_limit';
  } else if (wantsGreeting) {
    intent = 'greeting';
  } else if (wantsHelp) {
    intent = 'help';
  } else if (explicitMemories.length > 0 && !wantsSearch && !wantsMenu) {
    intent = 'memory_preference';
  } else if (ambiguousVaguePhrases) {
    intent = 'ambiguous';
    isAmbiguous = true;
    ambiguityReason = 'vague_request';
  } else if (wantsMenu && (restaurantId || restaurantName)) {
    intent = 'menu';
  } else if (wantsMenu && !restaurantId && !cuisine) {
    intent = 'menu';
  } else if (
    wantsSearch ||
    city ||
    excludeAllergens.length > 0 ||
    dietConflictWithProfile ||
    explicitCartBudget !== null ||
    Boolean(stricterDietRequested)
  ) {
    intent = 'search';
  } else if (memoryIgnoredReason) {
    intent = 'memory_preference';
  } else if (message.length <= 2) {
    intent = 'ambiguous';
    isAmbiguous = true;
    ambiguityReason = 'too_short';
  } else {
    // Treat concise food/dish words as a search rather than dead-ending in Basic Mode
    const cleaned = cleanSearchQuery(message);
    if (cleaned && cleaned.split(' ').length <= 5) {
      intent = 'search';
    } else {
      intent = 'ambiguous';
      isAmbiguous = true;
      ambiguityReason = 'unrecognized_intent';
    }
  }

  if (allergenInfo.unknownAllergens.length > 0) {
    intent = 'ambiguous';
    isAmbiguous = true;
    ambiguityReason = 'unknown_allergen';
  }

  // Extract clean search query without noise words
  let query = restaurantName ?? cleanSearchQuery(message);
  if (intent === 'add_to_cart' && dishId) {
    query = null;
  } else if (intent === 'add_to_cart') {
    const compoundMatch =
      /\b(?:find|search|show|get)\s+(.+?)\s+(?:and|aur)\s+(?:add|put|order)\b/i.exec(message);
    const addMatch =
      compoundMatch ??
      /\badd\s+(?:\d+\s+|ek\s+|do\s+|teen\s+|one\s+|two\s+|three\s+)?(.+?)\s+(?:to\s+(?:my\s+)?cart|in\s+(?:my\s+)?cart)/i.exec(
        message
      ) ??
      /\bcart\s+m(?:ein|e)\s+(.+?)\s+(?:daalo|dalo|jod)/i.exec(message);
    if (addMatch) {
      query = cleanSearchQuery(addMatch[1]) ?? addMatch[1].trim().slice(0, 120);
    }
  }

  return {
    intent,
    language,
    query,
    restaurantName,
    cuisine,
    city,
    restaurantId,
    dishId,
    orderId,
    quantity,
    maxPrice,
    explicitCartBudget,
    explicitConstraintReset,
    wantsCheaper,
    refersToRecentItem,
    minRating,
    openOnly: true,
    mentionedDiet,
    dietConflictWithProfile,
    dietConflictMessage,
    stricterDietRequested,
    tighteningConstraints,
    declaredAllergies: allergenInfo.declaredAllergies,
    temporaryAllergens: allergenInfo.temporaryExclusions,
    unknownAllergens: allergenInfo.unknownAllergens,
    explicitMemories,
    memoryIgnoredReason,
    isAmbiguous,
    ambiguityReason,
    cancelNote,
  };
}

/**
 * Replays persisted user messages in the conversation plus the current turn
 * to derive a deterministic, tightening-only per-conversation constraint ledger.
 * Zero schema migration required; profile diet/allergens are always enforced separately.
 */
export function deriveConversationConstraintLedger(
  history: AgentHistoryEntry[],
  currentExtracted: ExtractedIntent,
  profile: UserProfileDTO,
  persistedCartConstraints?: ConversationalConstraints | null
): ConversationConstraintLedger {
  const profileDiet = (profile.diet || 'veg') as 'jain' | 'veg' | 'eggetarian' | 'nonveg';
  const profileRank = DIET_STRICTNESS_RANK[profileDiet] ?? 2;

  let maxTotal: number | null = null;
  let maxPrice: number | null = null;
  let maxEtaMinutes: number | null = null;
  let excludeAllergens = new Set<string>();
  let declaredAllergies = new Set<string>();
  let strictDiet: 'jain' | 'veg' | 'eggetarian' | null = null;

  const applyExtracted = (ext: ExtractedIntent) => {
    if (ext.declaredAllergies && ext.declaredAllergies.length > 0) {
      for (const a of ext.declaredAllergies) {
        declaredAllergies.add(a);
        excludeAllergens.add(a);
      }
    }

    if (ext.explicitConstraintReset) {
      maxTotal = null;
      maxPrice = null;
      maxEtaMinutes = null;
      // Retain declared allergies while clearing temporary search filters!
      excludeAllergens = new Set<string>(declaredAllergies);
      strictDiet = null;
      return;
    }

    if (ext.explicitCartBudget !== null) {
      maxTotal = maxTotal !== null ? Math.min(maxTotal, ext.explicitCartBudget) : ext.explicitCartBudget;
    }
    if (ext.maxPrice !== null) {
      maxPrice = maxPrice !== null ? Math.min(maxPrice, ext.maxPrice) : ext.maxPrice;
    }
    if (ext.tighteningConstraints.maxEtaMinutes !== undefined && ext.tighteningConstraints.maxEtaMinutes !== null) {
      maxEtaMinutes =
        maxEtaMinutes !== null
          ? Math.min(maxEtaMinutes, ext.tighteningConstraints.maxEtaMinutes)
          : ext.tighteningConstraints.maxEtaMinutes;
    }
    if (ext.tighteningConstraints.excludeAllergens?.length) {
      for (const a of ext.tighteningConstraints.excludeAllergens) {
        excludeAllergens.add(a);
      }
    }
    if (ext.stricterDietRequested) {
      const incomingRank = DIET_STRICTNESS_RANK[ext.stricterDietRequested];
      const currentRank = strictDiet ? DIET_STRICTNESS_RANK[strictDiet] : profileRank;
      if (incomingRank > currentRank) {
        strictDiet = ext.stricterDietRequested;
      }
    }
  };

  for (const msg of history) {
    if (msg.role !== 'user') continue;
    applyExtracted(extractIntentAndConstraints(msg.content, profile));
  }

  applyExtracted(currentExtracted);

  // Also merge persisted cart tightening constraints so active cart caps survive turns (unless explicitly reset).
  if (persistedCartConstraints && !currentExtracted.explicitConstraintReset) {
    if (
      persistedCartConstraints.maxTotal !== undefined &&
      persistedCartConstraints.maxTotal !== null
    ) {
      maxTotal =
        maxTotal !== null
          ? Math.min(maxTotal, persistedCartConstraints.maxTotal)
          : persistedCartConstraints.maxTotal;
    }
    if (
      persistedCartConstraints.maxEtaMinutes !== undefined &&
      persistedCartConstraints.maxEtaMinutes !== null
    ) {
      maxEtaMinutes =
        maxEtaMinutes !== null
          ? Math.min(maxEtaMinutes, persistedCartConstraints.maxEtaMinutes)
          : persistedCartConstraints.maxEtaMinutes;
    }
    if (Array.isArray(persistedCartConstraints.excludeAllergens)) {
      for (const a of persistedCartConstraints.excludeAllergens) {
        excludeAllergens.add(a);
      }
    }
  }

  return {
    maxTotal,
    maxPrice,
    maxEtaMinutes,
    excludeAllergens: Array.from(excludeAllergens).sort(),
    declaredAllergies: Array.from(declaredAllergies).sort(),
    strictDiet,
  };
}
