export class PolicyValidationError extends Error {
  readonly code: string;

  constructor(message: string, code: string = 'POLICY_INVALID_INPUT') {
    super(message);
    this.name = 'PolicyValidationError';
    this.code = code;
  }
}
