import type {
  BoardPose,
  EnclosureConfig,
  PlacedComponent,
  WireConnection,
} from './types';

/**
 * Verbatim constants synchronized with firebase-blueprint.json & firestore.rules.
 */
export const FIRESTORE_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  ID_MAX_LEN: 128,
  DISPLAY_NAME_MAX_LEN: 100,
  EMAIL_MAX_LEN: 200,
  PHOTO_URL_MAX_LEN: 500,
  TITLE_MAX_LEN: 120,
  DESCRIPTION_MAX_LEN: 600,
  LAB_NOTE_MAX_LEN: 1500,
  CODE_MAX_LEN: 65536,
  BOARD_CODES_MAX_KEYS: 12,
  COMPONENTS_MAX_ITEMS: 120,
  EXTRA_WIRES_MAX_ITEMS: 300,
  TAGS_MAX_ITEMS: 10,
  TAG_MAX_LEN: 32,
  SNAPSHOT_LABEL_MAX_LEN: 120,
  SNAPSHOT_NOTE_MAX_LEN: 600,
} as const;

export type CloudProjectKind = 'project' | 'lab' | 'template';
export type CloudProjectVisibility = 'private' | 'public';
export type SnapshotStatus = 'draft' | 'submitted' | 'reviewed';

export interface CloudProjectRecord {
  id: string;
  ownerId: string;
  ownerName: string;
  title: string;
  description: string;
  kind: CloudProjectKind;
  visibility: CloudProjectVisibility;
  boardPresent: boolean;
  boardPose: BoardPose;
  code: string;
  boardCodes: Record<string, string>;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  enclosureConfig: EnclosureConfig;
  tags: string[];
  labNote: string;
  remixedFromId?: string;
  remixedFromTitle?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CloudSnapshotRecord {
  id: string;
  projectId: string;
  ownerId: string;
  label: string;
  note: string;
  status: SnapshotStatus;
  code: string;
  boardPresent?: boolean;
  boardPose?: BoardPose;
  boardCodes?: Record<string, string>;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  enclosureConfig?: EnclosureConfig;
  createdAtMs: number;
  updatedAtMs: number;
}

export function isValidFirestoreId(id: string): boolean {
  return (
    typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= FIRESTORE_LIMITS.ID_MAX_LEN &&
    FIRESTORE_LIMITS.ID_PATTERN.test(id)
  );
}

export function generateSafeFirestoreId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'doc';
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  return `${cleanPrefix}_${rand}`.slice(0, FIRESTORE_LIMITS.ID_MAX_LEN);
}

/**
 * Recursively strips `undefined` and non-finite numbers so native Firestore Maps/Lists
 * never reject valid workspace state objects.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') {
    return (Number.isFinite(value) ? value : 0) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function sanitizeTags(rawTags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of rawTags) {
    const cleaned = String(tag ?? '').trim().slice(0, FIRESTORE_LIMITS.TAG_MAX_LEN);
    if (!cleaned || seen.has(cleaned.toLowerCase())) continue;
    seen.add(cleaned.toLowerCase());
    out.push(cleaned);
    if (out.length >= FIRESTORE_LIMITS.TAGS_MAX_ITEMS) break;
  }
  return out;
}

export function sanitizeBoardPose(pose?: BoardPose | null): BoardPose {
  const safePose: BoardPose = {
    xMm: Number.isFinite(pose?.xMm) ? Number(pose?.xMm) : 0,
    zMm: Number.isFinite(pose?.zMm) ? Number(pose?.zMm) : 0,
    rotationDeg: Number.isFinite(pose?.rotationDeg) ? Number(pose?.rotationDeg) : 0,
  };
  if (pose && Number.isFinite(pose.yMm)) safePose.yMm = Number(pose.yMm);
  if (pose && Number.isFinite(pose.rotXDeg)) safePose.rotXDeg = Number(pose.rotXDeg);
  if (pose && Number.isFinite(pose.rotZDeg)) safePose.rotZDeg = Number(pose.rotZDeg);
  if (pose && typeof pose.standVertical === 'boolean') safePose.standVertical = pose.standVertical;
  return safePose;
}

export function sanitizeBoardCodes(boardCodes?: Record<string, string>): Record<string, string> {
  const safeBoardCodes: Record<string, string> = {};
  if (boardCodes && typeof boardCodes === 'object') {
    for (const [k, v] of Object.entries(boardCodes).slice(
      0,
      FIRESTORE_LIMITS.BOARD_CODES_MAX_KEYS,
    )) {
      if (typeof v === 'string') {
        safeBoardCodes[k.slice(0, 64)] = v.slice(0, FIRESTORE_LIMITS.CODE_MAX_LEN);
      }
    }
  }
  return safeBoardCodes;
}

export interface SanitizedProjectInput {
  ownerId: string;
  ownerName: string;
  title: string;
  description: string;
  kind: CloudProjectKind;
  visibility: CloudProjectVisibility;
  boardPresent: boolean;
  boardPose: BoardPose;
  code: string;
  boardCodes: Record<string, string>;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  enclosureConfig: EnclosureConfig;
  tags: string[];
  labNote: string;
  remixedFromId?: string;
  remixedFromTitle?: string;
}

export function sanitizeProjectPayload(input: {
  ownerId: string;
  ownerName: string;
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
}): SanitizedProjectInput {
  const ownerId = input.ownerId.trim();
  if (!isValidFirestoreId(ownerId)) {
    throw new Error('Invalid ownerId format');
  }

  const cleanTitle = (input.title || 'Untitled ESP32 Project')
    .trim()
    .slice(0, FIRESTORE_LIMITS.TITLE_MAX_LEN);
  const title = cleanTitle.length > 0 ? cleanTitle : 'Untitled ESP32 Project';

  const cleanOwnerName = (input.ownerName || 'Maker')
    .trim()
    .slice(0, FIRESTORE_LIMITS.DISPLAY_NAME_MAX_LEN);
  const ownerName = cleanOwnerName.length > 0 ? cleanOwnerName : 'Maker';

  const kind: CloudProjectKind =
    input.kind === 'lab' || input.kind === 'template' ? input.kind : 'project';
  const visibility: CloudProjectVisibility =
    input.visibility === 'public' ? 'public' : 'private';

  const safeBoardCodes = sanitizeBoardCodes(input.boardCodes);
  const safePose = sanitizeBoardPose(input.boardPose);

  const out: SanitizedProjectInput = {
    ownerId,
    ownerName,
    title,
    description: String(input.description ?? '')
      .trim()
      .slice(0, FIRESTORE_LIMITS.DESCRIPTION_MAX_LEN),
    kind,
    visibility,
    boardPresent: Boolean(input.boardPresent),
    boardPose: safePose,
    code: String(input.code ?? '').slice(0, FIRESTORE_LIMITS.CODE_MAX_LEN),
    boardCodes: safeBoardCodes,
    components: stripUndefinedDeep(
      (input.components ?? []).slice(0, FIRESTORE_LIMITS.COMPONENTS_MAX_ITEMS),
    ),
    extraWires: stripUndefinedDeep(
      (input.extraWires ?? []).slice(0, FIRESTORE_LIMITS.EXTRA_WIRES_MAX_ITEMS),
    ),
    enclosureConfig: stripUndefinedDeep(input.enclosureConfig),
    tags: sanitizeTags(input.tags ?? []),
    labNote: String(input.labNote ?? '')
      .trim()
      .slice(0, FIRESTORE_LIMITS.LAB_NOTE_MAX_LEN),
  };

  if (input.remixedFromId && isValidFirestoreId(input.remixedFromId.trim())) {
    out.remixedFromId = input.remixedFromId.trim();
  }
  if (input.remixedFromTitle && input.remixedFromTitle.trim().length > 0) {
    out.remixedFromTitle = input.remixedFromTitle
      .trim()
      .slice(0, FIRESTORE_LIMITS.TITLE_MAX_LEN);
  }

  return out;
}

export function sanitizeSnapshotPayload(input: {
  projectId: string;
  ownerId: string;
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
}) {
  if (!isValidFirestoreId(input.projectId)) {
    throw new Error('Invalid projectId format');
  }
  if (!isValidFirestoreId(input.ownerId)) {
    throw new Error('Invalid ownerId format');
  }
  const cleanLabel = (input.label || 'Checkpoint')
    .trim()
    .slice(0, FIRESTORE_LIMITS.SNAPSHOT_LABEL_MAX_LEN);

  const out: {
    projectId: string;
    ownerId: string;
    label: string;
    note: string;
    status: 'draft' | 'submitted';
    code: string;
    components: PlacedComponent[];
    extraWires: WireConnection[];
    boardPresent?: boolean;
    boardPose?: BoardPose;
    boardCodes?: Record<string, string>;
    enclosureConfig?: EnclosureConfig;
  } = {
    projectId: input.projectId,
    ownerId: input.ownerId,
    label: cleanLabel.length > 0 ? cleanLabel : 'Checkpoint',
    note: String(input.note ?? '')
      .trim()
      .slice(0, FIRESTORE_LIMITS.SNAPSHOT_NOTE_MAX_LEN),
    status: input.status === 'submitted' ? ('submitted' as const) : ('draft' as const),
    code: String(input.code ?? '').slice(0, FIRESTORE_LIMITS.CODE_MAX_LEN),
    components: stripUndefinedDeep(
      (input.components ?? []).slice(0, FIRESTORE_LIMITS.COMPONENTS_MAX_ITEMS),
    ),
    extraWires: stripUndefinedDeep(
      (input.extraWires ?? []).slice(0, FIRESTORE_LIMITS.EXTRA_WIRES_MAX_ITEMS),
    ),
  };

  if (typeof input.boardPresent === 'boolean') {
    out.boardPresent = input.boardPresent;
  }
  if (input.boardPose) {
    out.boardPose = sanitizeBoardPose(input.boardPose);
  }
  if (input.boardCodes) {
    out.boardCodes = sanitizeBoardCodes(input.boardCodes);
  }
  if (input.enclosureConfig) {
    out.enclosureConfig = stripUndefinedDeep(input.enclosureConfig);
  }

  return out;
}
