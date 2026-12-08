'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { mapFirebaseAuthError } from '@/lib/authValidation';
import { syncUserProfile } from '@/lib/cloudProjects';
import { auth, googleProvider, testConnection } from '@/lib/firebase';
import type { Language } from '@/lib/types';

interface FirebaseAuthContextValue {
  user: User | null;
  authReady: boolean;
  signingIn: boolean;
  authError: string | null;
  clearAuthError: () => void;
  signInWithGoogle: (lang?: Language) => Promise<User | null>;
  signInWithEmail: (
    email: string,
    password: string,
    lang?: Language,
  ) => Promise<User | null>;
  registerWithEmail: (params: {
    displayName: string;
    email: string;
    password: string;
    lang?: Language;
  }) => Promise<User | null>;
  sendPasswordReset: (email: string, lang?: Language) => Promise<boolean>;
  resendVerificationEmail: () => Promise<boolean>;
  refreshAuthUser: () => Promise<User | null>;
  signOut: () => Promise<void>;
}

const FirebaseAuthContext = createContext<FirebaseAuthContextValue>({
  user: null,
  authReady: false,
  signingIn: false,
  authError: null,
  clearAuthError: () => {},
  signInWithGoogle: async () => null,
  signInWithEmail: async () => null,
  registerWithEmail: async () => null,
  sendPasswordReset: async () => false,
  resendVerificationEmail: async () => false,
  refreshAuthUser: async () => null,
  signOut: async () => {},
});

export function useFirebaseAuth(): FirebaseAuthContextValue {
  return useContext(FirebaseAuthContext);
}

export default function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const clearAuthError = useCallback(() => {
    setAuthError(null);
  }, []);

  useEffect(() => {
    void testConnection();
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser && nextUser.emailVerified) {
        void syncUserProfile(nextUser).catch(() => {
          // Non-fatal: profile sync errors are surfaced inside handleFirestoreError
        });
      }
    });
    return unsubscribe;
  }, []);

  const signInWithGoogle = useCallback(async (lang: Language = 'th'): Promise<User | null> => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      setUser(cred.user);
      setAuthReady(true);
      if (cred.user && cred.user.emailVerified) {
        void syncUserProfile(cred.user).catch(() => {
          // Non-fatal: keep sign-in active even if profile sync hits transient error
        });
      }
      return cred.user;
    } catch (err: unknown) {
      const mapped = mapFirebaseAuthError(err, lang);
      if (mapped) {
        setAuthError(mapped);
      }
      return null;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signInWithEmail = useCallback(
    async (email: string, password: string, lang: Language = 'th'): Promise<User | null> => {
      setSigningIn(true);
      setAuthError(null);
      try {
        const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
        setUser(cred.user);
        setAuthReady(true);
        if (cred.user && cred.user.emailVerified) {
          void syncUserProfile(cred.user).catch(() => {});
        }
        return cred.user;
      } catch (err: unknown) {
        const mapped = mapFirebaseAuthError(err, lang);
        if (mapped) {
          setAuthError(mapped);
        }
        return null;
      } finally {
        setSigningIn(false);
      }
    },
    [],
  );

  const registerWithEmail = useCallback(
    async ({
      displayName,
      email,
      password,
      lang = 'th',
    }: {
      displayName: string;
      email: string;
      password: string;
      lang?: Language;
    }): Promise<User | null> => {
      setSigningIn(true);
      setAuthError(null);
      try {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        const cleanName = displayName.trim();
        if (cleanName) {
          await updateProfile(cred.user, { displayName: cleanName });
          await cred.user.reload();
        }
        const resolvedUser = auth.currentUser ?? cred.user;
        setUser(resolvedUser);
        setAuthReady(true);
        void sendEmailVerification(resolvedUser).catch(() => {
          // Non-fatal: member can resend verification inside CloudProjectsDrawer
        });
        return resolvedUser;
      } catch (err: unknown) {
        const mapped = mapFirebaseAuthError(err, lang);
        if (mapped) {
          setAuthError(mapped);
        }
        return null;
      } finally {
        setSigningIn(false);
      }
    },
    [],
  );

  const sendPasswordReset = useCallback(
    async (email: string, lang: Language = 'th'): Promise<boolean> => {
      setSigningIn(true);
      setAuthError(null);
      try {
        await sendPasswordResetEmail(auth, email.trim());
        return true;
      } catch (err: unknown) {
        const mapped = mapFirebaseAuthError(err, lang);
        if (mapped) {
          setAuthError(mapped);
        }
        return false;
      } finally {
        setSigningIn(false);
      }
    },
    [],
  );

  const resendVerificationEmail = useCallback(async (): Promise<boolean> => {
    if (!auth.currentUser) return false;
    try {
      await sendEmailVerification(auth.currentUser);
      return true;
    } catch {
      return false;
    }
  }, []);

  const refreshAuthUser = useCallback(async (): Promise<User | null> => {
    if (!auth.currentUser) return null;
    await reload(auth.currentUser);
    const refreshed = auth.currentUser;
    setUser(refreshed);
    if (refreshed && refreshed.emailVerified) {
      void syncUserProfile(refreshed).catch(() => {});
    }
    return refreshed;
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    setAuthError(null);
    await firebaseSignOut(auth);
  }, []);

  return (
    <FirebaseAuthContext.Provider
      value={{
        user,
        authReady,
        signingIn,
        authError,
        clearAuthError,
        signInWithGoogle,
        signInWithEmail,
        registerWithEmail,
        sendPasswordReset,
        resendVerificationEmail,
        refreshAuthUser,
        signOut,
      }}
    >
      {children}
    </FirebaseAuthContext.Provider>
  );
}
