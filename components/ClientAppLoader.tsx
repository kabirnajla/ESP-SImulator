'use client';

import dynamic from 'next/dynamic';

const StudioEntryShell = dynamic(() => import('@/components/StudioEntryShell'), {
  ssr: false,
  loading: () => (
    <div className="min-h-screen flex items-center justify-center bg-[#F2E8DA] text-stone-700 text-sm font-medium">
      Loading ESP32 Studio...
    </div>
  ),
});

export default function ClientAppLoader() {
  return <StudioEntryShell />;
}
