'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Cloud,
  CloudUpload,
  Check,
  Copy,
  FlaskConical,
  FolderOpen,
  Globe,
  History,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { useFirebaseAuth } from '@/components/FirebaseProvider';
import {
  createLabSnapshot,
  deleteCloudProject,
  listMyProjects,
  listProjectSnapshots,
  listPublicProjects,
  saveCloudProject,
} from '@/lib/cloudProjects';
import {
  CloudProjectKind,
  CloudProjectRecord,
  CloudProjectVisibility,
  CloudSnapshotRecord,
  FIRESTORE_LIMITS,
} from '@/lib/firebaseSchemas';
import type {
  BoardPose,
  EnclosureConfig,
  Language,
  PlacedComponent,
  WireConnection,
} from '@/lib/types';

interface CloudProjectsDrawerProps {
  open: boolean;
  onClose: () => void;
  lang: Language;
  activeCloudProjectId: string | null;
  onChangeActiveCloudProjectId: (id: string | null) => void;
  projectName: string;
  boardPresent: boolean;
  boardPose: BoardPose;
  code: string;
  boardCodes: Record<string, string>;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  enclosureConfig: EnclosureConfig;
  onLoadProject: (project: CloudProjectRecord) => void;
  onRestoreSnapshot: (snap: CloudSnapshotRecord) => void;
  onOpenWorkHub?: () => void;
}

type DrawerTab = 'my' | 'public';

export default function CloudProjectsDrawer({
  open,
  onClose,
  lang,
  activeCloudProjectId,
  onChangeActiveCloudProjectId,
  projectName,
  boardPresent,
  boardPose,
  code,
  boardCodes,
  components,
  extraWires,
  enclosureConfig,
  onLoadProject,
  onRestoreSnapshot,
  onOpenWorkHub,
}: CloudProjectsDrawerProps) {
  const {
    user,
    authReady,
    signingIn,
    authError,
    signInWithGoogle,
    resendVerificationEmail,
    refreshAuthUser,
    signOut,
  } = useFirebaseAuth();
  const [verificationSent, setVerificationSent] = useState(false);

  const [tab, setTab] = useState<DrawerTab>('my');
  const [myProjects, setMyProjects] = useState<CloudProjectRecord[]>([]);
  const [publicProjects, setPublicProjects] = useState<CloudProjectRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [saveTitleDraft, setSaveTitleDraft] = useState<string | null>(null);
  const saveTitle = saveTitleDraft ?? projectName;
  const setSaveTitle = (next: string) => setSaveTitleDraft(next);
  const [saveDescription, setSaveDescription] = useState('');
  const [saveKind, setSaveKind] = useState<CloudProjectKind>('project');
  const [saveVisibility, setSaveVisibility] =
    useState<CloudProjectVisibility>('private');
  const [saveLabNote, setSaveLabNote] = useState('');
  const [saveTagsText, setSaveTagsText] = useState('');

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedSnapshotsProjectId, setExpandedSnapshotsProjectId] = useState<
    string | null
  >(null);
  const [snapshotsByProject, setSnapshotsByProject] = useState<
    Record<string, CloudSnapshotRecord[]>
  >({});
  const [loadingSnaps, setLoadingSnaps] = useState(false);
  const [savingSnap, setSavingSnap] = useState(false);

  const refreshLists = useCallback(async () => {
    setLoadingList(true);
    setErrorMessage(null);
    try {
      const [mine, pub] = await Promise.all([
        user ? listMyProjects(user.uid) : Promise.resolve([]),
        listPublicProjects(),
      ]);
      setMyProjects(mine);
      setPublicProjects(pub);
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : String(err);
      setErrorMessage(
        /Quota exceeded/i.test(raw)
          ? lang === 'th'
            ? 'โควต้าฐานข้อมูลฟรีรายวันเต็มแล้ว (จะรีเซ็ตวันถัดไป)'
            : 'Daily free-tier Firestore quota exceeded.'
          : lang === 'th'
            ? 'โหลดรายการโปรเจกต์จาก Cloud ไม่สำเร็จ'
            : 'Could not load cloud projects.',
      );
    } finally {
      setLoadingList(false);
    }
  }, [user, lang]);

  useEffect(() => {
    if (!open || !authReady) return;
    let active = true;
    const timer = window.setTimeout(() => {
      if (active) {
        void refreshLists();
      }
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, authReady, user, refreshLists]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const activeOwnedProject =
    user && activeCloudProjectId
      ? myProjects.find((p) => p.id === activeCloudProjectId && p.ownerId === user.uid) ??
        null
      : null;

  const handleSave = async (asNew: boolean) => {
    if (!user) return;
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const tags = saveTagsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const saved = await saveCloudProject({
        existingProjectId: asNew ? null : activeOwnedProject?.id ?? null,
        user,
        title: saveTitle.trim() || projectName || 'ESP32 Project',
        description: saveDescription,
        kind: saveKind,
        visibility: saveVisibility,
        boardPresent,
        boardPose,
        code,
        boardCodes,
        components,
        extraWires,
        enclosureConfig,
        tags,
        labNote: saveLabNote,
      });
      onChangeActiveCloudProjectId(saved.id);
      setStatusMessage(
        lang === 'th'
          ? `บันทึก "${saved.title}" ขึ้น Cloud เรียบร้อย`
          : `Saved "${saved.title}" to Cloud`,
      );
      await refreshLists();
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : String(err);
      setErrorMessage(
        /Quota exceeded/i.test(raw)
          ? lang === 'th'
            ? 'โควต้าบันทึกฟรีรายวันเต็มแล้ว'
            : 'Daily Firestore write quota exceeded.'
          : lang === 'th'
            ? 'บันทึกขึ้น Cloud ไม่สำเร็จ กรุณาลองใหม่'
            : 'Failed to save project to Cloud.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (proj: CloudProjectRecord) => {
    setErrorMessage(null);
    try {
      await deleteCloudProject(proj.id);
      if (activeCloudProjectId === proj.id) {
        onChangeActiveCloudProjectId(null);
      }
      setMyProjects((prev) => prev.filter((p) => p.id !== proj.id));
      setPublicProjects((prev) => prev.filter((p) => p.id !== proj.id));
      setStatusMessage(
        lang === 'th' ? `ลบ "${proj.title}" แล้ว` : `Deleted "${proj.title}"`,
      );
    } catch {
      setErrorMessage(
        lang === 'th' ? 'ลบโปรเจกต์ไม่สำเร็จ' : 'Could not delete project.',
      );
    }
  };

  const handleCopyShareLink = async (proj: CloudProjectRecord) => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    url.searchParams.set('project', proj.id);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedId(proj.id);
      setTimeout(() => setCopiedId((prev) => (prev === proj.id ? null : prev)), 1800);
    } catch {
      setStatusMessage(url.toString());
    }
  };

  const handleToggleSnapshots = async (proj: CloudProjectRecord) => {
    if (!user) return;
    if (expandedSnapshotsProjectId === proj.id) {
      setExpandedSnapshotsProjectId(null);
      return;
    }
    setExpandedSnapshotsProjectId(proj.id);
    setLoadingSnaps(true);
    try {
      const snaps = await listProjectSnapshots(proj.id, user.uid);
      setSnapshotsByProject((prev) => ({ ...prev, [proj.id]: snaps }));
    } catch {
      setErrorMessage(
        lang === 'th' ? 'โหลดประวัติ Lab Checkpoint ไม่สำเร็จ' : 'Failed to load checkpoints.',
      );
    } finally {
      setLoadingSnaps(false);
    }
  };

  const handleCreateSnapshot = async (
    proj: CloudProjectRecord,
    status: 'draft' | 'submitted',
  ) => {
    if (!user) return;
    setSavingSnap(true);
    setErrorMessage(null);
    try {
      const stamp = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
      const label =
        status === 'submitted'
          ? lang === 'th'
            ? `ส่งงานแลป (${stamp})`
            : `Lab Submission (${stamp})`
          : `Checkpoint (${stamp})`;
      const created = await createLabSnapshot({
        projectId: proj.id,
        user,
        label,
        note: saveLabNote || saveDescription,
        status,
        code,
        boardPresent,
        boardPose,
        boardCodes,
        components,
        extraWires,
        enclosureConfig,
      });
      setSnapshotsByProject((prev) => ({
        ...prev,
        [proj.id]: [created, ...(prev[proj.id] ?? [])],
      }));
      setExpandedSnapshotsProjectId(proj.id);
      setStatusMessage(
        status === 'submitted'
          ? lang === 'th'
            ? 'ส่งงาน Lab Checkpoint ขึ้น Cloud เรียบร้อย'
            : 'Lab submission saved!'
          : lang === 'th'
            ? 'บันทึกจุด Checkpoint เรียบร้อย'
            : 'Checkpoint saved!',
      );
    } catch {
      setErrorMessage(
        lang === 'th' ? 'สร้าง Checkpoint ไม่สำเร็จ' : 'Could not save checkpoint.',
      );
    } finally {
      setSavingSnap(false);
    }
  };

  const visibleList = tab === 'my' ? myProjects : publicProjects;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={lang === 'th' ? 'พื้นที่เก็บโปรเจกต์และงานแลปบน Cloud' : 'Cloud Projects & Labs'}
      data-testid="cloud-projects-drawer"
      className="fixed inset-0 z-50 flex justify-end bg-stone-950/35 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg h-full bg-[#F2E8DA] border-l border-[#D6C6AF] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#D6C6AF] bg-[#FAF3E6] shrink-0">
          <div className="flex items-center gap-2.5">
            <Cloud className="w-5 h-5 text-[#EA580C]" />
            <div>
              <h2 className="text-sm font-bold text-stone-900">
                {lang === 'th' ? 'บัญชีสมาชิก & คลังโปรเจกต์ Cloud' : 'Account & Cloud Projects'}
              </h2>
              <p className="text-[11px] text-stone-500">
                {lang === 'th'
                  ? 'Firebase Auth + Firestore · พร้อมใช้บน Cloudflare Static'
                  : 'Firebase Auth + Firestore · Cloudflare Static Ready'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {onOpenWorkHub && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenWorkHub();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[11px] font-semibold text-stone-800 cursor-pointer whitespace-nowrap"
              >
                <FolderOpen className="w-3 h-3 text-[#EA580C]" />
                <span>{lang === 'th' ? 'เปิดหน้า Work' : 'Work Gallery'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={lang === 'th' ? 'ปิดหน้าต่าง Cloud' : 'Close Cloud Drawer'}
              className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-[#EAE0D0] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Member Auth Section */}
          <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3.5 space-y-2.5">
            {!authReady ? (
              <div className="flex items-center gap-2 text-xs text-stone-500">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#EA580C]" />
                <span>{lang === 'th' ? 'กำลังตรวจสอบสถานะสมาชิก...' : 'Checking sign-in status...'}</span>
              </div>
            ) : user ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-orange-100 border border-orange-200 flex items-center justify-center text-sm font-bold text-[#C2410C] shrink-0">
                      {(user.displayName || user.email || 'M').slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-stone-900 truncate">
                        {user.displayName || 'Maker'}
                      </div>
                      <div className="text-[11px] text-stone-500 truncate">{user.email}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void signOut()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-700 cursor-pointer shrink-0"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>{lang === 'th' ? 'ออกจากระบบ' : 'Sign Out'}</span>
                  </button>
                </div>

                {!user.emailVerified && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 space-y-2">
                    <p>
                      {lang === 'th'
                        ? 'กรุณายืนยันอีเมลจากลิงก์ที่ส่งไปยังกล่องจดหมายของคุณ เพื่อปลดล็อกสิทธิ์การบันทึกโปรเจกต์ขึ้น Cloud Firestore'
                        : 'Please verify your email via the link in your inbox to enable saving projects to Cloud Firestore.'}
                    </p>
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          void resendVerificationEmail().then((ok) => {
                            if (ok) setVerificationSent(true);
                          });
                        }}
                        className="px-2.5 py-1 rounded bg-[#FAF3E6] border border-amber-300 font-semibold hover:bg-amber-100 cursor-pointer"
                      >
                        {verificationSent
                          ? lang === 'th'
                            ? 'ส่งซ้ำแล้ว'
                            : 'Sent'
                          : lang === 'th'
                            ? 'ส่งอีเมลยืนยันอีกครั้ง'
                            : 'Resend Verification'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void refreshAuthUser()}
                        className="px-2.5 py-1 rounded bg-amber-900 text-white font-semibold hover:bg-amber-800 cursor-pointer"
                      >
                        {lang === 'th' ? 'ฉันยืนยันแล้ว (รีเฟรช)' : 'I Verified (Refresh)'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <UserIcon className="w-4 h-4 text-[#EA580C] mt-0.5 shrink-0" />
                  <div className="text-xs text-stone-600 leading-relaxed">
                    {lang === 'th'
                      ? 'เข้าสู่ระบบด้วยบัญชี Google เพื่อบันทึกวงจร โค้ด กล่อง 3D CAD และส่งงานแลปขึ้นฐานข้อมูล Cloud พร้อมสร้างลิงก์แชร์แบบ Wokwi'
                      : 'Sign in with Google to save circuits, firmware code, 3D enclosure configs, and lab checkpoints to Cloud Firestore.'}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="google-signin-btn"
                  disabled={signingIn}
                  onClick={() => void signInWithGoogle()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] disabled:opacity-60 text-white text-xs font-semibold cursor-pointer transition-colors"
                >
                  {signingIn ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <LogIn className="w-4 h-4" />
                  )}
                  <span>
                    {lang === 'th' ? 'เข้าสู่ระบบด้วย Google' : 'Sign in with Google'}
                  </span>
                </button>
              </div>
            )}

            {authError && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-2.5 py-1.5 text-[11px] text-red-700">
                {authError}
              </div>
            )}
          </div>

          {/* Save Current Workspace Form (Signed-in members) */}
          {user && (
            <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold text-stone-900">
                  <CloudUpload className="w-4 h-4 text-[#EA580C]" />
                  <span>
                    {lang === 'th'
                      ? 'บันทึกงานปัจจุบันขึ้น Cloud'
                      : 'Save Current Workspace'}
                  </span>
                </div>
                <span className="text-[10.5px] font-mono text-stone-500">
                  {components.length} parts · {extraWires.length} wires
                </span>
              </div>

              <div className="space-y-2">
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-stone-600">
                    {lang === 'th' ? 'ชื่อโปรเจกต์ / ชื่องานแลป' : 'Project / Lab Title'}
                  </span>
                  <input
                    type="text"
                    maxLength={FIRESTORE_LIMITS.TITLE_MAX_LEN}
                    value={saveTitle}
                    onChange={(e) => setSaveTitle(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs text-stone-900 focus:outline-none focus:border-[#EA580C]"
                  />
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-stone-600">
                      {lang === 'th' ? 'ประเภทงาน' : 'Category'}
                    </span>
                    <select
                      value={saveKind}
                      onChange={(e) => setSaveKind(e.target.value as CloudProjectKind)}
                      className="w-full px-2 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs text-stone-900"
                    >
                      <option value="project">
                        {lang === 'th' ? 'โปรเจกต์ทั่วไป' : 'Project'}
                      </option>
                      <option value="lab">
                        {lang === 'th' ? 'งานแลป / ลูกค้า' : 'Lab / Client Work'}
                      </option>
                      <option value="template">
                        {lang === 'th' ? 'เทมเพลตตั้งต้น' : 'Starter Template'}
                      </option>
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-stone-600">
                      {lang === 'th' ? 'การมองเห็น' : 'Visibility'}
                    </span>
                    <select
                      value={saveVisibility}
                      onChange={(e) =>
                        setSaveVisibility(e.target.value as CloudProjectVisibility)
                      }
                      className="w-full px-2 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs text-stone-900"
                    >
                      <option value="private">
                        {lang === 'th' ? 'ส่วนตัว (Private)' : 'Private'}
                      </option>
                      <option value="public">
                        {lang === 'th' ? 'สาธารณะ / แชร์ลิงก์ได้' : 'Public Share Link'}
                      </option>
                    </select>
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-stone-600">
                    {lang === 'th' ? 'โน้ตแลป / รายละเอียด (ไม่บังคับ)' : 'Lab Note / Description'}
                  </span>
                  <textarea
                    rows={2}
                    maxLength={FIRESTORE_LIMITS.DESCRIPTION_MAX_LEN}
                    value={saveDescription}
                    onChange={(e) => setSaveDescription(e.target.value)}
                    placeholder={
                      lang === 'th'
                        ? 'เช่น แลปที่ 2 อ่านค่า DHT22 + คุมรีเลย์พัดลม'
                        : 'e.g., Lab 2: DHT22 + Fan Relay control'
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs text-stone-900 focus:outline-none focus:border-[#EA580C]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-stone-600">
                    {lang === 'th' ? 'แท็ก (คั่นด้วยจุลภาค)' : 'Tags (comma separated)'}
                  </span>
                  <input
                    type="text"
                    value={saveTagsText}
                    onChange={(e) => setSaveTagsText(e.target.value)}
                    placeholder="esp32, dht22, lab1"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs text-stone-900 focus:outline-none focus:border-[#EA580C]"
                  />
                </label>
              </div>

              <div className="flex items-center gap-2 pt-1 flex-wrap">
                {activeOwnedProject && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave(false)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                  >
                    {saving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CloudUpload className="w-3.5 h-3.5" />
                    )}
                    <span>{lang === 'th' ? 'อัปเดตโปรเจกต์เดิม' : 'Update Project'}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave(true)}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
                    activeOwnedProject
                      ? 'border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-stone-800'
                      : 'bg-[#EA580C] hover:bg-[#C2410C] text-white'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{lang === 'th' ? 'บันทึกเป็นโปรเจกต์ใหม่' : 'Save as New'}</span>
                </button>
              </div>
            </div>
          )}

          {statusMessage && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 font-medium">
              {statusMessage}
            </div>
          )}
          {errorMessage && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 font-medium">
              {errorMessage}
            </div>
          )}

          {/* Tabs: My Projects & Labs vs Public Community */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-[#CDBEAA] bg-[#E6D9C5] p-0.5">
                <button
                  type="button"
                  onClick={() => setTab('my')}
                  className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                    tab === 'my'
                      ? 'bg-[#FAF3E6] text-stone-900 shadow-xs'
                      : 'text-stone-700 hover:text-stone-900'
                  }`}
                >
                  {lang === 'th' ? `งานของฉัน (${myProjects.length})` : `My Work (${myProjects.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => setTab('public')}
                  className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                    tab === 'public'
                      ? 'bg-[#FAF3E6] text-stone-900 shadow-xs'
                      : 'text-stone-700 hover:text-stone-900'
                  }`}
                >
                  {lang === 'th'
                    ? `แลปสาธารณะ (${publicProjects.length})`
                    : `Public Labs (${publicProjects.length})`}
                </button>
              </div>
              <button
                type="button"
                onClick={() => void refreshLists()}
                aria-label={lang === 'th' ? 'รีเฟรชรายการ' : 'Refresh list'}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[11px] font-medium text-stone-700 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${loadingList ? 'animate-spin' : ''}`} />
                <span>{lang === 'th' ? 'รีเฟรช' : 'Refresh'}</span>
              </button>
            </div>

            {loadingList ? (
              <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-6 flex items-center justify-center gap-2 text-xs text-stone-500">
                <Loader2 className="w-4 h-4 animate-spin text-[#EA580C]" />
                <span>{lang === 'th' ? 'กำลังโหลดจาก Firestore...' : 'Loading from Firestore...'}</span>
              </div>
            ) : visibleList.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#CDBEAA] bg-[#FAF3E6]/75 p-6 text-center space-y-1.5">
                <FlaskConical className="w-6 h-6 text-stone-400 mx-auto" />
                <div className="text-xs font-semibold text-stone-700">
                  {tab === 'my'
                    ? user
                      ? lang === 'th'
                        ? 'ยังไม่มีโปรเจกต์ที่บันทึกบน Cloud'
                        : 'No cloud projects saved yet'
                      : lang === 'th'
                        ? 'กรุณาเข้าสู่ระบบเพื่อดูและบันทึกโปรเจกต์ส่วนตัว'
                        : 'Sign in to view and save your cloud projects'
                    : lang === 'th'
                      ? 'ยังไม่มีแลปสาธารณะในระบบ (ลองตั้งค่าโปรเจกต์เป็นสาธารณะเพื่อแชร์)'
                      : 'No public labs shared yet'}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                {visibleList.map((proj) => {
                  const isMine = Boolean(user && proj.ownerId === user.uid);
                  const isActive = activeCloudProjectId === proj.id;
                  const snaps = snapshotsByProject[proj.id] ?? [];
                  const snapsOpen = expandedSnapshotsProjectId === proj.id;
                  return (
                    <div
                      key={proj.id}
                      className={`rounded-xl border bg-[#FAF3E6] p-3 space-y-2 transition-colors ${
                        isActive ? 'border-[#EA580C] ring-1 ring-orange-200' : 'border-[#D6C6AF]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-stone-900 truncate">
                              {proj.title}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-stone-100 text-[10px] font-semibold text-stone-600 uppercase">
                              {proj.kind}
                            </span>
                            <span
                              className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                proj.visibility === 'public'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-stone-100 text-stone-600'
                              }`}
                            >
                              {proj.visibility === 'public' ? (
                                <Globe className="w-2.5 h-2.5" />
                              ) : (
                                <Lock className="w-2.5 h-2.5" />
                              )}
                              <span>{proj.visibility}</span>
                            </span>
                          </div>
                          {proj.description && (
                            <p className="text-[11px] text-stone-600 mt-0.5 line-clamp-2">
                              {proj.description}
                            </p>
                          )}
                          <div className="text-[10.5px] text-stone-400 mt-1">
                            {proj.ownerName} · {proj.components.length} parts ·{' '}
                            {new Date(proj.updatedAtMs).toLocaleDateString()}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap pt-1 border-t border-[#E2D4C0]">
                        <button
                          type="button"
                          onClick={() => {
                            onLoadProject(proj);
                            onChangeActiveCloudProjectId(isMine ? proj.id : null);
                            setSaveTitle(proj.title);
                            setSaveDescription(proj.description);
                            setSaveKind(proj.kind);
                            setSaveVisibility(proj.visibility);
                            setSaveLabNote(proj.labNote);
                            setSaveTagsText(proj.tags.join(', '));
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-stone-900 hover:bg-stone-800 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          <FolderOpen className="w-3 h-3" />
                          <span>{lang === 'th' ? 'เปิดบนโต๊ะ 3D' : 'Load'}</span>
                        </button>

                        {proj.visibility === 'public' && (
                          <button
                            type="button"
                            onClick={() => void handleCopyShareLink(proj)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[11px] font-semibold text-stone-700 cursor-pointer"
                          >
                            {copiedId === proj.id ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            <span>
                              {copiedId === proj.id
                                ? lang === 'th'
                                  ? 'คัดลอกลิงก์แล้ว'
                                  : 'Copied'
                                : lang === 'th'
                                  ? 'ลิงก์แชร์'
                                  : 'Share Link'}
                            </span>
                          </button>
                        )}

                        {isMine && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleToggleSnapshots(proj)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[11px] font-semibold text-stone-700 cursor-pointer"
                            >
                              <History className="w-3 h-3 text-[#EA580C]" />
                              <span>{lang === 'th' ? 'Checkpoints' : 'Checkpoints'}</span>
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${proj.title}`}
                              onClick={() => void handleDelete(proj)}
                              className="ml-auto inline-flex items-center gap-1 px-2 py-1 rounded-md border border-red-200 bg-red-50 hover:bg-red-100 text-[11px] font-semibold text-red-700 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </>
                        )}
                      </div>

                      {/* Subcollection: Lab Checkpoints / Submissions */}
                      {isMine && snapsOpen && (
                        <div className="rounded-lg bg-[#F2E8DA] border border-[#D6C6AF] p-2.5 space-y-2">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-[11px] font-bold text-stone-700">
                              {lang === 'th' ? 'ประวัติจุดบันทึก / ส่งงานแลป' : 'Lab Checkpoints & Submissions'}
                            </span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={savingSnap}
                                onClick={() => void handleCreateSnapshot(proj, 'draft')}
                                className="px-2 py-0.5 rounded bg-[#FAF3E6] border border-[#CDBEAA] hover:border-[#EA580C] text-[10.5px] font-semibold text-stone-700 cursor-pointer"
                              >
                                + Checkpoint
                              </button>
                              <button
                                type="button"
                                disabled={savingSnap}
                                onClick={() => void handleCreateSnapshot(proj, 'submitted')}
                                className="px-2 py-0.5 rounded bg-[#EA580C] hover:bg-[#C2410C] text-white text-[10.5px] font-semibold cursor-pointer"
                              >
                                {lang === 'th' ? 'ส่งงานแลป' : 'Submit Lab'}
                              </button>
                            </div>
                          </div>

                          {loadingSnaps ? (
                            <div className="text-[11px] text-stone-500">Loading...</div>
                          ) : snaps.length === 0 ? (
                            <div className="text-[11px] text-stone-400">
                              {lang === 'th'
                                ? 'ยังไม่มี Checkpoint — กดบันทึกเพื่อเก็บเวอร์ชันงานแลป'
                                : 'No checkpoints yet.'}
                            </div>
                          ) : (
                            <div className="space-y-1.5 max-h-36 overflow-y-auto">
                              {snaps.map((s) => (
                                <div
                                  key={s.id}
                                  className="flex items-center justify-between gap-2 bg-[#FAF3E6] rounded border border-[#D6C6AF] px-2 py-1 text-[11px]"
                                >
                                  <div className="min-w-0">
                                    <div className="font-semibold text-stone-800 truncate">
                                      {s.label}
                                    </div>
                                    <div className="text-[10px] text-stone-500">
                                      {s.status.toUpperCase()} · {s.components.length} parts
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onRestoreSnapshot(s);
                                      onClose();
                                    }}
                                    className="px-2 py-0.5 rounded bg-stone-800 text-white text-[10px] font-semibold cursor-pointer shrink-0"
                                  >
                                    {lang === 'th' ? 'กู้คืน' : 'Restore'}
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
