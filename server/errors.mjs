export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}

export const invalid = (details) => new AppError(400, 'VALIDATION_ERROR', 'Document validation failed.', details);
