'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Briefcase,
  Check,
  CloudUpload,
  Copy,
  FolderOpen,
  GitFork,
  History,
  Layers,
  Loader2,
  LogIn,
  Package,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Wrench,
} from 'lucide-react';
import BuildPackModal, { type BuildPackSubject } from './BuildPackModal';
import CircuitSchematicPreview from './CircuitSchematicPreview';
import { useFirebaseAuth } from './FirebaseProvider';
import {
  createLabSnapshot,
  deleteCloudProject,
  listMyProjects,
  listProjectSnapshots,
  listPublicProjects,
  saveCloudProject,
} from '@/lib/cloudProjects';
import {
  FIRESTORE_LIMITS,
  type CloudProjectKind,
  type CloudProjectRecord,
  type CloudProjectVisibility,
  type CloudSnapshotRecord,
} from '@/lib/firebaseSchemas';
import type { UiCopy } from '@/lib/i18n/types';
import {
  makeProjectThumbCacheKey,
  renderProjectThumbnails,
} from '@/lib/thumbnailRenderer';
import {
  computeWorkCardSummary,
  deleteLocalWork,
  loadLocalWorks,
  saveLocalWork,
  type WorkItem,
  type WorkPreviewMode,
} from '@/lib/workProjects';
import type {
  BoardPose,
  EnclosureConfig,
  Language,
  PlacedComponent,
  WireConnection,
} from '@/lib/types';

interface WorkLibraryViewProps {
  lang: Language;
  t: UiCopy;
  projectName: string;
  boardPresent: boolean;
  boardPose: BoardPose;
  code: string;
  boardCodes: Record<string, string>;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  enclosureConfig: EnclosureConfig;
  activeCloudProjectId: string | null;
  activeLocalWorkId: string | null;
  remixProvenance: { remixedFromId: string; remixedFromTitle: string } | null;
  onChangeActiveCloudProjectId: (id: string | null) => void;
  onChangeActiveLocalWorkId: (id: string | null) => void;
  onOpenWork: (work: WorkItem) => void;
  onRemixWork: (work: WorkItem) => void;
  onAddWorkToSimulator: (work: WorkItem) => void;
  onRestoreSnapshot: (snap: CloudSnapshotRecord) => void;
  onBackToSimulator: () => void;
}

type WorkTab = 'my' | 'community';
type KindFilter = 'all' | CloudProjectKind;

export default function WorkLibraryView({
  lang,
  t,
  projectName,
  boardPresent,
  boardPose,
  code,
  boardCodes,
  components,
  extraWires,
  enclosureConfig,
  activeCloudProjectId,
  activeLocalWorkId,
  remixProvenance,
  onChangeActiveCloudProjectId,
  onChangeActiveLocalWorkId,
  onOpenWork,
  onRemixWork,
  onAddWorkToSimulator,
  onRestoreSnapshot,
  onBackToSimulator,
}: WorkLibraryViewProps) {
  const isTh = lang === 'th';
  const {
    user,
    authReady,
    signingIn,
    signInWithGoogle,
    resendVerificationEmail,
    refreshAuthUser,
  } = useFirebaseAuth();

  const [tab, setTab] = useState<WorkTab>('my');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [searchText, setSearchText] = useState('');
  const [previewMode, setPreviewMode] = useState<WorkPreviewMode>('circuit_case');

  const [localWorks, setLocalWorks] = useState<WorkItem[]>(() => loadLocalWorks());
  const [cloudMyProjects, setCloudMyProjects] = useState<CloudProjectRecord[]>([]);
  const [cloudPublicProjects, setCloudPublicProjects] = useState<CloudProjectRecord[]>([]);
  const [loadingCloud, setLoadingCloud] = useState(false);

  const [savePanelOpen, setSavePanelOpen] = useState(false);
  const [saveTitle, setSaveTitle] = useState(projectName);
  const [saveDescription, setSaveDescription] = useState('');
  const [saveKind, setSaveKind] = useState<CloudProjectKind>('project');
  const [saveVisibility, setSaveVisibility] = useState<CloudProjectVisibility>('private');
  const [saveTagsText, setSaveTagsText] = useState('');
  const [saving, setSaving] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [syncingLocalId, setSyncingLocalId] = useState<string | null>(null);
  const [verificationResent, setVerificationResent] = useState(false);

  const [previewsByCacheKey, setPreviewsByCacheKey] = useState<Record<string, string>>({});
  const [buildPackSubject, setBuildPackSubject] = useState<BuildPackSubject | null>(null);

  const [expandedSnapId, setExpandedSnapId] = useState<string | null>(null);
  const [snapshotsByProject, setSnapshotsByProject] = useState<
    Record<string, CloudSnapshotRecord[]>
  >({});
  const [loadingSnaps, setLoadingSnaps] = useState(false);
  const [savingSnap, setSavingSnap] = useState(false);

  const currentWorkspaceSummary = useMemo(
    () =>
      computeWorkCardSummary(
        { boardPresent, code, components, extraWires, enclosureConfig },
        lang,
      ),
    [boardPresent, code, components, extraWires, enclosureConfig, lang],
  );

  const refreshAllWorks = useCallback(async () => {
    setLocalWorks(loadLocalWorks());
    setLoadingCloud(true);
    try {
      const [mine, pub] = await Promise.all([
        user ? listMyProjects(user.uid).catch(() => []) : Promise.resolve([]),
        listPublicProjects().catch(() => []),
      ]);
      setCloudMyProjects(mine);
      setCloudPublicProjects(pub);
    } finally {
      setLoadingCloud(false);
    }
  }, [user]);

  useEffect(() => {
    if (!authReady) return;
    let active = true;
    const timer = window.setTimeout(() => {
      if (active) {
        void refreshAllWorks();
      }
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [authReady, refreshAllWorks]);

  const myWorks = useMemo<WorkItem[]>(() => {
    const cloudItems: WorkItem[] = cloudMyProjects.map((p) => ({
      ...p,
      source: 'cloud',
    }));
    const merged = [...cloudItems, ...localWorks];
    return merged.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }, [cloudMyProjects, localWorks]);

  const communityWorks = useMemo<WorkItem[]>(
    () =>
      cloudPublicProjects
        .map((p) => ({ ...p, source: 'cloud' as const }))
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs),
    [cloudPublicProjects],
  );

  const visibleWorks = useMemo(() => {
    const base = tab === 'my' ? myWorks : communityWorks;
    const q = searchText.trim().toLowerCase();
    return base.filter((w) => {
      if (kindFilter !== 'all' && w.kind !== kindFilter) return false;
      if (!q) return true;
      const hay = `${w.title} ${w.description} ${w.ownerName} ${w.tags.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [tab, myWorks, communityWorks, kindFilter, searchText]);

  // Render 3D thumbnails for visible cards via client WebGL + IndexedDB cache
  useEffect(() => {
    if (visibleWorks.length === 0) return;
    let active = true;
    const subjects = visibleWorks.map((w) => ({
      id: w.id,
      versionKey: w.updatedAtMs,
      boardPresent: w.boardPresent,
      boardPose: w.boardPose,
      components: w.components,
      extraWires: w.extraWires,
      enclosureConfig: w.enclosureConfig,
    }));

    void renderProjectThumbnails(subjects, previewMode, (id, dataUrl) => {
      if (!active) return;
      const item = subjects.find((s) => s.id === id);
      if (!item) return;
      const cacheKey = makeProjectThumbCacheKey(item.id, item.versionKey, previewMode);
      setPreviewsByCacheKey((prev) =>
        prev[cacheKey] === dataUrl ? prev : { ...prev, [cacheKey]: dataUrl },
      );
    }).then((urls) => {
      if (!active) return;
      const updates: Record<string, string> = {};
      for (const s of subjects) {
        const u = urls[s.id];
        if (u) {
          updates[makeProjectThumbCacheKey(s.id, s.versionKey, previewMode)] = u;
        }
      }
      if (Object.keys(updates).length > 0) {
        setPreviewsByCacheKey((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      active = false;
    };
  }, [visibleWorks, previewMode]);

  const activeOwnedCloud = useMemo(
    () =>
      user && activeCloudProjectId
        ? cloudMyProjects.find((p) => p.id === activeCloudProjectId && p.ownerId === user.uid) ??
          null
        : null,
    [user, activeCloudProjectId, cloudMyProjects],
  );

  const activeLocalWork = useMemo(
    () =>
      activeLocalWorkId ? localWorks.find((w) => w.id === activeLocalWorkId) ?? null : null,
    [activeLocalWorkId, localWorks],
  );

  const parseTags = () =>
    saveTagsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const handleSaveLocal = (asNew: boolean) => {
    setErrorNotice(null);
    const saved = saveLocalWork({
      existingId: asNew ? null : activeLocalWork?.id ?? null,
      title: saveTitle.trim() || projectName || (isTh ? 'ผลงานใหม่' : 'Untitled Work'),
      description: saveDescription,
      kind: saveKind,
      visibility: 'private',
      boardPresent,
      boardPose,
      code,
      boardCodes,
      components,
      extraWires,
      enclosureConfig,
      tags: parseTags(),
      remixedFromId: remixProvenance?.remixedFromId,
      remixedFromTitle: remixProvenance?.remixedFromTitle,
      ownerName: user?.displayName || 'Local Maker',
    });
    onChangeActiveLocalWorkId(saved.id);
    setLocalWorks(loadLocalWorks());
    setTab('my');
    setSavePanelOpen(false);
    setNotice(
      isTh
        ? `บันทึก "${saved.title}" ลงคลังผลงาน (Local Work) เรียบร้อย`
        : `Saved "${saved.title}" to Local Work`,
    );
  };

  const handleSaveCloud = async (asNew: boolean) => {
    if (!user || !user.emailVerified) return;
    setSaving(true);
    setErrorNotice(null);
    setNotice(null);
    try {
      const saved = await saveCloudProject({
        existingProjectId: asNew ? null : activeOwnedCloud?.id ?? null,
        user,
        title: saveTitle.trim() || projectName || (isTh ? 'ผลงานใหม่' : 'Untitled Work'),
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
        tags: parseTags(),
        remixedFromId: asNew ? remixProvenance?.remixedFromId : undefined,
        remixedFromTitle: asNew ? remixProvenance?.remixedFromTitle : undefined,
      });
      onChangeActiveCloudProjectId(saved.id);
      setTab('my');
      setSavePanelOpen(false);
      setNotice(
        isTh
          ? `บันทึก "${saved.title}" ขึ้น Cloud Work (${saved.visibility}) เรียบร้อย`
          : `Saved "${saved.title}" to Cloud Work (${saved.visibility})`,
      );
      await refreshAllWorks();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorNotice(
        /Quota exceeded/i.test(msg)
          ? isTh
            ? 'โควต้า Cloud รายวันเต็มแล้ว แนะนำให้บันทึกแบบ Local Work บนเครื่องแทน'
            : 'Daily Cloud quota exceeded — please save as Local Work.'
          : isTh
            ? 'บันทึกขึ้น Cloud ไม่สำเร็จ กรุณาลองบันทึกแบบ Local Work หรือลองใหม่อีกครั้ง'
            : 'Could not save to Cloud. Try saving locally or retry.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSyncLocalToCloud = async (item: WorkItem) => {
    if (!user || !user.emailVerified || item.source !== 'local') return;
    setSyncingLocalId(item.id);
    setErrorNotice(null);
    try {
      const saved = await saveCloudProject({
        existingProjectId: null,
        user,
        title: item.title,
        description: item.description,
        kind: item.kind,
        visibility: 'private',
        boardPresent: item.boardPresent,
        boardPose: item.boardPose,
        code: item.code,
        boardCodes: item.boardCodes,
        components: item.components,
        extraWires: item.extraWires,
        enclosureConfig: item.enclosureConfig,
        tags: item.tags,
        labNote: item.labNote,
        remixedFromId: item.remixedFromId,
        remixedFromTitle: item.remixedFromTitle,
      });
      onChangeActiveCloudProjectId(saved.id);
      setNotice(
        isTh
          ? `ซิงก์ "${item.title}" ขึ้น Cloud สำเร็จ`
          : `Synced "${item.title}" to Cloud`,
      );
      await refreshAllWorks();
    } catch {
      setErrorNotice(
        isTh ? 'ซิงก์ขึ้น Cloud ไม่สำเร็จ' : 'Failed to sync local work to Cloud',
      );
    } finally {
      setSyncingLocalId(null);
    }
  };

  const handleDeleteWork = async (item: WorkItem) => {
    setErrorNotice(null);
    if (item.source === 'local') {
      const next = deleteLocalWork(item.id);
      setLocalWorks(next);
      if (activeLocalWorkId === item.id) onChangeActiveLocalWorkId(null);
      setNotice(isTh ? `ลบ "${item.title}" แล้ว` : `Deleted "${item.title}"`);
      return;
    }
    try {
      await deleteCloudProject(item.id);
      if (activeCloudProjectId === item.id) onChangeActiveCloudProjectId(null);
      setCloudMyProjects((prev) => prev.filter((p) => p.id !== item.id));
      setCloudPublicProjects((prev) => prev.filter((p) => p.id !== item.id));
      setNotice(isTh ? `ลบ "${item.title}" จาก Cloud แล้ว` : `Deleted "${item.title}"`);
    } catch {
      setErrorNotice(isTh ? 'ลบโปรเจกต์ Cloud ไม่สำเร็จ' : 'Could not delete project.');
    }
  };

  const handleCopyShareLink = async (item: WorkItem) => {
    if (typeof window === 'undefined' || item.source !== 'cloud') return;
    const url = new URL(window.location.href);
    url.searchParams.set('project', item.id);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((p) => (p === item.id ? null : p)), 1800);
    } catch {
      setNotice(url.toString());
    }
  };

  const handleToggleSnapshots = async (item: WorkItem) => {
    if (!user || item.source !== 'cloud') return;
    if (expandedSnapId === item.id) {
      setExpandedSnapId(null);
      return;
    }
    setExpandedSnapId(item.id);
    setLoadingSnaps(true);
    try {
      const snaps = await listProjectSnapshots(item.id, user.uid);
      setSnapshotsByProject((prev) => ({ ...prev, [item.id]: snaps }));
    } catch {
      setErrorNotice(
        isTh ? 'โหลดประวัติ Checkpoints ไม่สำเร็จ' : 'Could not load checkpoints.',
      );
    } finally {
      setLoadingSnaps(false);
    }
  };

  const handleCreateSnapshot = async (item: WorkItem, status: 'draft' | 'submitted') => {
    if (!user || item.source !== 'cloud') return;
    setSavingSnap(true);
    setErrorNotice(null);
    try {
      const stamp = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
      const label =
        status === 'submitted'
          ? isTh
            ? `ส่งงานแลป (${stamp})`
            : `Lab Submission (${stamp})`
          : `Checkpoint (${stamp})`;
      const created = await createLabSnapshot({
        projectId: item.id,
        user,
        label,
        note: item.description,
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
        [item.id]: [created, ...(prev[item.id] ?? [])],
      }));
      setExpandedSnapId(item.id);
      setNotice(
        status === 'submitted'
          ? isTh
            ? 'ส่ง Checkpoint งานแลปขึ้น Cloud เรียบร้อย'
            : 'Submitted lab checkpoint!'
          : isTh
            ? 'บันทึกจุด Checkpoint เรียบร้อย'
            : 'Saved checkpoint!',
      );
    } catch {
      setErrorNotice(isTh ? 'บันทึก Checkpoint ไม่สำเร็จ' : 'Could not save checkpoint.');
    } finally {
      setSavingSnap(false);
    }
  };

  const toBuildPackSubject = (item: WorkItem): BuildPackSubject => ({
    title: item.title,
    authorName: item.ownerName,
    description: item.description,
    labNote: item.labNote,
    boardPresent: item.boardPresent,
    boardPose: item.boardPose,
    code: item.code,
    boardCodes: item.boardCodes,
    components: item.components,
    extraWires: item.extraWires,
    enclosureConfig: item.enclosureConfig,
  });

  const openCurrentBuildPack = () => {
    setBuildPackSubject({
      title: projectName || (isTh ? 'โปรเจกต์ปัจจุบัน' : 'Current Workspace'),
      authorName: user?.displayName || 'Local Maker',
      boardPresent,
      boardPose,
      code,
      boardCodes,
      components,
      extraWires,
      enclosureConfig,
    });
  };

  const canUseCloudWrite = Boolean(user && user.emailVerified);

  return (
    <section
      aria-label={t.navWork}
      data-testid="work-library-view"
      className="flex-1 overflow-y-auto bg-[#F2E8DA] px-5 lg:px-8 py-6"
    >
      <div className="max-w-6xl mx-auto space-y-5">
        {/* Header Bar */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#D6C6AF] pb-5">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#EA580C]">
              <Briefcase className="w-4 h-4" />
              <span>{t.navWork}</span>
            </div>
            <h1 className="font-display text-2xl font-bold text-stone-900 tracking-tight">
              {isTh
                ? 'คลังผลงาน 3D Simulator & กล่องอุปกรณ์'
                : 'Saved 3D Circuit & Enclosure Work'}
            </h1>
            <p className="text-sm text-stone-600 max-w-2xl">
              {isTh
                ? 'บันทึกวงจร โค้ด และแบบกล่อง 3D CAD ของคุณเป็นชิ้นงานส่วนตัวหรือแชร์สู่ชุมชน พร้อมดู BOM ตารางต่อสายไฟ และพิมพ์กล่อง 3D ได้ทันที'
                : 'Save your 3D circuits, firmware, and custom enclosure CAD to Local or Cloud Work, remix community builds, and export printable STL + BOM packs.'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              data-testid="work-toggle-save-btn"
              onClick={() => {
                setSaveTitle(projectName || (isTh ? 'ผลงานใหม่' : 'Untitled Work'));
                setSavePanelOpen((o) => !o);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>
                {isTh ? 'บันทึกงานปัจจุบันลง Work' : 'Save Current Workspace'}
              </span>
            </button>
            <button
              type="button"
              data-testid="work-current-buildpack-btn"
              onClick={openCurrentBuildPack}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-800 cursor-pointer whitespace-nowrap transition-colors"
            >
              <Package className="w-3.5 h-3.5 text-[#EA580C]" />
              <span>{isTh ? 'Build Pack งานปัจจุบัน' : 'Current Build Pack'}</span>
            </button>
            <button
              type="button"
              onClick={onBackToSimulator}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#CDBEAA] bg-[#EAE0D0] hover:bg-[#FAF3E6] text-xs font-semibold text-stone-800 cursor-pointer whitespace-nowrap transition-colors"
            >
              <span>
                {isTh
                  ? `กลับหน้า Simulator (${components.length} อุปกรณ์)`
                  : `Back to Simulator (${components.length} parts)`}
              </span>
            </button>
          </div>
        </div>

        {/* Inline Save Workspace Panel */}
        {savePanelOpen && (
          <div
            data-testid="work-save-panel"
            className="rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] p-4 lg:p-5 space-y-4 shadow-sm"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E2D4C0] pb-3">
              <div>
                <h2 className="font-display text-base font-bold text-stone-900">
                  {isTh ? 'บันทึกสแนปช็อต Simulator + กล่อง 3D ปัจจุบัน' : 'Save Current 3D Circuit & Enclosure'}
                </h2>
                <p className="text-xs font-mono tabular-nums text-stone-600 mt-0.5">
                  {currentWorkspaceSummary.primaryBoardName} · {currentWorkspaceSummary.partCount}{' '}
                  {isTh ? 'อุปกรณ์' : 'parts'} · {currentWorkspaceSummary.wireCount}{' '}
                  {isTh ? 'สายไฟ' : 'wires'} ·{' '}
                  {isTh ? currentWorkspaceSummary.caseStyleTh : currentWorkspaceSummary.caseStyleEn}{' '}
                  ({currentWorkspaceSummary.outerWidthMm}×{currentWorkspaceSummary.outerLengthMm}×
                  {currentWorkspaceSummary.outerHeightMm} mm)
                </p>
              </div>
              {remixProvenance && (
                <div className="text-xs text-[#C2410C] font-medium">
                  Remixed from: {remixProvenance.remixedFromTitle}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <label className="block space-y-1 md:col-span-1">
                <span className="text-xs font-semibold text-stone-700">
                  {isTh ? 'ชื่อผลงาน' : 'Work Title'}
                </span>
                <input
                  type="text"
                  data-testid="work-save-title"
                  maxLength={FIRESTORE_LIMITS.TITLE_MAX_LEN}
                  value={saveTitle}
                  onChange={(e) => setSaveTitle(e.target.value)}
                  placeholder={isTh ? 'เช่น สถานีวัดอากาศพร้อมกล่องตั้งโต๊ะ' : 'e.g. Desktop Weather Station'}
                  className="w-full px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs text-stone-900 focus:outline-none focus:border-[#EA580C]"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-semibold text-stone-700">
                  {isTh ? 'หมวดหมู่' : 'Category'}
                </span>
                <select
                  value={saveKind}
                  onChange={(e) => setSaveKind(e.target.value as CloudProjectKind)}
                  className="w-full px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs text-stone-900"
                >
                  <option value="project">{isTh ? 'โปรเจกต์ (Project)' : 'Project'}</option>
                  <option value="lab">{isTh ? 'งานแลป / การบ้าน (Lab)' : 'Lab / Assignment'}</option>
                  <option value="template">{isTh ? 'เทมเพลตตั้งต้น (Template)' : 'Starter Template'}</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-semibold text-stone-700">
                  {isTh ? 'การเผยแพร่ (เฉพาะ Cloud)' : 'Visibility (Cloud only)'}
                </span>
                <select
                  value={saveVisibility}
                  disabled={!canUseCloudWrite}
                  onChange={(e) =>
                    setSaveVisibility(e.target.value as CloudProjectVisibility)
                  }
                  className="w-full px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] disabled:opacity-55 text-xs text-stone-900"
                >
                  <option value="private">{isTh ? 'ส่วนตัว (Private)' : 'Private'}</option>
                  <option value="public">{isTh ? 'เผยแพร่เข้าชุมชน (Public)' : 'Public Showcase'}</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-stone-700">
                  {isTh ? 'คำอธิบาย / วิธีต่อสายย่อ (ไม่บังคับ)' : 'Description / Notes (optional)'}
                </span>
                <input
                  type="text"
                  data-testid="work-save-description"
                  maxLength={FIRESTORE_LIMITS.DESCRIPTION_MAX_LEN}
                  value={saveDescription}
                  onChange={(e) => setSaveDescription(e.target.value)}
                  placeholder={isTh ? 'เช่น เซนเซอร์ DHT22 + จอ OLED ในกล่องฝาเอียง PLA' : 'e.g. DHT22 + OLED inside sloped console case'}
                  className="w-full px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs text-stone-900 focus:outline-none focus:border-[#EA580C]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-stone-700">
                  {isTh ? 'แท็ก (คั่นด้วยจุลภาค)' : 'Tags (comma-separated)'}
                </span>
                <input
                  type="text"
                  value={saveTagsText}
                  onChange={(e) => setSaveTagsText(e.target.value)}
                  placeholder="esp32, oled, enclosure"
                  className="w-full px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs text-stone-900 focus:outline-none focus:border-[#EA580C]"
                />
              </label>
            </div>

            {!user ? (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border border-[#D6C6AF] bg-[#F2E8DA] px-3 py-2.5 text-xs text-stone-700">
                <span>
                  {isTh
                    ? 'ยังไม่ได้เข้าสู่ระบบ: สามารถบันทึกลงเครื่อง (Local Work) ได้ทันที หรือเข้าสู่ระบบ Google เพื่อซิงก์ Cloud และแชร์สาธารณะ'
                    : 'Signed out: save immediately to Local Work in your browser, or sign in with Google to publish to Cloud.'}
                </span>
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={() => void signInWithGoogle(lang)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#EA580C]/60 bg-[#FAF3E6] hover:bg-orange-50 text-xs font-semibold text-[#C2410C] cursor-pointer whitespace-nowrap shrink-0"
                >
                  {signingIn ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <LogIn className="w-3.5 h-3.5" />
                  )}
                  <span>{isTh ? 'เข้าสู่ระบบ Google' : 'Sign in with Google'}</span>
                </button>
              </div>
            ) : !user.emailVerified ? (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
                <span>
                  {isTh
                    ? 'กรุณายืนยันอีเมลในกล่องจดหมายเพื่อปลดล็อกการบันทึกขึ้น Cloud (ระหว่างนี้บันทึก Local Work ได้ทันที)'
                    : 'Please verify your email to enable Cloud saves (Local Work works immediately).'}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      void resendVerificationEmail().then((ok) => {
                        if (ok) setVerificationResent(true);
                      })
                    }
                    className="px-2.5 py-1 rounded border border-amber-300 bg-[#FAF3E6] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    {verificationResent
                      ? isTh
                        ? 'ส่งลิงก์แล้ว'
                        : 'Sent'
                      : isTh
                        ? 'ส่งอีเมลยืนยัน'
                        : 'Resend'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void refreshAuthUser()}
                    className="px-2.5 py-1 rounded bg-amber-900 text-white font-semibold cursor-pointer whitespace-nowrap"
                  >
                    {isTh ? 'รีเฟรชสิทธิ์' : 'Refresh'}
                  </button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSavePanelOpen(false)}
                className="px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-700 cursor-pointer whitespace-nowrap"
              >
                {isTh ? 'ยกเลิก' : 'Cancel'}
              </button>

              {activeLocalWork && (
                <button
                  type="button"
                  data-testid="work-update-local-btn"
                  onClick={() => handleSaveLocal(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-800 cursor-pointer whitespace-nowrap"
                >
                  <span>{isTh ? 'อัปเดตงาน Local เดิม' : 'Update Local Work'}</span>
                </button>
              )}

              <button
                type="button"
                data-testid="work-save-local-btn"
                onClick={() => handleSaveLocal(true)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                  canUseCloudWrite
                    ? 'border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-stone-800'
                    : 'bg-[#EA580C] hover:bg-[#C2410C] text-white'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  {isTh ? 'บันทึกเป็นงาน Local ในเครื่อง' : 'Save as Local Work'}
                </span>
              </button>

              {canUseCloudWrite && (
                <>
                  {activeOwnedCloud && (
                    <button
                      type="button"
                      disabled={saving}
                      data-testid="work-update-cloud-btn"
                      onClick={() => void handleSaveCloud(false)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#EA580C] bg-[#FCEBD9] hover:bg-orange-100 text-xs font-semibold text-[#C2410C] cursor-pointer whitespace-nowrap"
                    >
                      {saving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CloudUpload className="w-3.5 h-3.5" />
                      )}
                      <span>{isTh ? 'อัปเดต Cloud เดิม' : 'Update Cloud'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={saving}
                    data-testid="work-save-cloud-btn"
                    onClick={() => void handleSaveCloud(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] disabled:opacity-60 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    {saving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CloudUpload className="w-3.5 h-3.5" />
                    )}
                    <span>{isTh ? 'บันทึกเป็นงาน Cloud ใหม่' : 'Save New to Cloud'}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {notice && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-900">
            {notice}
          </div>
        )}
        {errorNotice && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-800">
            {errorNotice}
          </div>
        )}

        {/* Filter & 3D Preview Toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-[#FAF3E6] border border-[#D6C6AF] rounded-xl p-3">
          <div className="flex items-center gap-2 flex-wrap">
            {/* Scope Tabs: My Work vs Community */}
            <div className="inline-flex p-1 rounded-lg bg-[#E6D9C5] gap-1">
              <button
                type="button"
                data-testid="work-tab-my"
                onClick={() => setTab('my')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                  tab === 'my'
                    ? 'bg-[#FAF3E6] text-stone-900 shadow-xs'
                    : 'text-stone-700 hover:text-stone-900'
                }`}
              >
                {isTh ? `งานของฉัน (${myWorks.length})` : `My Work (${myWorks.length})`}
              </button>
              <button
                type="button"
                data-testid="work-tab-community"
                onClick={() => setTab('community')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                  tab === 'community'
                    ? 'bg-[#FAF3E6] text-stone-900 shadow-xs'
                    : 'text-stone-700 hover:text-stone-900'
                }`}
              >
                {isTh
                  ? `ชุมชนสาธารณะ (${communityWorks.length})`
                  : `Community (${communityWorks.length})`}
              </button>
            </div>

            {/* Category Filter */}
            <div className="inline-flex p-1 rounded-lg bg-[#E6D9C5] gap-0.5">
              {(
                [
                  { id: 'all', th: 'ทั้งหมด', en: 'All' },
                  { id: 'project', th: 'Project', en: 'Project' },
                  { id: 'lab', th: 'Lab', en: 'Lab' },
                  { id: 'template', th: 'Template', en: 'Template' },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setKindFilter(cat.id)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                    kindFilter === cat.id
                      ? 'bg-[#FAF3E6] text-[#C2410C] shadow-xs'
                      : 'text-stone-700 hover:text-stone-900'
                  }`}
                >
                  {isTh ? cat.th : cat.en}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Search */}
            <div className="relative w-full sm:w-56">
              <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                data-testid="work-search-input"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder={isTh ? 'ค้นหาชื่องาน, แท็ก...' : 'Search work, tags...'}
                className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs text-stone-900 focus:outline-none focus:border-[#EA580C]"
              />
            </div>

            {/* Dual 3D Preview Toggle: Circuit + Enclosure vs Circuit Only */}
            <div className="inline-flex p-1 rounded-lg bg-[#E6D9C5] gap-0.5">
              <button
                type="button"
                data-testid="work-preview-circuit-case"
                onClick={() => setPreviewMode('circuit_case')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                  previewMode === 'circuit_case'
                    ? 'bg-[#FAF3E6] text-[#C2410C] shadow-xs'
                    : 'text-stone-700 hover:text-stone-900'
                }`}
              >
                <Box className="w-3 h-3" />
                <span>{isTh ? 'วงจร + กล่อง 3D' : 'Circuit + Case'}</span>
              </button>
              <button
                type="button"
                data-testid="work-preview-circuit"
                onClick={() => setPreviewMode('circuit')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                  previewMode === 'circuit'
                    ? 'bg-[#FAF3E6] text-[#C2410C] shadow-xs'
                    : 'text-stone-700 hover:text-stone-900'
                }`}
              >
                <Layers className="w-3 h-3" />
                <span>{isTh ? 'เฉพาะวงจร 3D' : 'Circuit Only'}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void refreshAllWorks()}
              aria-label={isTh ? 'รีเฟรชรายการ Work' : 'Refresh Work list'}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-xs font-medium text-stone-700 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingCloud ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{isTh ? 'รีเฟรช' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Work Gallery Grid */}
        {visibleWorks.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#CDBEAA] bg-[#FAF3E6] p-10 text-center space-y-3">
            <Wrench className="w-8 h-8 text-stone-400 mx-auto" />
            <div className="space-y-1">
              <h2 className="font-display text-base font-bold text-stone-800">
                {tab === 'my'
                  ? isTh
                    ? 'ยังไม่มีผลงานที่บันทึกไว้ใน Work'
                    : 'No saved Work projects yet'
                  : isTh
                    ? 'ยังไม่มีผลงานสาธารณะที่ตรงกับเงื่อนไข'
                    : 'No matching community Work found'}
              </h2>
              <p className="text-xs text-stone-500 max-w-md mx-auto">
                {tab === 'my'
                  ? isTh
                    ? 'กดปุ่ม "บันทึกงานปัจจุบันลง Work" ด้านบน เพื่อเก็บชุดวงจร 3D โค้ด และกล่องอุปกรณ์ไว้ใช้งานหรือพิมพ์ 3D ภายหลัง'
                    : 'Click "Save Current Workspace" above to snapshot your 3D circuit, firmware, and 3D case CAD.'
                  : isTh
                    ? 'ลองเปลี่ยนคำค้นหา หรือบันทึกโปรเจกต์ของคุณแบบ Public เพื่อแบ่งปันกับเพื่อนร่วมแลป'
                    : 'Try another search query, or publish one of your Cloud projects to share with others.'}
              </p>
            </div>
            {tab === 'my' && (
              <button
                type="button"
                onClick={() => {
                  setSaveTitle(projectName || (isTh ? 'ผลงานใหม่' : 'Untitled Work'));
                  setSavePanelOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isTh ? 'บันทึกงานปัจจุบันเป็นชิ้นแรก' : 'Save First Work'}</span>
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {visibleWorks.map((item) => {
              const summary = computeWorkCardSummary(item, lang);
              const cacheKey = makeProjectThumbCacheKey(
                item.id,
                item.updatedAtMs,
                previewMode,
              );
              const previewUrl = previewsByCacheKey[cacheKey];
              const isOwnedCloud =
                item.source === 'cloud' && Boolean(user && item.ownerId === user.uid);
              const isActiveWork =
                (item.source === 'cloud' && activeCloudProjectId === item.id) ||
                (item.source === 'local' && activeLocalWorkId === item.id);
              const snaps = snapshotsByProject[item.id] ?? [];
              const snapsOpen = expandedSnapId === item.id;

              const sourceLabel = item.source === 'cloud' ? 'Cloud' : 'Local';
              const kindLabel =
                item.kind === 'lab'
                  ? 'Lab'
                  : item.kind === 'template'
                    ? 'Template'
                    : 'Project';
              const visLabel =
                item.visibility === 'public'
                  ? isTh
                    ? 'สาธารณะ'
                    : 'Public'
                  : isTh
                    ? 'ส่วนตัว'
                    : 'Private';

              return (
                <article
                  key={`${item.source}-${item.id}`}
                  data-testid={`work-card-${item.id}`}
                  className={`flex flex-col justify-between rounded-xl border bg-[#FAF3E6] overflow-hidden shadow-sm transition-colors ${
                    isActiveWork
                      ? 'border-[#EA580C] ring-1 ring-orange-200'
                      : 'border-[#CDBEAA] hover:border-[#EA580C]/70'
                  }`}
                >
                  <div>
                    {/* Visual 3D Circuit / 3D Case CAD Viewport Preview */}
                    <div className="relative h-52 w-full bg-[#EAE0D0] border-b border-[#D6C6AF] drafting-grid flex items-center justify-center p-1.5 overflow-hidden">
                      {previewUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={previewUrl}
                          data-testid={`work-3d-img-${item.id}`}
                          alt={item.title}
                          className="w-full h-full object-contain drop-shadow-sm"
                        />
                      ) : (
                        <CircuitSchematicPreview
                          boardPresent={item.boardPresent}
                          boardPose={item.boardPose}
                          components={item.components}
                          extraWires={item.extraWires}
                          enclosureConfig={item.enclosureConfig}
                          showCaseOutline={previewMode === 'circuit_case'}
                        />
                      )}
                      <span className="absolute bottom-2 right-2 text-[10px] font-mono tabular-nums font-semibold text-stone-800 bg-[#FAF3E6]/95 px-1.5 py-0.5 border border-[#CDBEAA]">
                        {summary.outerWidthMm}×{summary.outerLengthMm}×{summary.outerHeightMm} mm
                      </span>
                    </div>

                    {/* Card Body — Zero-Pill Typography */}
                    <div className="p-4 space-y-2">
                      <p className="text-[11px] font-mono text-stone-500 truncate">
                        {sourceLabel} · {kindLabel} · {visLabel}
                        {tab === 'community' ? ` · ${item.ownerName}` : ''}
                      </p>

                      <h2 className="font-display text-base font-bold text-stone-900 leading-snug line-clamp-1">
                        {item.title}
                      </h2>

                      {item.remixedFromTitle && (
                        <p className="text-[11px] font-medium text-[#C2410C] truncate">
                          Remixed from {item.remixedFromTitle}
                        </p>
                      )}

                      {item.description && (
                        <p className="text-xs text-stone-600 leading-relaxed line-clamp-2">
                          {item.description}
                        </p>
                      )}

                      <div className="border-t border-[#E2D4C0] pt-2 space-y-1 text-[11px] font-mono tabular-nums text-stone-700">
                        <div>
                          {summary.primaryBoardName} · {summary.partCount}{' '}
                          {isTh ? 'ชิ้น' : 'parts'} · {summary.wireCount}{' '}
                          {isTh ? 'สายไฟ' : 'wires'} · {summary.firmwareKind}
                        </div>
                        <div className="text-stone-500">
                          {isTh ? summary.caseStyleTh : summary.caseStyleEn} · ~
                          {summary.estFilamentGrams} g PLA · ~{summary.estPrintMinutes}{' '}
                          {isTh ? 'นาที' : 'min'}
                        </div>
                        {summary.partNamesText && (
                          <div className="text-[10.5px] font-sans text-stone-500 truncate">
                            {summary.partNamesText}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Card Actions Footer */}
                  <div className="px-4 pb-4 pt-2.5 border-t border-[#E2D4C0] space-y-2">
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        data-testid={`work-open-${item.id}`}
                        onClick={() => onOpenWork(item)}
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors"
                      >
                        <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                        <span>{isTh ? 'เปิดโต๊ะ 3D' : 'Open'}</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`work-remix-${item.id}`}
                        onClick={() => onRemixWork(item)}
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-stone-800 text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors"
                      >
                        <GitFork className="w-3.5 h-3.5 text-[#EA580C] shrink-0" />
                        <span>Remix</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`work-merge-${item.id}`}
                        onClick={() => onAddWorkToSimulator(item)}
                        className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-stone-800 text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors"
                      >
                        <Plus className="w-3.5 h-3.5 text-[#EA580C] shrink-0" />
                        <span>{isTh ? 'เพิ่มเข้า Sim' : 'Merge'}</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                      <button
                        type="button"
                        data-testid={`work-buildpack-${item.id}`}
                        onClick={() => setBuildPackSubject(toBuildPackSubject(item))}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[11px] font-semibold text-stone-700 cursor-pointer whitespace-nowrap"
                      >
                        <Package className="w-3 h-3 text-[#EA580C]" />
                        <span>Build Pack</span>
                      </button>

                      {item.source === 'cloud' && item.visibility === 'public' && (
                        <button
                          type="button"
                          onClick={() => void handleCopyShareLink(item)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[11px] font-semibold text-stone-700 cursor-pointer whitespace-nowrap"
                        >
                          {copiedId === item.id ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>
                            {copiedId === item.id
                              ? isTh
                                ? 'คัดลอกแล้ว'
                                : 'Copied'
                              : isTh
                                ? 'แชร์ลิงก์'
                                : 'Share'}
                          </span>
                        </button>
                      )}

                      {isOwnedCloud && (
                        <button
                          type="button"
                          onClick={() => void handleToggleSnapshots(item)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[11px] font-semibold text-stone-700 cursor-pointer whitespace-nowrap"
                        >
                          <History className="w-3 h-3 text-[#EA580C]" />
                          <span>Checkpoints</span>
                        </button>
                      )}

                      {item.source === 'local' && canUseCloudWrite && (
                        <button
                          type="button"
                          disabled={syncingLocalId === item.id}
                          onClick={() => void handleSyncLocalToCloud(item)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#EA580C]/50 bg-[#FCEBD9] hover:bg-orange-100 text-[11px] font-semibold text-[#C2410C] cursor-pointer whitespace-nowrap"
                        >
                          {syncingLocalId === item.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <CloudUpload className="w-3 h-3" />
                          )}
                          <span>{isTh ? 'ซิงก์ Cloud' : 'Sync Cloud'}</span>
                        </button>
                      )}

                      {(item.source === 'local' || isOwnedCloud) && (
                        <button
                          type="button"
                          data-testid={`work-delete-${item.id}`}
                          aria-label={isTh ? `ลบ ${item.title}` : `Delete ${item.title}`}
                          onClick={() => void handleDeleteWork(item)}
                          className="ml-auto inline-flex items-center gap-1 px-2 py-1 rounded-md border border-red-200 bg-red-50 hover:bg-red-100 text-[11px] font-semibold text-red-700 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    {/* Inline Checkpoints Drawer for Owned Cloud Projects */}
                    {isOwnedCloud && snapsOpen && (
                      <div className="rounded-lg bg-[#F2E8DA] border border-[#D6C6AF] p-2.5 space-y-2 mt-1">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-[11px] font-bold text-stone-700">
                            {isTh ? 'จุดบันทึก & ส่งงานแลป' : 'Lab Checkpoints'}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={savingSnap}
                              onClick={() => void handleCreateSnapshot(item, 'draft')}
                              className="px-2 py-0.5 rounded bg-[#FAF3E6] border border-[#CDBEAA] hover:border-[#EA580C] text-[10.5px] font-semibold text-stone-700 cursor-pointer"
                            >
                              + Checkpoint
                            </button>
                            <button
                              type="button"
                              disabled={savingSnap}
                              onClick={() => void handleCreateSnapshot(item, 'submitted')}
                              className="px-2 py-0.5 rounded bg-[#EA580C] hover:bg-[#C2410C] text-white text-[10.5px] font-semibold cursor-pointer"
                            >
                              {isTh ? 'ส่งงานแลป' : 'Submit'}
                            </button>
                          </div>
                        </div>
                        {loadingSnaps ? (
                          <div className="text-[11px] text-stone-500">Loading...</div>
                        ) : snaps.length === 0 ? (
                          <div className="text-[11px] text-stone-400">
                            {isTh ? 'ยังไม่มีจุดบันทึก' : 'No checkpoints yet.'}
                          </div>
                        ) : (
                          <div className="space-y-1 max-h-32 overflow-y-auto">
                            {snaps.map((s) => (
                              <div
                                key={s.id}
                                className="flex items-center justify-between gap-2 bg-[#FAF3E6] rounded border border-[#D6C6AF] px-2 py-1 text-[11px]"
                              >
                                <div className="min-w-0">
                                  <div className="font-semibold text-stone-800 truncate">
                                    {s.label}
                                  </div>
                                  <div className="text-[10px] text-stone-500 font-mono">
                                    {s.status.toUpperCase()} · {s.components.length} parts
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => onRestoreSnapshot(s)}
                                  className="px-2 py-0.5 rounded bg-stone-800 text-white text-[10px] font-semibold cursor-pointer shrink-0"
                                >
                                  {isTh ? 'กู้คืน' : 'Restore'}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      <BuildPackModal
        open={Boolean(buildPackSubject)}
        onClose={() => setBuildPackSubject(null)}
        lang={lang}
        subject={buildPackSubject}
      />
    </section>
  );
}
