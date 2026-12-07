'use client';

import React, { useCallback, useState } from 'react';
import Image from 'next/image';
import {
  ArrowRight,
  Box,
  Cpu,
  Globe,
  LogIn,
  LogOut,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import AuthModal, { type AuthModalMode } from '@/components/AuthModal';
import { useFirebaseAuth } from '@/components/FirebaseProvider';
import LandingBoard3D from '@/components/LandingBoard3D';
import {
  AutonomousShowcaseFrame,
  evaluateShowcaseTimeline,
  LANDING_SCENES,
} from '@/lib/landingDemos';
import type { Language } from '@/lib/types';

export interface LandingShowcaseProps {
  lang: Language;
  onChangeLang: (next: Language) => void;
  onEnterSimulator: (presetId?: string, authenticatedUser?: User | null) => void;
}

export default function LandingShowcase({
  lang,
  onChangeLang,
  onEnterSimulator,
}: LandingShowcaseProps) {
  const { user, clearAuthError, signOut } = useFirebaseAuth();

  const [showcaseFrame, setShowcaseFrame] = useState<AutonomousShowcaseFrame>(() =>
    evaluateShowcaseTimeline(0.1),
  );
  const [workbenchImgError, setWorkbenchImgError] = useState(false);
  const [cadImgError, setCadImgError] = useState(false);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('login');
  const [pendingPresetId, setPendingPresetId] = useState<string | null>(null);
  const [authBanner, setAuthBanner] = useState<string | null>(null);

  const handleTelemetryFrame = useCallback((frame: AutonomousShowcaseFrame) => {
    setShowcaseFrame(frame);
  }, []);

  const openAuthGate = (
    mode: AuthModalMode,
    presetId: string | null = null,
    banner: string | null = null,
  ) => {
    clearAuthError();
    setAuthModalMode(mode);
    setPendingPresetId(presetId);
    setAuthBanner(banner);
    setAuthModalOpen(true);
  };

  const handleRequestSimulatorEntry = (presetId?: string, labTitle?: string) => {
    if (user) {
      onEnterSimulator(presetId, user);
      return;
    }
    const banner = labTitle
      ? lang === 'th'
        ? `กรุณาเข้าสู่ระบบหรือสมัครสมาชิกก่อนเปิดแลป "${labTitle}"`
        : `Please sign in or register before opening "${labTitle}".`
      : lang === 'th'
        ? 'กรุณาเข้าสู่ระบบหรือสมัครสมาชิกก่อนเข้าใช้งาน ESP32 Simulator'
        : 'Please sign in or register before entering the ESP32 Simulator.';
    openAuthGate('login', presetId ?? null, banner);
  };

  const activeScene =
    LANDING_SCENES[showcaseFrame.sceneIndex] ?? LANDING_SCENES[0];

  return (
    <div
      id="top"
      data-testid="landing-showcase"
      className="min-h-screen flex flex-col bg-[#F2E8DA] text-[#141413]"
    >
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#F2E8DA]/95 border-b border-[#D6C6AF]">
        <div className="max-w-[1360px] mx-auto px-5 lg:px-10 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#top"
            className="inline-flex items-center gap-2 text-lg font-bold tracking-tight text-stone-950 whitespace-nowrap shrink-0"
          >
            <Cpu className="w-5 h-5 text-[#EA580C]" />
            <span className="font-display">ESP32 Studio</span>
          </a>

          {/* Zone 2: 4 Clean Single-Line Nav Links */}
          <nav
            aria-label="Primary Navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-stone-600"
          >
            <a
              href="#workflow"
              className="hover:text-stone-950 transition-colors whitespace-nowrap shrink-0"
            >
              {lang === 'th' ? 'ขั้นตอนการทำงาน' : 'Workflow'}
            </a>
            <a
              href="#capabilities"
              className="hover:text-stone-950 transition-colors whitespace-nowrap shrink-0"
            >
              {lang === 'th' ? 'จำลองวงจร 3D' : '3D Workbench'}
            </a>
            <a
              href="#enclosure"
              className="hover:text-stone-950 transition-colors whitespace-nowrap shrink-0"
            >
              {lang === 'th' ? 'ออกแบบกล่อง STL' : 'Case CAD'}
            </a>
            <a
              href="#labs"
              className="hover:text-stone-950 transition-colors whitespace-nowrap shrink-0"
            >
              {lang === 'th' ? 'แลปพร้อมเล่น' : 'Starter Labs'}
            </a>
          </nav>

          {/* Zone 3: Membership Entry Actions */}
          <div className="flex items-center gap-2.5 shrink-0">
            {user ? (
              <>
                <span className="hidden lg:inline-flex items-center gap-1.5 text-xs font-medium text-stone-700 whitespace-nowrap">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="max-w-[140px] truncate">
                    {user.displayName || user.email}
                  </span>
                </span>
                <button
                  type="button"
                  data-testid="landing-header-signout-btn"
                  onClick={() => void signOut()}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-800 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">
                    {lang === 'th' ? 'ออกจากระบบ' : 'Sign Out'}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="landing-header-launch-btn"
                  onClick={() => handleRequestSimulatorEntry()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>{lang === 'th' ? 'เข้าสู่ Simulator' : 'Open Simulator'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="landing-header-login-btn"
                  onClick={() => openAuthGate('login')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-800 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5 text-[#EA580C]" />
                  <span>{lang === 'th' ? 'เข้าสู่ระบบ' : 'Login'}</span>
                </button>
                <button
                  type="button"
                  data-testid="landing-header-register-btn"
                  onClick={() => openAuthGate('register')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>{lang === 'th' ? 'สมัครสมาชิก' : 'Register'}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Section 1: Flagship Hero + Locked Auto-Running 3D Hardware Showcase */}
        <section className="max-w-[1360px] mx-auto px-5 lg:px-10 pt-10 pb-16 lg:pt-14 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            {/* Left Column (5/12): Elevated Editorial Proposition & Entry CTAs */}
            <div className="lg:col-span-5 flex flex-col justify-between gap-8 py-1">
              <div className="space-y-6">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-2 text-xs font-medium text-stone-500">
                    <span>ESP32-WROOM-32</span>
                    <span aria-hidden="true">·</span>
                    <span>3D Circuit Lab</span>
                    <span aria-hidden="true">·</span>
                    <span>STL Enclosure CAD</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onChangeLang(lang === 'th' ? 'en' : 'th')}
                    aria-label="Toggle language"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-800 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                  >
                    <Globe className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span>{lang === 'th' ? 'TH' : 'EN'}</span>
                  </button>
                </div>

                <h1 className="font-display text-[clamp(2.25rem,3.6vw,3.35rem)] font-bold leading-[1.08] tracking-tight text-stone-950 [text-wrap:balance]">
                  {lang === 'th'
                    ? 'จำลองวงจร ESP32 สามมิติ เขียนโค้ดจริง ปั้นกล่องพิมพ์ 3D ในที่เดียว'
                    : 'Simulate ESP32 circuits in 3D, run real firmware, and export STL cases.'}
                </h1>

                <p className="text-base leading-relaxed text-stone-600 max-w-lg">
                  {lang === 'th'
                    ? 'ต่อสายไฟบนบอร์ด 3D มาตรฐาน KiCad วัดแรงดันขา GPIO ด้วยตัวแก้สมการไฟฟ้า MNA รันโค้ด C++ / MicroPython พร้อมดูกราฟ Serial Plotter และบันทึกโปรเจกต์ขึ้น Cloud Firestore ได้ทันที'
                    : 'Wire realistic KiCad 3D hardware, validate electrical behavior with MNA physics, execute C++ or MicroPython firmware with Serial Plotter, and sync every lab project to Cloud Firestore.'}
                </p>

                {/* Primary Entry Actions (Member-Gated) */}
                {user ? (
                  <div className="space-y-3 pt-1">
                    <div className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5">
                      <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                      <span>
                        {lang === 'th'
                          ? `เข้าสู่ระบบแล้ว: ${user.displayName || user.email}`
                          : `Signed in as ${user.displayName || user.email}`}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        data-testid="landing-enter-simulator-btn"
                        onClick={() => handleRequestSimulatorEntry()}
                        className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-[#EA580C] hover:bg-[#C2410C] text-white text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <span>
                          {lang === 'th' ? 'เข้าสู่ Simulator เลย' : 'Launch Simulator'}
                        </span>
                        <ArrowRight className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        data-testid="landing-signout-btn"
                        onClick={() => void signOut()}
                        className="inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-800 text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <LogOut className="w-4 h-4" />
                        <span>{lang === 'th' ? 'ออกจากระบบ' : 'Sign Out'}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        data-testid="landing-auth-register-btn"
                        onClick={() => openAuthGate('register')}
                        className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-[#EA580C] hover:bg-[#C2410C] text-white text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <UserPlus className="w-4 h-4" />
                        <span>
                          {lang === 'th'
                            ? 'สมัครสมาชิก / เข้าสู่ระบบ'
                            : 'Register / Sign In'}
                        </span>
                      </button>

                      <button
                        type="button"
                        data-testid="landing-enter-simulator-btn"
                        onClick={() => handleRequestSimulatorEntry()}
                        className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-900 text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <span>
                          {lang === 'th' ? 'เข้าสู่ Simulator' : 'Enter Simulator'}
                        </span>
                        <ArrowRight className="w-4 h-4 text-[#EA580C]" />
                      </button>
                    </div>

                    <p className="text-xs text-stone-600">
                      {lang === 'th'
                        ? 'ต้องเข้าสู่ระบบหรือสมัครสมาชิกก่อนเข้าใช้งาน Simulator เพื่อบันทึกวงจร โค้ด และไฟล์กล่อง STL บน Cloud Firestore'
                        : 'Sign in or create a free member account to enter the Simulator and save your circuits, firmware, and STL enclosures.'}
                    </p>
                  </div>
                )}
              </div>

              {/* Architectural Proof Strip */}
              <div className="grid grid-cols-3 gap-6 pt-7 border-t border-[#D6C6AF]">
                <div>
                  <div className="font-display text-2xl font-bold text-stone-950 tabular-nums">
                    100+
                  </div>
                  <div className="text-xs text-stone-500 mt-1">
                    {lang === 'th' ? 'โมเดลฮาร์ดแวร์ 3D' : '3D Hardware Models'}
                  </div>
                </div>
                <div>
                  <div className="font-display text-2xl font-bold text-stone-950 tabular-nums">
                    4
                  </div>
                  <div className="text-xs text-stone-500 mt-1">
                    {lang === 'th' ? 'โหมดรันโค้ดจริง' : 'Firmware Engines'}
                  </div>
                </div>
                <div>
                  <div className="font-display text-2xl font-bold text-stone-950">
                    STL
                  </div>
                  <div className="text-xs text-stone-500 mt-1">
                    {lang === 'th' ? 'ส่งออกกล่องพิมพ์ 3D' : 'Print-Ready Cases'}
                  </div>
                </div>
              </div>
            </div>

            {/* Right Column (7/12): Locked Auto-Running 3D Live Presentation Stage */}
            <div
              data-testid="landing-locked-showcase"
              data-scene-id={activeScene.id}
              className="lg:col-span-7 rounded-3xl border border-[#D6C6AF] bg-[#F2E8DA] overflow-hidden flex flex-col min-h-[520px] lg:min-h-[600px] shadow-[0_24px_60px_-28px_rgba(20,20,19,0.22)] pointer-events-none select-none"
            >
              {/* Auto-Cycle Hairline Progress Bar */}
              <div className="h-[3px] w-full bg-[#DFD1BC] overflow-hidden">
                <div
                  className="h-full bg-[#EA580C] transition-transform duration-150 ease-linear origin-left"
                  style={{
                    transform: `scaleX(${Math.max(0.03, showcaseFrame.sceneProgress)})`,
                  }}
                />
              </div>

              {/* Read-Only Exhibition Caption Bar (Non-Interactive) */}
              <div className="px-5 py-3.5 bg-[#FAF3E6] border-b border-[#D6C6AF] flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-[11px] font-mono text-stone-600 tabular-nums">
                    <span className="font-semibold text-[#C2410C]">
                      {activeScene.orderLabel} / 03
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {lang === 'th'
                        ? 'ตัวอย่างการทำงานจริงแบบอัตโนมัติ'
                        : 'Autonomous 3D Hardware Preview'}
                    </span>
                  </div>
                  <div
                    data-testid="showcase-active-title"
                    className="font-display text-sm sm:text-base font-bold text-stone-950 truncate mt-0.5"
                  >
                    {lang === 'th' ? activeScene.titleTh : activeScene.titleEn}
                  </div>
                </div>

                {/* Read-Only Sequence Indicator (3 subtle bars, not clickable) */}
                <div className="flex items-center gap-1.5 shrink-0" aria-hidden="true">
                  {LANDING_SCENES.map((sc, idx) => (
                    <span
                      key={sc.id}
                      className={`h-1.5 rounded-full transition-all duration-300 ${
                        idx === showcaseFrame.sceneIndex
                          ? 'w-7 bg-[#EA580C]'
                          : 'w-2 bg-[#CDBEAA]'
                      }`}
                    />
                  ))}
                </div>
              </div>

              {/* 100% Locked Live 3D ESP32 Canvas */}
              <div className="relative flex-1 min-h-[410px] w-full">
                <LandingBoard3D onTelemetryFrame={handleTelemetryFrame} />
              </div>

              {/* Read-Only Dark Obsidian Firmware & Electrical Telemetry Strip */}
              <div className="px-5 py-3.5 bg-[#141413] text-stone-200 flex items-center justify-between gap-4 flex-wrap">
                <code
                  data-testid="showcase-live-code"
                  className="text-xs font-mono text-orange-300 truncate max-w-full sm:max-w-[66%]"
                >
                  {showcaseFrame.liveCodeLine}
                </code>
                <div
                  data-testid="showcase-live-metrics"
                  className="flex items-center gap-2.5 text-[11.5px] font-mono text-stone-400 tabular-nums whitespace-nowrap shrink-0"
                >
                  <span className="text-stone-100 font-semibold">
                    3.30V · {showcaseFrame.busCurrentMa.toFixed(1)} mA
                  </span>
                  <span aria-hidden="true" className="text-stone-600">|</span>
                  <span className={showcaseFrame.gpio2High ? 'text-sky-300' : 'text-stone-500'}>
                    GPIO2 {showcaseFrame.gpio2High ? 'HIGH' : 'LOW'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Clean 3-Step Studio Workflow */}
        <section
          id="workflow"
          className="border-t border-[#D6C6AF] bg-[#EAE0D0] py-16 lg:py-20"
        >
          <div className="max-w-[1360px] mx-auto px-5 lg:px-10 space-y-10">
            <div className="max-w-2xl space-y-2.5">
              <div className="text-xs font-semibold text-[#C2410C]">
                {lang === 'th' ? 'ออกแบบครบตั้งแต่ต้นจนผลิตจริง' : 'From Idea to Print-Ready Hardware'}
              </div>
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-stone-950 [text-wrap:balance]">
                {lang === 'th'
                  ? 'สามขั้นตอนจากไอเดียวงจร สู่ชิ้นงานพร้อมส่งพิมพ์ 3D'
                  : 'Three clear steps from first wire to a finished 3D-printed enclosure.'}
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-8 pt-2">
              <div className="space-y-3 border-t border-[#CEBEA6] pt-6">
                <div className="text-xs font-mono font-semibold text-[#C2410C]">01</div>
                <h3 className="font-display text-lg font-bold text-stone-950">
                  {lang === 'th' ? 'วางอุปกรณ์และต่อสาย 3D' : 'Assemble & Wire in 3D'}
                </h3>
                <p className="text-sm text-stone-700 leading-relaxed">
                  {lang === 'th'
                    ? 'เลือกบอร์ด ESP32, Breadboard 400 รู, จอ OLED, เซ็นเซอร์ และเซอร์โวกว่า 100 ชิ้น แล้วต่อสาย DuPont พร้อมตรวจเช็กไฟลัดวงจรและแรงดันทุกขาแบบเรียลไทม์'
                    : 'Drop ESP32 boards, breadboards, OLED screens, sensors, and servos onto the 3D bench with live netlist validation and electrical safety checks.'}
                </p>
              </div>

              <div className="space-y-3 border-t border-[#CEBEA6] pt-6">
                <div className="text-xs font-mono font-semibold text-[#C2410C]">02</div>
                <h3 className="font-display text-lg font-bold text-stone-950">
                  {lang === 'th' ? 'รันโค้ดจริงและวัดสัญญาณสด' : 'Execute Firmware & Probe Signals'}
                </h3>
                <p className="text-sm text-stone-700 leading-relaxed">
                  {lang === 'th'
                    ? 'เขียนและรันโค้ด Arduino C++, MicroPython หรือ RISC-V ส่งคำสั่งผ่าน Serial Monitor สองทาง ดูกราฟ Plotter และวัดแรงดัน/กระแสทุกจุดในวงจร'
                    : 'Run Arduino C++, MicroPython, or RISC-V code with two-way Serial input, live Serial Plotter waveforms, and MNA voltage/current probes.'}
                </p>
              </div>

              <div className="space-y-3 border-t border-[#CEBEA6] pt-6">
                <div className="text-xs font-mono font-semibold text-[#C2410C]">03</div>
                <h3 className="font-display text-lg font-bold text-stone-950">
                  {lang === 'th' ? 'ปั้นกล่อง STL และบันทึกขึ้น Cloud' : 'Export STL Cases & Sync to Cloud'}
                </h3>
                <p className="text-sm text-stone-700 leading-relaxed">
                  {lang === 'th'
                    ? 'สร้างกล่อง 3D CAD เจาะรู USB/จอ OLED อัตโนมัติ ส่งออกไฟล์ .STL เพื่อพิมพ์จริง พร้อมบันทึกโปรเจกต์และส่งงานแลปเก็บไว้บน Firebase Cloud Firestore'
                    : 'Generate custom enclosures with automatic USB and OLED cutouts, export binary .STL files, and archive versioned lab checkpoints in Cloud Firestore.'}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Section 3: Asymmetric Studio Visual Proof Bento */}
        <section
          id="capabilities"
          className="border-t border-[#D6C6AF] bg-[#F2E8DA] py-16 lg:py-24"
        >
          <div className="max-w-[1360px] mx-auto px-5 lg:px-10 space-y-10">
            <div className="max-w-2xl space-y-2.5">
              <div className="text-xs font-semibold text-[#C2410C]">
                {lang === 'th' ? 'ความสามารถระดับห้องแลปวิศวกรรม' : 'Engineering-Grade Studio'}
              </div>
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-stone-950 [text-wrap:balance]">
                {lang === 'th'
                  ? 'ทดสอบได้สมจริงก่อนซื้ออุปกรณ์และสั่งผลิตกล่อง'
                  : 'Validate every circuit, signal, and millimeter before ordering hardware.'}
              </h2>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              <article className="lg:col-span-7 rounded-2xl border border-[#D6C6AF] bg-[#FAF3E6] overflow-hidden flex flex-col">
                <div className="aspect-[16/9] w-full bg-[#E6D9C5] overflow-hidden relative">
                  {!workbenchImgError ? (
                    <Image
                      src="/images/esp32_workbench_macro.jpg"
                      alt="ESP32 DevKit V1 wired with OLED display, DHT22 sensor, and SG90 servo on a drafting workbench"
                      width={1280}
                      height={720}
                      priority
                      referrerPolicy="no-referrer"
                      onError={() => setWorkbenchImgError(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center gap-2 text-stone-500 text-sm">
                      <Cpu className="w-5 h-5 text-[#EA580C]" />
                      <span>ESP32 3D Hardware Workbench</span>
                    </div>
                  )}
                </div>
                <div className="p-6 lg:p-7 space-y-2.5 flex-1">
                  <h3 className="font-display text-lg font-bold text-stone-950">
                    {lang === 'th'
                      ? '01. ห้องแลป 3D พร้อมตัวแก้สมการไฟฟ้า MNA และเครื่องมือวัดครบชุด'
                      : '01. 3D Hardware Workbench with MNA Electrical Physics'}
                  </h3>
                  <p className="text-sm text-stone-600 leading-relaxed">
                    {lang === 'th'
                      ? 'จำลองแรงดันขา GPIO กระแสรวมบนบัสไฟ และพฤติกรรมฮาร์ดแวร์จริงทั้ง OLED, DHT22, HC-SR04, เซอร์โว, รีเลย์ และทรานซิสเตอร์ 2N2222 พร้อมส่งคำสั่ง Serial สองทางและดูกราฟ Plotter สด'
                      : 'Simulate real GPIO voltages, bus currents, and peripherals including OLED, DHT22, HC-SR04, servos, relays, and NPN drivers alongside two-way Serial and Plotter tools.'}
                  </p>
                </div>
              </article>

              <article
                id="enclosure"
                className="lg:col-span-5 rounded-2xl border border-[#D6C6AF] bg-[#FAF3E6] overflow-hidden flex flex-col"
              >
                <div className="aspect-[4/3] w-full bg-[#E6D9C5] overflow-hidden relative">
                  {!cadImgError ? (
                    <Image
                      src="/images/esp32_case_cad_print.jpg"
                      alt="Precision matte charcoal 3D-printed custom electronics enclosure with OLED bezel and USB-C cutout beside an ESP32 board"
                      width={960}
                      height={720}
                      referrerPolicy="no-referrer"
                      onError={() => setCadImgError(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center gap-2 text-stone-500 text-sm">
                      <Box className="w-5 h-5 text-[#EA580C]" />
                      <span>Parametric STL Enclosure Designer</span>
                    </div>
                  )}
                </div>
                <div className="p-6 lg:p-7 space-y-2.5 flex-1">
                  <h3 className="font-display text-lg font-bold text-stone-950">
                    {lang === 'th'
                      ? '02. ปั้นกล่อง 3D CAD อัตโนมัติและส่งออกไฟล์ STL'
                      : '02. Parametric 3D Enclosure CAD & STL Export'}
                  </h3>
                  <p className="text-sm text-stone-600 leading-relaxed">
                    {lang === 'th'
                      ? 'คำนวณผนังกล่อง เสารองนอต M2/M2.5 ช่องเสียบ USB-C และช่องเจาะจอ OLED ตามตำแหน่งอุปกรณ์จริง แล้วส่งออกไฟล์ .STL แยกฝาและตัวกล่องพร้อมสั่งพิมพ์ได้ทันที'
                      : 'Auto-fit walls, PCB standoffs, USB-C ports, and display bezels around your live 3D layout, then export print-ready STL files in one click.'}
                  </p>
                </div>
              </article>

              <article className="lg:col-span-6 rounded-2xl border border-[#D6C6AF] bg-[#FAF3E6] p-6 lg:p-7 space-y-2.5">
                <h3 className="font-display text-lg font-bold text-stone-950">
                  {lang === 'th'
                    ? '03. รันเฟิร์มแวร์ 4 โหมด + ต่อ Compile Server จริง'
                    : '03. Four Firmware Engines & External C++ Compile Server'}
                </h3>
                <p className="text-sm text-stone-600 leading-relaxed">
                  {lang === 'th'
                    ? 'เลือกสลับรัน Arduino Fast TS, C++ g++ HAL จริง, MicroPython และ RISC-V C3 บนวงจรชุดเดียวกัน พร้อมรองรับการต่อ Docker Compile Server ภายนอกเมื่อ Deploy ขึ้น Cloudflare'
                    : 'Switch effortlessly between Arduino Fast TS, real g++ HAL compilation, MicroPython, and RISC-V C3—ready for Cloudflare static hosting plus Docker compile backends.'}
                </p>
              </article>

              <article
                id="cloud"
                className="lg:col-span-6 rounded-2xl border border-[#D6C6AF] bg-[#FAF3E6] p-6 lg:p-7 space-y-2.5"
              >
                <h3 className="font-display text-lg font-bold text-stone-950">
                  {lang === 'th'
                    ? '04. ระบบสมาชิก Cloud Firestore เก็บงานลูกค้าและส่งแลป'
                    : '04. Cloud Firestore Projects, Lab Checkpoints & Share Links'}
                </h3>
                <p className="text-sm text-stone-600 leading-relaxed">
                  {lang === 'th'
                    ? 'ล็อกอินด้วยบัญชี Google เพื่อบันทึกวงจร โค้ด และค่ากล่อง CAD ขึ้นฐานข้อมูล Firebase Firestore สร้าง Checkpoint ส่งงานแลปย้อนหลัง หรือเปิดสาธารณะเพื่อแชร์ลิงก์ให้เปิดรันต่อได้ทันที'
                    : 'Sign in with Google to save circuits, firmware, and case settings to Firestore, archive versioned lab submissions, and publish shareable live links.'}
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* Section 4: Curated Starter Labs */}
        <section id="labs" className="border-t border-[#D6C6AF] bg-[#EAE0D0] py-16 lg:py-20">
          <div className="max-w-[1360px] mx-auto px-5 lg:px-10 space-y-8">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#C2410C]">
                  {lang === 'th' ? 'เปิดเริ่มจากชุดแลปต้นแบบ' : 'Curated Starter Labs'}
                </div>
                <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-stone-950">
                  {lang === 'th'
                    ? 'เลือกวงจรที่แสดงด้านบนแล้วเข้าไปแก้ไขต่อใน Simulator ได้เลย'
                    : 'Pick any showcase circuit and open it straight inside the Simulator'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => handleRequestSimulatorEntry()}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#C2410C] hover:text-[#9A3412] cursor-pointer whitespace-nowrap"
              >
                <span>
                  {lang === 'th' ? 'เริ่มจากโต๊ะว่าง (Freeform)' : 'Start Blank Workbench'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {LANDING_SCENES.map((lab) => {
                const labTitle = lang === 'th' ? lab.titleTh : lab.titleEn;
                return (
                  <button
                    key={lab.id}
                    type="button"
                    data-testid={`starter-lab-card-${lab.id}`}
                    onClick={() => handleRequestSimulatorEntry(lab.presetId, labTitle)}
                    className="text-left rounded-2xl border border-[#D6C6AF] bg-[#FAF3E6] hover:bg-[#FDF8EE] hover:border-[#EA580C] p-6 space-y-3 transition-colors cursor-pointer group flex flex-col justify-between"
                  >
                    <div className="space-y-2.5">
                      <div className="text-xs font-mono text-stone-500">
                        {lab.orderLabel} · {lab.hardwareList.slice(0, 2).join(' · ')}
                      </div>
                      <h3 className="font-display text-lg font-bold text-stone-950 group-hover:text-[#C2410C] transition-colors">
                        {labTitle}
                      </h3>
                      <p className="text-xs text-stone-600 leading-relaxed">
                        {lang === 'th' ? lab.subtitleTh : lab.subtitleEn}
                      </p>
                    </div>
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-900 pt-3">
                      <span>
                        {user
                          ? lang === 'th'
                            ? 'เปิดใน Simulator'
                            : 'Open in Simulator'
                          : lang === 'th'
                            ? 'เข้าสู่ระบบเพื่อเปิดแลปนี้'
                            : 'Sign in to Open Lab'}
                      </span>
                      <ArrowRight className="w-3.5 h-3.5 text-[#EA580C]" />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Section 5: Final Obsidian Conversion Band */}
        <section className="border-t border-[#D6C6AF] bg-[#141413] text-stone-100 py-16">
          <div className="max-w-[1360px] mx-auto px-5 lg:px-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-8">
            <div className="space-y-2.5 max-w-xl">
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white [text-wrap:balance]">
                {lang === 'th'
                  ? 'พร้อมเริ่มต่อวงจร ESP32 และบันทึกงานบนคลาวด์แล้วหรือยัง?'
                  : 'Ready to wire, simulate, and print your next ESP32 project?'}
              </h2>
              <p className="text-sm text-stone-400">
                {lang === 'th'
                  ? 'สมัครสมาชิกฟรีด้วย Google หรืออีเมล เพื่อปลดล็อกหน้า Simulator ต่อวงจร 3D และเก็บงานแลปข้ามอุปกรณ์บน Cloud Firestore'
                  : 'Create a free account with Google or Email to unlock the 3D Simulator and sync labs across devices.'}
              </p>
            </div>
            <div className="flex items-center gap-3 flex-wrap shrink-0">
              {user ? (
                <button
                  type="button"
                  onClick={() => handleRequestSimulatorEntry()}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#EA580C] hover:bg-[#C2410C] text-white text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <span>{lang === 'th' ? 'เปิด Simulator เลย' : 'Launch Simulator'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => openAuthGate('register')}
                    className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#EA580C] hover:bg-[#C2410C] text-white text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <UserPlus className="w-4 h-4" />
                    <span>{lang === 'th' ? 'สมัครสมาชิกใหม่' : 'Register'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openAuthGate('login')}
                    className="inline-flex items-center gap-2 px-5 py-3 rounded-xl border border-stone-700 bg-stone-900 hover:bg-stone-800 text-stone-100 text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <LogIn className="w-4 h-4" />
                    <span>{lang === 'th' ? 'เข้าสู่ระบบ' : 'Login'}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Editorial Footer */}
      <footer className="border-t border-[#D6C6AF] bg-[#F2E8DA] py-6">
        <div className="max-w-[1360px] mx-auto px-5 lg:px-10 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-stone-500">
          <div className="font-display font-semibold text-stone-800">
            ESP32 Studio & Case CAD
          </div>
          <div className="flex items-center gap-6">
            <a href="#workflow" className="hover:text-stone-950">
              {lang === 'th' ? 'ขั้นตอน' : 'Workflow'}
            </a>
            <a href="#capabilities" className="hover:text-stone-950">
              {lang === 'th' ? 'จำลองวงจร' : 'Simulator'}
            </a>
            <a href="#enclosure" className="hover:text-stone-950">
              {lang === 'th' ? 'กล่อง 3D CAD' : 'Case CAD'}
            </a>
            <a href="#labs" className="hover:text-stone-950">
              {lang === 'th' ? 'แลปพร้อมเล่น' : 'Labs'}
            </a>
          </div>
        </div>
      </footer>

      {authModalOpen && (
        <AuthModal
          key={`${authModalMode}-${pendingPresetId ?? 'main'}`}
          open={authModalOpen}
          initialMode={authModalMode}
          lang={lang}
          contextBanner={authBanner}
          onClose={() => {
            setAuthModalOpen(false);
            setPendingPresetId(null);
            setAuthBanner(null);
          }}
          onAuthenticated={(authenticatedUser) => {
            const targetPreset = pendingPresetId ?? undefined;
            setAuthModalOpen(false);
            setPendingPresetId(null);
            setAuthBanner(null);
            onEnterSimulator(targetPreset, authenticatedUser);
          }}
        />
      )}
    </div>
  );
}
