'use client';

import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogIn,
  Mail,
  User as UserIcon,
  UserPlus,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { useFirebaseAuth } from '@/components/FirebaseProvider';
import {
  isValidEmailFormat,
  validateLoginForm,
  validateRegisterForm,
} from '@/lib/authValidation';
import { FIREBASE_PROJECT_ID } from '@/lib/firebase';
import type { Language } from '@/lib/types';

export type AuthModalMode = 'login' | 'register';

export interface AuthModalProps {
  open: boolean;
  initialMode?: AuthModalMode;
  lang: Language;
  contextBanner?: string | null;
  onClose: () => void;
  onAuthenticated: (user: User) => void;
}

export default function AuthModal({
  open,
  initialMode = 'login',
  lang,
  contextBanner,
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const {
    signingIn,
    authError,
    clearAuthError,
    signInWithGoogle,
    signInWithEmail,
    registerWithEmail,
    sendPasswordReset,
  } = useFirebaseAuth();

  const [mode, setMode] = useState<AuthModalMode>(initialMode);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const switchMode = (next: AuthModalMode) => {
    setMode(next);
    setFormError(null);
    setInfoNotice(null);
    clearAuthError();
  };

  const handleGoogleAuth = async () => {
    setFormError(null);
    setInfoNotice(null);
    const loggedInUser = await signInWithGoogle(lang);
    if (loggedInUser) {
      onAuthenticated(loggedInUser);
    }
  };

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setFormError(null);
    setInfoNotice(null);
    clearAuthError();

    if (mode === 'login') {
      const validationMsg = validateLoginForm({ email, password }, lang);
      if (validationMsg) {
        setFormError(validationMsg);
        return;
      }
      const signedInUser = await signInWithEmail(email, password, lang);
      if (signedInUser) {
        onAuthenticated(signedInUser);
      }
      return;
    }

    const validationMsg = validateRegisterForm(
      { displayName, email, password, confirmPassword },
      lang,
    );
    if (validationMsg) {
      setFormError(validationMsg);
      return;
    }
    const registeredUser = await registerWithEmail({
      displayName,
      email,
      password,
      lang,
    });
    if (registeredUser) {
      onAuthenticated(registeredUser);
    }
  };

  const handleForgotPassword = async () => {
    setFormError(null);
    setInfoNotice(null);
    clearAuthError();
    if (!isValidEmailFormat(email)) {
      setFormError(
        lang === 'th'
          ? 'กรุณากรอกอีเมลของคุณในช่องด้านบนก่อนกดลืมรหัสผ่าน'
          : 'Enter your email address above before requesting a password reset.',
      );
      return;
    }
    const ok = await sendPasswordReset(email, lang);
    if (ok) {
      setInfoNotice(
        lang === 'th'
          ? `ส่งลิงก์ตั้งรหัสผ่านใหม่ไปที่ ${email.trim()} แล้ว`
          : `Password reset link sent to ${email.trim()}.`,
      );
    }
  };

  const visibleError = formError || authError;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/60 p-4"
      role="presentation"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        data-testid="auth-modal"
        className="w-full max-w-[460px] rounded-2xl border border-[#D6C6AF] bg-[#F2E8DA] text-[#141413] shadow-[0_28px_70px_-20px_rgba(20,20,19,0.45)] overflow-hidden"
      >
        {/* Top Header */}
        <div className="px-6 py-4 bg-[#FAF3E6] border-b border-[#D6C6AF] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#FCEBD9] border border-[#F5CBA7] flex items-center justify-center shrink-0">
              <Cpu className="w-4 h-4 text-[#EA580C]" />
            </div>
            <div className="min-w-0">
              <h2
                id="auth-modal-title"
                className="font-display text-base font-bold text-stone-950 truncate"
              >
                {lang === 'th'
                  ? 'ระบบสมาชิก ESP32 Studio'
                  : 'ESP32 Studio Membership'}
              </h2>
              <p className="text-[11px] text-stone-500 truncate">
                {lang === 'th'
                  ? 'บันทึกวงจร โค้ด และกล่อง CAD บน Cloud Firestore'
                  : 'Sync circuits, firmware, and CAD cases to Cloud Firestore'}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="auth-modal-close-btn"
            aria-label={lang === 'th' ? 'ปิดหน้าต่างสมาชิก' : 'Close membership modal'}
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-950 hover:bg-[#EAE0D0] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[85vh] overflow-y-auto">
          {contextBanner && (
            <div
              data-testid="auth-context-banner"
              className="rounded-xl border border-[#F5CBA7] bg-[#FFF6EE] px-3.5 py-2.5 text-xs text-[#9A3412] flex items-start gap-2"
            >
              <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#EA580C]" />
              <span>{contextBanner}</span>
            </div>
          )}

          {/* Segmented Mode Switcher: Login | Register */}
          <div
            role="tablist"
            aria-label={lang === 'th' ? 'สลับเข้าสู่ระบบหรือสมัครสมาชิก' : 'Switch between Login and Register'}
            className="grid grid-cols-2 p-1 rounded-xl bg-[#E6D9C5] border border-[#D6C6AF]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              data-testid="auth-tab-login"
              onClick={() => switchMode('login')}
              className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                mode === 'login'
                  ? 'bg-[#FAF3E6] text-stone-950 shadow-xs'
                  : 'text-stone-700 hover:text-stone-950'
              }`}
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>{lang === 'th' ? 'เข้าสู่ระบบ' : 'Login'}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              data-testid="auth-tab-register"
              onClick={() => switchMode('register')}
              className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                mode === 'register'
                  ? 'bg-[#FAF3E6] text-stone-950 shadow-xs'
                  : 'text-stone-700 hover:text-stone-950'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>{lang === 'th' ? 'สมัครสมาชิก' : 'Register'}</span>
            </button>
          </div>

          {/* One-Click Google OAuth Button (Primary Instant Access) */}
          <button
            type="button"
            data-testid="auth-google-btn"
            disabled={signingIn}
            onClick={() => void handleGoogleAuth()}
            className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl border-2 border-[#EA580C]/45 bg-[#FAF3E6] hover:bg-[#FCEBD9] hover:border-[#EA580C] text-stone-950 text-sm font-semibold transition-colors cursor-pointer disabled:opacity-60"
          >
            {signingIn ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#EA580C]" />
            ) : (
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                />
              </svg>
            )}
            <span>
              {mode === 'login'
                ? lang === 'th'
                  ? 'เข้าสู่ระบบด้วยบัญชี Google (พร้อมใช้ทันที)'
                  : 'Continue with Google (Instant)'
                : lang === 'th'
                  ? 'สมัครและเข้าใช้งานด้วย Google (1 คลิก)'
                  : 'Sign up with Google (1 Click)'}
            </span>
          </button>

          {/* Divider */}
          <div className="relative flex items-center">
            <div className="flex-1 border-t border-[#D6C6AF]" />
            <span className="px-3 text-[11px] font-medium text-stone-500">
              {lang === 'th' ? 'หรือใช้อีเมลและรหัสผ่าน' : 'or use email and password'}
            </span>
            <div className="flex-1 border-t border-[#D6C6AF]" />
          </div>

          {/* Email / Password Form */}
          <form onSubmit={(ev) => void handleSubmit(ev)} noValidate className="space-y-3.5">
            {mode === 'register' && (
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-stone-800">
                  {lang === 'th' ? 'ชื่อสมาชิก / ชื่อ-นามสกุล' : 'Display Name'}
                </span>
                <div className="relative">
                  <UserIcon className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    name="displayName"
                    autoComplete="name"
                    data-testid="auth-name-input"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={lang === 'th' ? 'เช่น สมชาย ใจดี' : 'e.g. Alex Rivera'}
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#EA580C]"
                  />
                </div>
              </label>
            )}

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-stone-800">
                {lang === 'th' ? 'อีเมล' : 'Email'}
              </span>
              <div className="relative">
                <Mail className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="email"
                  name="email"
                  autoComplete="email"
                  data-testid="auth-email-input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="maker@example.com"
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#EA580C]"
                />
              </div>
            </label>

            <label className="block space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-stone-800">
                  {lang === 'th' ? 'รหัสผ่าน' : 'Password'}
                </span>
                {mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => void handleForgotPassword()}
                    className="text-[11px] font-semibold text-[#C2410C] hover:underline cursor-pointer"
                  >
                    {lang === 'th' ? 'ลืมรหัสผ่าน?' : 'Forgot password?'}
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  name="password"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  data-testid="auth-password-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={lang === 'th' ? 'อย่างน้อย 6 ตัวอักษร' : 'At least 6 characters'}
                  className="w-full pl-9 pr-10 py-2.5 rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#EA580C]"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-700 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </label>

            {mode === 'register' && (
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-stone-800">
                  {lang === 'th' ? 'ยืนยันรหัสผ่าน' : 'Confirm Password'}
                </span>
                <div className="relative">
                  <Lock className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    name="confirmPassword"
                    autoComplete="new-password"
                    data-testid="auth-confirm-password-input"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder={lang === 'th' ? 'กรอกรหัสผ่านอีกครั้ง' : 'Re-enter password'}
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#EA580C]"
                  />
                </div>
              </label>
            )}

            {visibleError && (
              <div
                role="alert"
                data-testid="auth-form-error"
                className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 leading-relaxed space-y-2"
              >
                <p>{visibleError}</p>
                {visibleError.includes('Firebase Console') && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void handleGoogleAuth()}
                      className="px-2.5 py-1 rounded-md bg-[#EA580C] hover:bg-[#C2410C] text-white font-semibold cursor-pointer"
                    >
                      {lang === 'th'
                        ? 'เข้าสู่ระบบด้วย Google เลย'
                        : 'Sign in with Google now'}
                    </button>
                    <a
                      href={`https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/authentication/providers`}
                      target="_blank"
                      rel="noreferrer"
                      className="underline font-semibold text-red-800 hover:text-red-950"
                    >
                      {lang === 'th'
                        ? 'เปิดตั้งค่า Firebase Auth'
                        : 'Open Firebase Auth Settings'}
                    </a>
                  </div>
                )}
              </div>
            )}

            {infoNotice && (
              <div
                data-testid="auth-info-notice"
                className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 flex items-start gap-2"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                <span>{infoNotice}</span>
              </div>
            )}

            <button
              type="submit"
              data-testid={mode === 'login' ? 'auth-login-submit' : 'auth-register-submit'}
              disabled={signingIn}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#EA580C] hover:bg-[#C2410C] text-white text-sm font-semibold transition-colors cursor-pointer disabled:opacity-60"
            >
              {signingIn && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {mode === 'login'
                  ? lang === 'th'
                    ? 'เข้าสู่ระบบและเปิด Simulator'
                    : 'Sign In & Open Simulator'
                  : lang === 'th'
                    ? 'สมัครสมาชิกและเปิด Simulator'
                    : 'Create Account & Open Simulator'}
              </span>
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
