'use client';

import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import type { User } from 'firebase/auth';
import FirebaseErrorBoundary from '@/components/FirebaseErrorBoundary';
import FirebaseProvider, { useFirebaseAuth } from '@/components/FirebaseProvider';
import LandingShowcase from '@/components/LandingShowcase';
import { auth } from '@/lib/firebase';
import type { Language } from '@/lib/types';

const Esp32StudioApp = dynamic(() => import('@/components/Esp32StudioApp'), {
  ssr: false,
  loading: () => (
    <div className="min-h-screen flex items-center justify-center bg-[#F2E8DA] text-stone-700 text-sm font-medium">
      กำลังเปิดห้องแลป ESP32 3D Simulator...
    </div>
  ),
});

function hasDirectEntryQuery(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('autostart') === '1' || params.has('project');
}

function StudioEntryContent() {
  const { user, authReady } = useFirebaseAuth();
  const [allowDirectBypass] = useState<boolean>(hasDirectEntryQuery);
  const [view, setView] = useState<'landing' | 'simulator'>(() =>
    hasDirectEntryQuery() ? 'simulator' : 'landing',
  );
  const [lang, setLang] = useState<Language>('th');
  const [launchPresetId, setLaunchPresetId] = useState<string | null>(null);

  const activeUser = user ?? auth.currentUser;
  const canAccessSimulator = Boolean(activeUser) || allowDirectBypass;
  const effectiveView =
    view === 'simulator' && authReady && !canAccessSimulator ? 'landing' : view;

  if (effectiveView === 'simulator' && !authReady && !allowDirectBypass && !activeUser) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F2E8DA] text-stone-700 text-sm font-medium">
        กำลังตรวจสอบสถานะสมาชิก...
      </div>
    );
  }

  if (effectiveView === 'landing') {
    return (
      <LandingShowcase
        lang={lang}
        onChangeLang={setLang}
        onEnterSimulator={(presetId?: string, authenticatedUser?: User | null) => {
          const resolvedUser = authenticatedUser ?? user ?? auth.currentUser;
          if (!resolvedUser && !allowDirectBypass) {
            return;
          }
          setLaunchPresetId(presetId ?? null);
          setView('simulator');
        }}
      />
    );
  }

  return (
    <Esp32StudioApp
      initialLang={lang}
      initialPresetId={launchPresetId}
      onBackToHome={() => {
        setLaunchPresetId(null);
        setView('landing');
      }}
    />
  );
}

export default function StudioEntryShell() {
  return (
    <FirebaseErrorBoundary>
      <FirebaseProvider>
        <StudioEntryContent />
      </FirebaseProvider>
    </FirebaseErrorBoundary>
  );
}
