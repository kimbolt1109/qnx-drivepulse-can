/**
 * One root error per concern: callers catch `CanCoreError` when they only care
 * that something in this package rejected the input, and the subclasses when they
 * care why. Raise deep, catch at the boundary.
 */

export class CanCoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CanCoreError";
  }
}

export class ValidationError extends CanCoreError {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export class DecodeError extends CanCoreError {
  constructor(message: string) {
    super(message);
    this.name = "DecodeError";
  }
}
