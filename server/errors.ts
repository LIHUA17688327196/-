import type { ValidationError } from '../shared/types.js';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly validation?: ValidationError[];

  constructor(statusCode: number, code: string, message: string, validation?: ValidationError[]) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.validation = validation;
  }
}
