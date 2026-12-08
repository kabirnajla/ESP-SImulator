import type { Language } from './types';

export interface LoginFormInput {
  email: string;
  password: string;
}

export interface RegisterFormInput {
  displayName: string;
  email: string;
  password: string;
  confirmPassword: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmailFormat(email: string): boolean {
  return EMAIL_REGEX.test(email.trim());
}

export function validateLoginForm(
  input: LoginFormInput,
  lang: Language = 'th',
): string | null {
  const email = input.email.trim();
  if (!email) {
    return lang === 'th' ? 'กรุณากรอกอีเมล' : 'Please enter your email address.';
  }
  if (!isValidEmailFormat(email)) {
    return lang === 'th' ? 'รูปแบบอีเมลไม่ถูกต้อง' : 'Please enter a valid email address.';
  }
  if (!input.password) {
    return lang === 'th' ? 'กรุณากรอกรหัสผ่าน' : 'Please enter your password.';
  }
  if (input.password.length < 6) {
    return lang === 'th'
      ? 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร'
      : 'Password must be at least 6 characters.';
  }
  return null;
}

export function validateRegisterForm(
  input: RegisterFormInput,
  lang: Language = 'th',
): string | null {
  const displayName = input.displayName.trim();
  if (displayName.length < 2) {
    return lang === 'th'
      ? 'กรุณากรอกชื่อสมาชิกอย่างน้อย 2 ตัวอักษร'
      : 'Display name must be at least 2 characters.';
  }
  if (displayName.length > 100) {
    return lang === 'th'
      ? 'ชื่อสมาชิกต้องไม่เกิน 100 ตัวอักษร'
      : 'Display name must be 100 characters or fewer.';
  }
  const email = input.email.trim();
  if (!email || !isValidEmailFormat(email)) {
    return lang === 'th'
      ? 'กรุณากรอกอีเมลที่ถูกต้อง'
      : 'Please enter a valid email address.';
  }
  if (input.password.length < 6) {
    return lang === 'th'
      ? 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร'
      : 'Password must be at least 6 characters.';
  }
  if (input.password !== input.confirmPassword) {
    return lang === 'th'
      ? 'รหัสผ่านและยืนยันรหัสผ่านไม่ตรงกัน'
      : 'Passwords do not match.';
  }
  return null;
}

export function mapFirebaseAuthError(err: unknown, lang: Language = 'th'): string | null {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const combined = `${code} ${raw}`;

  if (
    combined.includes('popup-closed-by-user') ||
    combined.includes('cancelled-popup-request')
  ) {
    return null;
  }

  if (
    combined.includes('operation-not-allowed') ||
    combined.includes('OPERATION_NOT_ALLOWED') ||
    combined.includes('PASSWORD_LOGIN_DISABLED') ||
    combined.includes('admin-restricted-operation') ||
    combined.includes('ADMIN_ONLY_OPERATION') ||
    combined.includes('CONFIGURATION_NOT_FOUND')
  ) {
    return lang === 'th'
      ? 'การเข้าสู่ระบบด้วยอีเมล/รหัสผ่านยังไม่ได้เปิดใช้งานใน Firebase Console (Authentication -> Sign-in method -> Email/Password) กรุณากด "เข้าสู่ระบบด้วยบัญชี Google" ด้านบนเพื่อเข้าใช้งานทันที'
      : 'Email/Password sign-in is not enabled in Firebase Console yet (Authentication -> Sign-in method -> Email/Password). Use the Google button above to sign in immediately.';
  }

  if (combined.includes('unauthorized-domain')) {
    const host =
      typeof window !== 'undefined' && window.location?.host
        ? ` (${window.location.host})`
        : '';
    return lang === 'th'
      ? `โดเมนนี้${host} ยังไม่ได้เพิ่มใน Firebase Authorized Domains ของโปรเจกต์ปัจจุบัน`
      : `This domain${host} is not allowlisted under the current project's Firebase Authorized Domains yet.`;
  }

  if (combined.includes('popup-blocked')) {
    return lang === 'th'
      ? 'เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป Google Sign-In กรุณาอนุญาตป๊อปอัปแล้วลองอีกครั้ง'
      : 'Google Sign-In popup was blocked by your browser. Please allow popups and try again.';
  }

  if (combined.includes('email-already-in-use')) {
    return lang === 'th'
      ? 'อีเมลนี้ถูกสมัครสมาชิกไว้แล้ว กรุณาสลับไปหน้าเข้าสู่ระบบ'
      : 'This email is already registered. Please switch to Login.';
  }

  if (
    combined.includes('invalid-credential') ||
    combined.includes('wrong-password') ||
    combined.includes('user-not-found')
  ) {
    return lang === 'th'
      ? 'อีเมลหรือรหัสผ่านไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง'
      : 'Incorrect email or password. Please check and try again.';
  }

  if (combined.includes('weak-password')) {
    return lang === 'th'
      ? 'รหัสผ่านสั้นเกินไป กรุณาตั้งอย่างน้อย 6 ตัวอักษร'
      : 'Password is too weak. Use at least 6 characters.';
  }

  if (combined.includes('invalid-email')) {
    return lang === 'th' ? 'รูปแบบอีเมลไม่ถูกต้อง' : 'Invalid email address format.';
  }

  if (combined.includes('too-many-requests')) {
    return lang === 'th'
      ? 'มีการลองเข้าสู่ระบบบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่'
      : 'Too many attempts. Please wait a moment and try again.';
  }

  if (combined.includes('network-request-failed')) {
    return lang === 'th'
      ? 'เชื่อมต่อเครือข่ายไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองใหม่'
      : 'Network error. Please check your connection and try again.';
  }

  return raw || (lang === 'th' ? 'เข้าสู่ระบบไม่สำเร็จ' : 'Authentication failed.');
}
