export class CommerceError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'CommerceError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class CommerceValidationError extends CommerceError {
  constructor(message: string, code: string = 'COMMERCE_INVALID_INPUT', details?: Record<string, unknown>) {
    super(400, code, message, details);
    this.name = 'CommerceValidationError';
  }
}

export class CommerceForbiddenError extends CommerceError {
  constructor(message: string, code: string = 'COMMERCE_FORBIDDEN') {
    super(403, code, message);
    this.name = 'CommerceForbiddenError';
  }
}

export class CommerceNotFoundError extends CommerceError {
  constructor(message: string, code: string = 'COMMERCE_NOT_FOUND') {
    super(404, code, message);
    this.name = 'CommerceNotFoundError';
  }
}

export class CommerceConflictError extends CommerceError {
  constructor(message: string, code: string = 'COMMERCE_CONFLICT', details?: Record<string, unknown>) {
    super(409, code, message, details);
    this.name = 'CommerceConflictError';
  }
}

export class CommercePolicyRejectedError extends CommerceError {
  constructor(message: string, code: string = 'POLICY_REJECTED', details?: Record<string, unknown>) {
    super(422, code, message, details);
    this.name = 'CommercePolicyRejectedError';
  }
}
