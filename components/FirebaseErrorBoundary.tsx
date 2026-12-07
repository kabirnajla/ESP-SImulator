'use client';

import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { FIREBASE_DATABASE_ID, FIREBASE_PROJECT_ID } from '@/lib/firebase';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  isQuotaError: boolean;
}

export default class FirebaseErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '', isQuotaError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const raw = error?.message || 'Unexpected application error';
    const isQuotaError = /Quota exceeded/i.test(raw);
    return { hasError: true, message: raw, isQuotaError };
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const upgradeUrl = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/firestore/databases/${FIREBASE_DATABASE_ID}/data?openUpgradeDialog=true`;

    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F2E8DA] p-6 text-stone-900">
        <div className="max-w-lg w-full rounded-2xl border border-[#D6C6AF] bg-[#FAF3E6] p-6 shadow-sm space-y-4">
          <div className="flex items-center gap-2.5 text-[#C2410C]">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <h2 className="text-base font-bold">
              {this.state.isQuotaError
                ? 'Firebase Free-Tier Daily Quota Reached'
                : 'เกิดข้อผิดพลาดในการเชื่อมต่อฐานข้อมูล'}
            </h2>
          </div>
          <p className="text-sm text-stone-600 leading-relaxed">
            {this.state.isQuotaError
              ? 'โควต้าการใช้งานรายวันของ Cloud Firestore เต็มแล้ว โควต้าจะรีเซ็ตใหม่ในวันถัดไป (เที่ยงคืนเวลา Pacific) หรือสามารถอัปเกรดแผนได้จาก Firebase Console'
              : 'ระบบไม่สามารถดำเนินการกับ Cloud Firestore ได้ คุณสามารถกดรีเฟรชเพื่อกลับเข้าสู่โหมดใช้งานบนเครื่องต่อได้ทันที'}
          </p>
          {this.state.isQuotaError && (
            <a
              href={upgradeUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-block text-xs font-semibold text-[#EA580C] underline"
            >
              Open Firebase Console Database Settings
            </a>
          )}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '', isQuotaError: false })}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>กลับเข้าสู่หน้าทำงาน</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
