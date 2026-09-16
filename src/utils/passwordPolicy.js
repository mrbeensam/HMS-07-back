/**
 * Common passwords that pass the length rule. Short on purpose: a floor, not a breach corpus,
 * checked offline on every password change.
 */
const COMMON = new Set([
  "1234567890",
  "12345678910",
  "123456789a",
  "0987654321",
  "1q2w3e4r5t",
  "qwertyuiop",
  "asdfghjkl1",
  "password12",
  "password123",
  "password1234",
  "password@123",
  "password@1234",
  "passw0rd123",
  "p@ssw0rd123",
  "admin12345",
  "admin@1234",
  "admin@12345",
  "administrator",
  "welcome123",
  "welcome@123",
  "welcome1234",
  "iloveyou12",
  "iloveyou123",
  "abcdefghij",
  "abc1234567",
  "letmein123",
  "changeme123",
  "hospital123",
  "hospital@123",
  "doctor@123",
  "nurse@1234",
  "india@1234",
  "india12345",
  "qwerty12345",
  "qwerty@123",
]);

/**
 * Why a new password is refused, or null if acceptable.
 * Never run at sign-in, so tightening the rule does not lock staff out mid-shift.
 */
export function passwordWeakness(password) {
  const value = String(password ?? "");
  if (COMMON.has(value.toLowerCase())) {
    return "That password is one of the first an attacker tries. Choose another.";
  }
  // "aaaaaaaaaa" and "1212121212" pass a length rule and nothing else.
  if (new Set(value.toLowerCase()).size < 4) {
    return "Use a mix of at least four different characters.";
  }
  return null;
}
