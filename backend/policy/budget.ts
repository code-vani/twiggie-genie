import type { BudgetPolicyAssessment } from '../../shared/types/policy.ts';
import { HIGH_VALUE_ACKNOWLEDGEMENT_THRESHOLD } from './constants.ts';
import { PolicyValidationError } from './errors.ts';

export interface EvaluateBudgetPolicyInput {
  totalAmount: number;
  profileBudget: number | null;
  conversationalMaxTotal: number | null;
}

function validatePositiveFiniteNumber(value: number, label: string, code: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new PolicyValidationError(`${label} must be a positive finite number.`, code);
  }
}

export function evaluateBudgetPolicy(
  input: EvaluateBudgetPolicyInput
): BudgetPolicyAssessment {
  validatePositiveFiniteNumber(input.totalAmount, 'Total amount', 'INVALID_TOTAL_AMOUNT');

  if (input.profileBudget !== null) {
    validatePositiveFiniteNumber(
      input.profileBudget,
      'Profile default budget',
      'INVALID_PROFILE_BUDGET'
    );
  }

  if (input.conversationalMaxTotal !== null) {
    validatePositiveFiniteNumber(
      input.conversationalMaxTotal,
      'Conversational max_total',
      'INVALID_CONVERSATIONAL_BUDGET'
    );
  }

  const exceedsConversationalMaxTotal =
    input.conversationalMaxTotal !== null && input.totalAmount > input.conversationalMaxTotal;
  const exceedsProfileBudget =
    input.profileBudget !== null && input.totalAmount > input.profileBudget;
  const exceedsHighValueThreshold = input.totalAmount > HIGH_VALUE_ACKNOWLEDGEMENT_THRESHOLD;

  const requiresProfileBudgetAcknowledgement = exceedsProfileBudget;
  const requiresHighValueAcknowledgement = exceedsHighValueThreshold;
  const requiresAdditionalAcknowledgement =
    requiresProfileBudgetAcknowledgement || requiresHighValueAcknowledgement;

  if (exceedsConversationalMaxTotal) {
    return {
      passed: false,
      totalAmount: input.totalAmount,
      profileBudget: input.profileBudget,
      conversationalMaxTotal: input.conversationalMaxTotal,
      exceedsProfileBudget,
      requiresProfileBudgetAcknowledgement,
      exceedsHighValueThreshold,
      requiresHighValueAcknowledgement,
      exceedsConversationalMaxTotal: true,
      requiresAdditionalAcknowledgement,
      requiresExplicitConfirmation: true,
      failureCode: 'EXCEEDS_CONVERSATIONAL_BUDGET',
      failureReason: `Amount ₹${input.totalAmount} exceeds hard conversational budget cap of ₹${input.conversationalMaxTotal}.`,
    };
  }

  return {
    passed: true,
    totalAmount: input.totalAmount,
    profileBudget: input.profileBudget,
    conversationalMaxTotal: input.conversationalMaxTotal,
    exceedsProfileBudget,
    requiresProfileBudgetAcknowledgement,
    exceedsHighValueThreshold,
    requiresHighValueAcknowledgement,
    exceedsConversationalMaxTotal: false,
    requiresAdditionalAcknowledgement,
    requiresExplicitConfirmation: true,
    failureCode: null,
    failureReason: null,
  };
}
