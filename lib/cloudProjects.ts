import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  CloudProjectKind,
  CloudProjectRecord,
  CloudProjectVisibility,
  CloudSnapshotRecord,
  FIRESTORE_LIMITS,
  generateSafeFirestoreId,
  isValidFirestoreId,
  sanitizeProjectPayload,
  sanitizeSnapshotPayload,
} from './firebaseSchemas';
import type {
  BoardPose,
  EnclosureConfig,
  PlacedComponent,
  WireConnection,
} from './types';

function toMillis(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis: unknown }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  return Date.now();
}

function mapBoardPose(raw: unknown): BoardPose {
  const pose = (raw && typeof raw === 'object' ? raw : {}) as Partial<BoardPose>;
  const out: BoardPose = {
    xMm: Number(pose.xMm ?? 0),
    zMm: Number(pose.zMm ?? 0),
    rotationDeg: Number(pose.rotationDeg ?? 0),
  };
  if (typeof pose.yMm === 'number' && Number.isFinite(pose.yMm)) out.yMm = pose.yMm;
  if (typeof pose.rotXDeg === 'number' && Number.isFinite(pose.rotXDeg)) out.rotXDeg = pose.rotXDeg;
  if (typeof pose.rotZDeg === 'number' && Number.isFinite(pose.rotZDeg)) out.rotZDeg = pose.rotZDeg;
  if (typeof pose.standVertical === 'boolean') out.standVertical = pose.standVertical;
  return out;
}

function mapProjectDoc(id: string, data: Record<string, unknown>): CloudProjectRecord {
  return {
    id,
    ownerId: String(data.ownerId ?? ''),
    ownerName: String(data.ownerName ?? 'Maker'),
    title: String(data.title ?? 'Untitled Project'),
    description: String(data.description ?? ''),
    kind:
      data.kind === 'lab' || data.kind === 'template' ? data.kind : 'project',
    visibility: data.visibility === 'public' ? 'public' : 'private',
    boardPresent: data.boardPresent !== false,
    boardPose: mapBoardPose(data.boardPose),
    code: String(data.code ?? ''),
    boardCodes:
      data.boardCodes && typeof data.boardCodes === 'object'
        ? (data.boardCodes as Record<string, string>)
        : {},
    components: Array.isArray(data.components)
      ? (data.components as PlacedComponent[])
      : [],
    extraWires: Array.isArray(data.extraWires)
      ? (data.extraWires as WireConnection[])
      : [],
    enclosureConfig: (data.enclosureConfig ?? {}) as EnclosureConfig,
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    labNote: String(data.labNote ?? ''),
    remixedFromId:
      typeof data.remixedFromId === 'string' && data.remixedFromId.length > 0
        ? data.remixedFromId
        : undefined,
    remixedFromTitle:
      typeof data.remixedFromTitle === 'string' && data.remixedFromTitle.length > 0
        ? data.remixedFromTitle
        : undefined,
    createdAtMs: toMillis(data.createdAt),
    updatedAtMs: toMillis(data.updatedAt),
  };
}

export async function syncUserProfile(user: User): Promise<void> {
  if (!isValidFirestoreId(user.uid)) return;
  const userPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const displayName = (user.displayName || user.email?.split('@')[0] || 'Maker')
    .trim()
    .slice(0, FIRESTORE_LIMITS.DISPLAY_NAME_MAX_LEN);
  const email = (user.email || 'unknown@local')
    .trim()
    .slice(0, FIRESTORE_LIMITS.EMAIL_MAX_LEN);
  const photoURL = (user.photoURL || '').trim().slice(0, FIRESTORE_LIMITS.PHOTO_URL_MAX_LEN);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName: displayName || 'Maker',
        email,
        photoURL,
        role: 'member',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: displayName || 'Maker',
        email,
        photoURL,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function listMyProjects(uid: string): Promise<CloudProjectRecord[]> {
  if (!isValidFirestoreId(uid)) return [];
  const path = 'projects';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      limit(50),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => mapProjectDoc(d.id, d.data() as Record<string, unknown>))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listPublicProjects(): Promise<CloudProjectRecord[]> {
  const path = 'projects';
  try {
    const q = query(
      collection(db, path),
      where('visibility', '==', 'public'),
      limit(30),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => mapProjectDoc(d.id, d.data() as Record<string, unknown>))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function getCloudProjectById(
  projectId: string,
): Promise<CloudProjectRecord | null> {
  if (!isValidFirestoreId(projectId)) return null;
  const path = `projects/${projectId}`;
  try {
    const snap = await getDoc(doc(db, 'projects', projectId));
    if (!snap.exists()) return null;
    return mapProjectDoc(snap.id, snap.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudProject(params: {
  existingProjectId?: string | null;
  user: User;
  title: string;
  description?: string;
  kind?: CloudProjectKind;
  visibility?: CloudProjectVisibility;
  boardPresent: boolean;
  boardPose: BoardPose;
  code: string;
  boardCodes?: Record<string, string>;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  enclosureConfig: EnclosureConfig;
  tags?: string[];
  labNote?: string;
  remixedFromId?: string;
  remixedFromTitle?: string;
}): Promise<CloudProjectRecord> {
  const ownerName =
    params.user.displayName || params.user.email?.split('@')[0] || 'Maker';

  const sanitized = sanitizeProjectPayload({
    ownerId: params.user.uid,
    ownerName,
    title: params.title,
    description: params.description,
    kind: params.kind,
    visibility: params.visibility,
    boardPresent: params.boardPresent,
    boardPose: params.boardPose,
    code: params.code,
    boardCodes: params.boardCodes,
    components: params.components,
    extraWires: params.extraWires,
    enclosureConfig: params.enclosureConfig,
    tags: params.tags,
    labNote: params.labNote,
    remixedFromId: params.remixedFromId,
    remixedFromTitle: params.remixedFromTitle,
  });

  const isUpdate =
    Boolean(params.existingProjectId) &&
    isValidFirestoreId(params.existingProjectId ?? '');

  if (isUpdate && params.existingProjectId) {
    const path = `projects/${params.existingProjectId}`;
    const ref = doc(db, 'projects', params.existingProjectId);
    try {
      await updateDoc(ref, {
        ownerName: sanitized.ownerName,
        title: sanitized.title,
        description: sanitized.description,
        kind: sanitized.kind,
        visibility: sanitized.visibility,
        boardPresent: sanitized.boardPresent,
        boardPose: sanitized.boardPose,
        code: sanitized.code,
        boardCodes: sanitized.boardCodes,
        components: sanitized.components,
        extraWires: sanitized.extraWires,
        enclosureConfig: sanitized.enclosureConfig,
        tags: sanitized.tags,
        labNote: sanitized.labNote,
        updatedAt: serverTimestamp(),
      });
      return {
        id: params.existingProjectId,
        ...sanitized,
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  const newId = generateSafeFirestoreId(sanitized.kind === 'lab' ? 'lab' : 'proj');
  const path = `projects/${newId}`;
  try {
    await setDoc(doc(db, 'projects', newId), {
      ...sanitized,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      id: newId,
      ...sanitized,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteCloudProject(projectId: string): Promise<void> {
  if (!isValidFirestoreId(projectId)) return;
  const path = `projects/${projectId}`;
  try {
    await deleteDoc(doc(db, 'projects', projectId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createLabSnapshot(params: {
  projectId: string;
  user: User;
  label: string;
  note?: string;
  status?: 'draft' | 'submitted';
  code: string;
  boardPresent?: boolean;
  boardPose?: BoardPose;
  boardCodes?: Record<string, string>;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  enclosureConfig?: EnclosureConfig;
}): Promise<CloudSnapshotRecord> {
  const sanitized = sanitizeSnapshotPayload({
    projectId: params.projectId,
    ownerId: params.user.uid,
    label: params.label,
    note: params.note,
    status: params.status,
    code: params.code,
    boardPresent: params.boardPresent,
    boardPose: params.boardPose,
    boardCodes: params.boardCodes,
    components: params.components,
    extraWires: params.extraWires,
    enclosureConfig: params.enclosureConfig,
  });
  const snapId = generateSafeFirestoreId('snap');
  const path = `projects/${params.projectId}/snapshots/${snapId}`;
  try {
    await setDoc(doc(db, 'projects', params.projectId, 'snapshots', snapId), {
      ...sanitized,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      id: snapId,
      ...sanitized,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listProjectSnapshots(
  projectId: string,
  uid: string,
): Promise<CloudSnapshotRecord[]> {
  if (!isValidFirestoreId(projectId) || !isValidFirestoreId(uid)) return [];
  const path = `projects/${projectId}/snapshots`;
  try {
    const q = query(
      collection(db, 'projects', projectId, 'snapshots'),
      where('ownerId', '==', uid),
      limit(25),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          projectId: String(data.projectId ?? projectId),
          ownerId: String(data.ownerId ?? uid),
          label: String(data.label ?? 'Checkpoint'),
          note: String(data.note ?? ''),
          status:
            data.status === 'submitted' || data.status === 'reviewed'
              ? data.status
              : 'draft',
          code: String(data.code ?? ''),
          boardPresent: typeof data.boardPresent === 'boolean' ? data.boardPresent : undefined,
          boardPose: data.boardPose ? mapBoardPose(data.boardPose) : undefined,
          boardCodes:
            data.boardCodes && typeof data.boardCodes === 'object'
              ? (data.boardCodes as Record<string, string>)
              : undefined,
          components: Array.isArray(data.components)
            ? (data.components as PlacedComponent[])
            : [],
          extraWires: Array.isArray(data.extraWires)
            ? (data.extraWires as WireConnection[])
            : [],
          enclosureConfig:
            data.enclosureConfig && typeof data.enclosureConfig === 'object'
              ? (data.enclosureConfig as EnclosureConfig)
              : undefined,
          createdAtMs: toMillis(data.createdAt),
          updatedAtMs: toMillis(data.updatedAt),
        } satisfies CloudSnapshotRecord;
      })
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
