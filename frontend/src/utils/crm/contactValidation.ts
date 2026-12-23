// Reservia CRM Contacts tab (Developer Request, 22 Dec 2026) - while-typing validation for the
// contact form modal and the Contacts grid's inline cell editor. A frontend PORT of the exact
// backend acceptance rules (never a new/looser regex invented here), so a value this file accepts
// is guaranteed to also be accepted by the API, and vice versa:
//   - normalizeEgyptianPhone mirrors backend/server/utils/crm/phone.js#normalizeEgyptianPhone
//     byte-for-byte (same digit-stripping, same Arabic-Indic digit conversion, same leading-zero/
//     country-code handling, same two accepted shapes).
//   - CONTACT_EMAIL_PATTERN mirrors backend/server/utils/crm/contactConstants.js's own EMAIL_PATTERN
//     exactly - a simple, pragmatic format check, not full RFC validation, on purpose.
// This intentionally does NOT reuse frontend/src/utils/validations/index.ts's `validationRegex` -
// that file's `phone`/`email` patterns serve User accounts (ERP login), a different entity with its
// own, stricter rules; reusing it here would silently reject Egyptian numbers/emails the Contacts
// API itself accepts (e.g. a `00`/`20`/`+20`-prefixed number, or a 9-digit landline).

const ARABIC_INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

/** Returns the canonical '+20XXXXXXXXX' form, or null if `input` isn't a valid Egyptian mobile/
 * WhatsApp number or landline - the exact acceptance logic backend/server/utils/crm/phone.js applies. */
export function normalizeEgyptianPhone(input: string): string | null {
  let digits = String(input || "").replace(/[٠-٩]/g, (c) => String(ARABIC_INDIC_DIGITS.indexOf(c)));
  digits = digits.replace(/[^\d]/g, "");

  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("20")) digits = digits.slice(2);
  else if (digits.startsWith("0")) digits = digits.slice(1);

  if (/^1[0125]\d{8}$/.test(digits) || /^2\d{8}$/.test(digits)) return `+20${digits}`;
  return null;
}

export function isValidEgyptianPhone(input: string): boolean {
  return !!normalizeEgyptianPhone(input);
}

// backend/server/utils/crm/contactConstants.js EMAIL_PATTERN, verbatim.
export const CONTACT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidContactEmail(input: string): boolean {
  const value = String(input || "").trim();
  return CONTACT_EMAIL_PATTERN.test(value) && value.length <= 200;
}

// Shared, translatable error text - matches services/crm/contactService.js#prepareFields's own
// messages exactly, so the inline (pre-submit) error and a would-be 400 response never disagree.
export const CONTACT_MOBILE_ERROR = { en: "Enter a valid Egyptian mobile/WhatsApp number (e.g. 01012345678 or +201012345678).", ar: "أدخل رقم جوال/واتساب مصري صحيح (مثال: 01012345678 أو +201012345678)." };
export const CONTACT_EMAIL_ERROR = { en: "Enter a valid email address.", ar: "أدخل عنوان بريد إلكتروني صالح." };
