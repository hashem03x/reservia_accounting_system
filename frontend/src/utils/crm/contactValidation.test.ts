// Run as part of: npm run test:unit (Node's built-in test runner; Node strips the types itself).
// Mirrors backend/server/test/crm/phone.test.js's own cases exactly - this file's whole purpose is
// proving the frontend port never drifts from the backend's real acceptance rule (see
// contactValidation.ts's header comment for why a port exists here at all).
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeEgyptianPhone, isValidContactPhone, isValidContactEmail, normalizeContactPhone } from "./contactValidation.ts";

test("normalizeEgyptianPhone: a local 11-digit mobile number (010/011/012/015) normalizes to +20", () => {
  assert.equal(normalizeEgyptianPhone("01001234567"), "+201001234567");
  assert.equal(normalizeEgyptianPhone("01112223334"), "+201112223334");
  assert.equal(normalizeEgyptianPhone("01223334445"), "+201223334445");
  assert.equal(normalizeEgyptianPhone("01512345678"), "+201512345678");
});

test("normalizeEgyptianPhone: country-code prefixes (+20, 0020, 20) are all accepted", () => {
  assert.equal(normalizeEgyptianPhone("+201001234567"), "+201001234567");
  assert.equal(normalizeEgyptianPhone("00201001234567"), "+201001234567");
  assert.equal(normalizeEgyptianPhone("201001234567"), "+201001234567");
});

test("normalizeEgyptianPhone: punctuation, spaces and dashes are stripped", () => {
  assert.equal(normalizeEgyptianPhone("010 012 34567"), "+201001234567");
  assert.equal(normalizeEgyptianPhone("010-0123-4567"), "+201001234567");
  assert.equal(normalizeEgyptianPhone("(+20) 10 0123 4567"), "+201001234567");
});

test("normalizeEgyptianPhone: Arabic-Indic digits are converted before validation", () => {
  assert.equal(normalizeEgyptianPhone("٠١٠٠١٢٣٤٥٦٧"), "+201001234567");
});

test("normalizeEgyptianPhone: an invalid carrier prefix (013/014/016/017/018/019) is rejected", () => {
  assert.equal(normalizeEgyptianPhone("01312345678"), null);
  assert.equal(normalizeEgyptianPhone("01612345678"), null);
});

test("normalizeEgyptianPhone: garbage, empty, or too-short input is rejected, never guessed", () => {
  assert.equal(normalizeEgyptianPhone(""), null);
  // @ts-expect-error - exercising the same undefined-input tolerance the backend's own test does.
  assert.equal(normalizeEgyptianPhone(undefined), null);
  assert.equal(normalizeEgyptianPhone("abc"), null);
  assert.equal(normalizeEgyptianPhone("123"), null);
});

test("normalizeEgyptianPhone: a 9-digit landline (leading 2, after its own leading 0 is stripped) is accepted", () => {
  assert.equal(normalizeEgyptianPhone("0223456789"), "+20223456789");
});

test("isValidContactPhone: true/false mirrors normalizeContactPhone", () => {
  assert.equal(isValidContactPhone("01001234567"), true);
  assert.equal(isValidContactPhone("01312345678"), false);
  assert.equal(isValidContactPhone(""), false);
});

test("isValidContactEmail: accepts a standard address, rejects missing @ / domain / over-length", () => {
  assert.equal(isValidContactEmail("ahmed@example.com"), true);
  assert.equal(isValidContactEmail("ahmed@example"), false, "no TLD");
  assert.equal(isValidContactEmail("ahmedexample.com"), false, "no @");
  assert.equal(isValidContactEmail("a b@example.com"), false, "contains a space");
  assert.equal(isValidContactEmail(`${"a".repeat(195)}@example.com`), false, "over the 200-char limit");
});

test("isValidContactEmail: empty is not itself an error (the field is optional) - callers gate on it being non-empty first", () => {
  assert.equal(isValidContactEmail(""), false);
});

// The same list as backend/server/test/crm/phone.test.js.
const CONTACT_PHONES: [string | undefined, string | null][] = [
  // Egyptian input keeps giving exactly what it gave before.
  ["01012345678", "+201012345678"], ["+20 101 234 5678", "+201012345678"], ["00201012345678", "+201012345678"],
  ["201012345678", "+201012345678"], ["٠١٠١٢٣٤٥٦٧٨", "+201012345678"], ["0223456789", "+20223456789"], ["+1012345678", "+201012345678"],
  // International, with + or 00.
  ["+971 50 123 4567", "+971501234567"], ["00971501234567", "+971501234567"], ["+966-55-123-4567", "+966551234567"],
  ["+44 (7911) 123456", "+447911123456"], ["+1 212 555 0123", "+12125550123"], ["+٩٧١٥٠١٢٣٤٥٦٧", "+971501234567"], ["+299123456", "+299123456"],
  // Refused, never guessed: no country prefix, not a real Egyptian number, too short, too long.
  ["971501234567", null], ["0501234567", null], ["+201312345678", null], ["+2001012345678", null], ["+97150", null],
  ["+1234567890123456", null], ["+0501234567", null], ["abc", null], ["", null], [undefined, null],
];

test("normalizeContactPhone: Egyptian as before, international with + or 00, anything else refused", () => {
  CONTACT_PHONES.forEach(([input, expected]) => assert.equal(normalizeContactPhone(input as string), expected, String(input)));
});
