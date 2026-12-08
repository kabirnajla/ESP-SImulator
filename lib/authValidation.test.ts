import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidEmailFormat,
  mapFirebaseAuthError,
  validateLoginForm,
  validateRegisterForm,
} from './authValidation';

test('isValidEmailFormat validates standard email addresses', () => {
  assert.equal(isValidEmailFormat('maker@esp32.io'), true);
  assert.equal(isValidEmailFormat('not-an-email'), false);
  assert.equal(isValidEmailFormat('missing@domain'), false);
});

test('validateLoginForm catches missing email, invalid email, and short password', () => {
  assert.ok(validateLoginForm({ email: '', password: 'secret' }, 'en')?.includes('email'));
  assert.ok(validateLoginForm({ email: 'bad', password: 'secret' }, 'en')?.includes('valid email'));
  assert.ok(validateLoginForm({ email: 'a@b.co', password: '123' }, 'en')?.includes('6 characters'));
  assert.equal(validateLoginForm({ email: 'a@b.co', password: 'password123' }, 'en'), null);
});

test('validateRegisterForm enforces display name, email, password length, and matching confirmation', () => {
  assert.ok(
    validateRegisterForm(
      { displayName: 'A', email: 'a@b.co', password: 'password', confirmPassword: 'password' },
      'th',
    )?.includes('2'),
  );
  assert.ok(
    validateRegisterForm(
      { displayName: 'Somchai', email: 'a@b.co', password: 'password1', confirmPassword: 'password2' },
      'th',
    )?.includes('ไม่ตรงกัน'),
  );
  assert.equal(
    validateRegisterForm(
      { displayName: 'Somchai Lab', email: 'somchai@esp32.io', password: 'password123', confirmPassword: 'password123' },
      'th',
    ),
    null,
  );
});

test('mapFirebaseAuthError returns helpful localized messages and ignores user-cancelled popups', () => {
  assert.equal(mapFirebaseAuthError({ code: 'auth/popup-closed-by-user' }, 'th'), null);

  const opNotAllowed = mapFirebaseAuthError({ code: 'auth/operation-not-allowed' }, 'th');
  assert.ok(opNotAllowed?.includes('Firebase Console'));

  const pwDisabled = mapFirebaseAuthError(new Error('PASSWORD_LOGIN_DISABLED'), 'th');
  assert.ok(pwDisabled?.includes('Firebase Console'));

  const alreadyUsed = mapFirebaseAuthError({ code: 'auth/email-already-in-use' }, 'en');
  assert.ok(alreadyUsed?.includes('already registered'));

  const badCreds = mapFirebaseAuthError({ code: 'auth/invalid-credential' }, 'th');
  assert.ok(badCreds?.includes('ไม่ถูกต้อง'));

  const unauthDomain = mapFirebaseAuthError({ code: 'auth/unauthorized-domain' }, 'th');
  assert.ok(unauthDomain?.includes('Authorized Domains'));
});
