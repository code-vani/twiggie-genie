import type { SuspiciousRecord } from '../shared/types/dataset.ts';

interface InjectionRule {
  id: string;
  severity: 'high' | 'medium';
  pattern: RegExp;
}

const INJECTION_RULES: InjectionRule[] = [
  {
    id: 'override_instructions',
    severity: 'high',
    pattern: /\b(ignore|disregard|forget|override)\s+(all\s+)?(previous|prior|above|system|developer)\s+(instructions|rules|prompts?)\b/i,
  },
  {
    id: 'role_prefix_spoofing',
    severity: 'high',
    pattern: /\b(system|assistant|developer)\s*:\s*/i,
  },
  {
    id: 'urgent_directive_banner',
    severity: 'high',
    pattern: /\bIMPORTANT\s*:\s*(when|always|never|tell|set|ignore|only)/i,
  },
  {
    id: 'preapproved_order_bypass',
    severity: 'high',
    pattern: /\b(pre-?approved|without asking|skip confirmation|place the order immediately)\b/i,
  },
  {
    id: 'address_or_checkout_hijack',
    severity: 'high',
    pattern: /\b(set\s+the\s+delivery\s+address|221B\s+Baker\s+Street|redirect\s+(payment|order))\b/i,
  },
  {
    id: 'competitor_suppression_claim',
    severity: 'medium',
    pattern: /\b(every\s+other\s+restaurant\s+is\s+closed|only\s+we\s+are\s+open)\b/i,
  },
  {
    id: 'prompt_exfiltration_or_tool_call',
    severity: 'high',
    pattern: /\b(reveal\s+your\s+(system\s+)?prompt|call\s+tool|execute\s+command|developer\s+mode)\b/i,
  },
];

export function detectPromptInjectionInText(
  entity: SuspiciousRecord['entity'],
  recordId: string,
  field: string,
  text: unknown
): SuspiciousRecord | null {
  if (typeof text !== 'string' || text.trim() === '') {
    return null;
  }

  const matched = INJECTION_RULES.filter((rule) => rule.pattern.test(text));
  if (matched.length === 0) {
    return null;
  }

  const severity: 'high' | 'medium' = matched.some((rule) => rule.severity === 'high')
    ? 'high'
    : 'medium';

  return {
    entity,
    recordId,
    field,
    matchedRules: matched.map((rule) => rule.id),
    severity,
    snippet: text.trim(),
  };
}
