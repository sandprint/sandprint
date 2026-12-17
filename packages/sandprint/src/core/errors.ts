import type { Row } from "./types.js";

export class UserNotFoundError extends Error {
  constructor(userId: string) {
    super(`Sandprint: no user found with id "${userId}"`);
    this.name = "UserNotFoundError";
  }
}

export class NeedsDecisionError extends Error {
  constructor(
    public readonly table: string,
    public readonly row?: Row,
  ) {
    super(`Sandprint: a row in table "${table}" needs a decision. Other members exist but none can take over. Nothing was changed.`);
    this.name = "NeedsDecisionError";
  }
}

export class VerificationError extends Error {
  constructor(public readonly leftovers: { table: string; rows: number }[]) {
    super(`Sandprint: rows still linked to the user after erase: ${leftovers.map((l) => `${l.table} (${l.rows})`).join(", ")}. Nothing was changed.`);
    this.name = "VerificationError";
  }
}

export class ReceiptNotFoundError extends Error {
  constructor(id: string) {
    super(`Sandprint: no receipt with id "${id}"`);
    this.name = "ReceiptNotFoundError";
  }
}

const CONFIRM_MESSAGES = {
  missing: "erase needs the token from preview()",
  invalid: "the confirmation token is not valid",
  user: "the confirmation token is for another user",
  expired: "the confirmation token expired. Run preview again",
  rules: "the rules changed since the preview. Run preview again",
  changed: "the data changed since the preview. Run preview again",
} as const;

export class ConfirmationError extends Error {
  constructor(public readonly code: keyof typeof CONFIRM_MESSAGES) {
    super(`Sandprint: ${CONFIRM_MESSAGES[code]}. Nothing was changed.`);
    this.name = "ConfirmationError";
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(`Sandprint config: ${message}`);
    this.name = "ConfigError";
  }
}
