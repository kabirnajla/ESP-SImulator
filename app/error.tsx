'use client';

import React, { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  isChunkLoadFailure,
  triggerGuardedChunkReload,
} from '@/components/ChunkRecoveryGuard';

export default function AppErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const chunkError = isChunkLoadFailure(error);

  useEffect(() => {
    if (chunkError) {
      triggerGuardedChunkReload();
    }
  }, [chunkError]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F2E8DA] text-[#1C1917] p-6">
      <div className="max-w-md w-full rounded-2xl border border-[#D6C6AF] bg-[#FAF3E6] p-6 shadow-sm space-y-4">
        <div className="space-y-1.5">
          <h1 className="text-lg font-bold text-stone-900">
            {chunkError ? 'กำลังโหลดไฟล์ระบบใหม่...' : 'เกิดข้อผิดพลาดชั่วคราว'}
          </h1>
          <p className="text-sm text-stone-600 leading-relaxed">
            {chunkError
              ? 'การโหลดโมดูลของหน้าเว็บขาดช่วงหรือหมดเวลา กดปุ่มด้านล่างเพื่อโหลดหน้าเว็บใหม่ได้ทันที'
              : 'ระบบไม่สามารถแสดงผลหน้านี้ได้ชั่วคราว กรุณาลองใหม่อีกครั้งหรือรีเฟรชหน้าเว็บ'}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#EA580C] hover:bg-[#C2410C] text-white text-sm font-semibold cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            <span>โหลดหน้าเว็บใหม่</span>
          </button>
          <button
            type="button"
            onClick={() => reset()}
            className="px-4 py-2 rounded-xl border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#E7DAC6] text-stone-800 text-sm font-semibold cursor-pointer"
          >
            ลองอีกครั้ง
          </button>
        </div>
      </div>
    </div>
  );
}
