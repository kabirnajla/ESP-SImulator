'use client';

import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import FirebaseErrorBoundary from '@/components/FirebaseErrorBoundary';
import FirebaseProvider from '@/components/FirebaseProvider';
import LandingShowcase from '@/components/LandingShowcase';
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
  const [view, setView] = useState<'landing' | 'simulator'>(() =>
    hasDirectEntryQuery() ? 'simulator' : 'landing',
  );
  const [lang, setLang] = useState<Language>('th');
  const [launchPresetId, setLaunchPresetId] = useState<string | null>(null);

  if (view === 'landing') {
    return (
      <LandingShowcase
        lang={lang}
        onChangeLang={setLang}
        onEnterSimulator={(presetId?: string) => {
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
