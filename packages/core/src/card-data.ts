import { InvalidArgumentError } from "./errors.js";

const CARD_KEY_PARTS = ["cardnumber", "cardno", "cvv", "cvc", "securitycode"];
const CARD_KEY_NAMES: ReadonlySet<string> = new Set(["expirydate", "cardexpiry"]);

function normalize(name: string): string {
  return name.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
}

// "pan" counts only as a whole word (PAN, cardPan, card_pan), so names such as "company" pass.
function isCardKey(name: string): boolean {
  const normalized = normalize(name);
  const words = name
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);

  return words.includes("pan") || CARD_KEY_NAMES.has(normalized) || CARD_KEY_PARTS.some((part) => normalized.includes(part));
}

function walk(value: unknown, gateway: string, seen: Set<object>): void {
  if (typeof value !== "object" || value === null || seen.has(value)) {
    return;
  }

  seen.add(value);

  for (const [name, item] of Object.entries(value)) {
    if (isCardKey(name)) {
      throw new InvalidArgumentError(`Bawaba never sends raw card data: remove "${name}"`, { gateway });
    }

    walk(item, gateway, seen);
  }
}

// No API accepts raw card numbers, CVVs or expiry dates (CLAUDE.md rule 11). Every depth is checked, arrays included.
export function assertNoCardData(value: unknown, gateway: string): void {
  walk(value, gateway, new Set());
}
