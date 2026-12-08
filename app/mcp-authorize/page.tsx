'use client';

import React, { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, Cpu, ShieldCheck, UserCheck, XCircle } from 'lucide-react';
import { useFirebaseAuth } from '@/components/FirebaseProvider';

function McpAuthorizeContent() {
  const params = useSearchParams();
  const { user } = useFirebaseAuth();
  const clientId = params.get('client_id') || '';
  const clientName = params.get('client_name') || 'External MCP Client';
  const redirectUri = params.get('redirect_uri') || '';
  const scope = params.get('scope') || 'mcp:tools';
  const state = params.get('state') || '';
  const codeChallenge = params.get('code_challenge') || '';
  const codeChallengeMethod = params.get('code_challenge_method') || 'S256';
  const resource = params.get('resource') || '';

  const [bridgeToken, setBridgeToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const missingRequired = !clientId || !redirectUri || !codeChallenge;

  const submitDecision = async (approved: boolean) => {
    setSubmitting(true);
    setError(null);
    try {
      const firebaseIdToken = approved && user ? await user.getIdToken().catch(() => null) : null;
      const res = await fetch('/api/mcp/oauth/authorize', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approved,
          client_id: clientId,
          redirect_uri: redirectUri,
          scope,
          state,
          code_challenge: codeChallenge,
          code_challenge_method: codeChallengeMethod,
          resource,
          bridge_token: bridgeToken.trim() || undefined,
          firebase_id_token: firebaseIdToken || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; redirectTo?: string; error?: string };
      if (!res.ok || !data.ok || !data.redirectTo) {
        setError(data.error || 'ไม่สามารถยืนยันการเชื่อมต่อได้');
        setSubmitting(false);
        return;
      }
      window.location.assign(data.redirectTo);
    } catch {
      setError('เกิดข้อผิดพลาดระหว่างสื่อสารกับเซิร์ฟเวอร์');
      setSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center bg-[#F2E8DA] text-[#1C1917] p-6">
      <div className="max-w-md w-full rounded-2xl border border-[#D6C6AF] bg-[#FAF3E6] shadow-lg p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#EA580C]/15 border border-[#EA580C]/30 flex items-center justify-center">
            <Cpu className="w-5 h-5 text-[#EA580C]" />
          </div>
          <div>
            <h1 className="text-base font-bold text-stone-950">อนุญาตการเชื่อมต่อ MCP</h1>
            <p className="text-xs text-stone-600">ESP32 Studio OAuth 2.1 Authorization</p>
          </div>
        </div>

        {missingRequired ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
            พารามิเตอร์ OAuth ไม่ครบถ้วน กรุณาเริ่มการเชื่อมต่อใหม่จาก Gemini Web หรือไคลเอ็นต์ MCP ของคุณ
          </div>
        ) : (
          <>
            <div className="rounded-xl border border-[#D6C6AF] bg-[#F2E8DA] p-3.5 space-y-2 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-stone-900">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                <span>{clientName} ขอสิทธิ์ใช้งานเครื่องมือ ESP32 Studio</span>
              </div>
              <div className="text-[11px] text-stone-600 space-y-1">
                <div>
                  <span className="font-semibold text-stone-800">Client ID:</span>{' '}
                  <span className="font-mono">{clientId}</span>
                </div>
                <div>
                  <span className="font-semibold text-stone-800">สิทธิ์ (Scope):</span>{' '}
                  <span className="font-mono">{scope}</span>
                </div>
                <div className="truncate">
                  <span className="font-semibold text-stone-800">ปลายทางกลับ:</span>{' '}
                  <span className="font-mono">{redirectUri}</span>
                </div>
              </div>
            </div>

            {user ? (
              <div
                data-testid="mcp-oauth-firebase-binding"
                className="rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-950 flex items-start gap-2"
              >
                <UserCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-bold">ผูกกับบัญชี Firebase อัตโนมัติ (Permanent Account Link)</div>
                  <div className="text-[11px] text-emerald-800">
                    เชื่อมต่อภายใต้ <span className="font-mono font-semibold">{user.email || user.uid}</span> —
                    ไม่ว่าคุณจะรีเฟรชหรือเปิดแท็บใหม่ Gemini Web จะส่งคำสั่งเข้าแท็บล่าสุดให้เสมอ
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-[#D6C6AF] bg-[#EFE4D3] px-3.5 py-2.5 text-[11px] text-stone-700 leading-relaxed">
                โหมดผู้เยี่ยมชม: ระบบจะผูกผ่านคุกกี้เบราว์เซอร์เดียวกันอัตโนมัติ (หากต้องการผูกข้ามอุปกรณ์ถาวร กรุณาล็อกอินบัญชี Firebase บนหน้าหลัก ESP32 Studio)
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="bridge-token-input"
                className="block text-xs font-semibold text-stone-800"
              >
                Studio Session Token (ไม่บังคับ — ผูกอัตโนมัติในเบราว์เซอร์นี้)
              </label>
              <input
                id="bridge-token-input"
                type="password"
                value={bridgeToken}
                onChange={(e) => setBridgeToken(e.target.value)}
                placeholder="เว้นว่างไว้เพื่อผูกกับแท็บ ESP32 Studio อัตโนมัติ"
                className="w-full rounded-xl border border-[#CDBEAA] bg-white px-3 py-2 text-xs font-mono text-stone-900 focus:outline-none focus:ring-2 focus:ring-[#EA580C]/40"
              />
              <p className="text-[11px] text-stone-600 leading-relaxed">
                เมื่อกดอนุญาต Gemini Web จะใช้งานเครื่องมือ <code className="font-mono">studio_inspect</code> และ <code className="font-mono">studio_execute</code> กับแท็บที่เปิดอยู่ได้ทันที
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
              >
                {error}
              </div>
            )}

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={submitting}
                data-testid="mcp-oauth-approve-btn"
                onClick={() => void submitDecision(true)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{submitting ? 'กำลังยืนยัน...' : 'อนุญาตเชื่อมต่อ'}</span>
              </button>
              <button
                type="button"
                disabled={submitting}
                data-testid="mcp-oauth-deny-btn"
                onClick={() => void submitDecision(false)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#E6D9C5] text-stone-800 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <XCircle className="w-4 h-4" />
                <span>ยกเลิก</span>
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}

export default function McpAuthorizePage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen flex items-center justify-center bg-[#F2E8DA] text-stone-700 text-sm">
          กำลังโหลดหน้ายืนยันสิทธิ์ MCP...
        </main>
      }
    >
      <McpAuthorizeContent />
    </Suspense>
  );
}
