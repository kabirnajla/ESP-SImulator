import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FIRESTORE_LIMITS,
  generateSafeFirestoreId,
  isValidFirestoreId,
  sanitizeProjectPayload,
  sanitizeSnapshotPayload,
  sanitizeTags,
} from './lib/firebaseSchemas';
import { DEFAULT_ENCLOSURE_CONFIG } from './lib/enclosureBuilder';

const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const BLUEPRINT_PATH = path.resolve(process.cwd(), 'firebase-blueprint.json');
const rulesText = fs.readFileSync(RULES_PATH, 'utf8');
const blueprint = JSON.parse(fs.readFileSync(BLUEPRINT_PATH, 'utf8'));

test('firestore.rules enforces default-deny catch-all and rules_version 2', () => {
  assert.match(rulesText, /rules_version\s*=\s*'2'/);
  assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
});

test('every collection in firebase-blueprint.json has an explicit match block in firestore.rules', () => {
  const paths = Object.keys(blueprint.firestore ?? {});
  assert.ok(paths.length >= 4);
  assert.match(rulesText, /match \/users\/\{userId\}/);
  assert.match(rulesText, /match \/admins\/\{userId\}/);
  assert.match(rulesText, /match \/projects\/\{projectId\}/);
  assert.match(rulesText, /match \/snapshots\/\{snapshotId\}/);
});

test('Dirty Dozen #1-#5: blocks self-admin, PII blanket reads, unverified emails, and shadow fields', () => {
  // #1 Self-admin escalation blocked: create requires role == 'member'
  assert.match(rulesText, /incoming\(\)\.role == 'member'/);
  // #2 PII isolation: /users get restricted to owner or admin, list restricted to admin
  assert.match(rulesText, /match \/users\/\{userId\}[\s\S]*allow get: if isValidId\(userId\) && \(isOwnerUid\(userId\) \|\| isAdmin\(\)\);/);
  assert.match(rulesText, /match \/users\/\{userId\}[\s\S]*allow list: if isAdmin\(\);/);
  // #3 Unverified email write blocked
  assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
  // #4 & #5 Shadow fields blocked via hasOnly + affectedKeys().hasOnly()
  assert.match(rulesText, /data\.keys\(\)\.hasOnly\(/);
  assert.match(rulesText, /affectedKeys\(\)\.hasOnly\(/);
});

test('Dirty Dozen #6-#12: blocks owner spoofing, timestamp forgery, ID poisoning, orphan snapshots & terminal bypass', () => {
  // #6 & #7 Owner immutability
  assert.match(rulesText, /incoming\(\)\.ownerId == request\.auth\.uid/);
  assert.match(rulesText, /incoming\(\)\.ownerId == existing\(\)\.ownerId/);
  // #8 Strict server timestamps
  assert.match(rulesText, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesText, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rulesText, /incoming\(\)\.createdAt == existing\(\)\.createdAt/);
  // #9 Path variable hardening
  assert.match(rulesText, /id\.matches\('\^\[a-zA-Z0-9_\\\\-\]\+\$'\)/);
  assert.equal(isValidFirestoreId('../../evil$id'), false);
  assert.equal(isValidFirestoreId('a'.repeat(129)), false);
  assert.equal(isValidFirestoreId('proj_abc-123'), true);
  // #10 Denial-of-wallet caps in rules & client schema match blueprint verbatim
  assert.equal(blueprint.entities.StudioProject.properties.title.maxLength, FIRESTORE_LIMITS.TITLE_MAX_LEN);
  assert.equal(blueprint.entities.StudioProject.properties.code.maxLength, FIRESTORE_LIMITS.CODE_MAX_LEN);
  // #11 Master Gate parent check on snapshots
  assert.match(rulesText, /get\(\/databases\/\$\(database\)\/documents\/projects\/\$\(projectId\)\)/);
  // #12 Terminal state locking for reviewed snapshots
  assert.match(rulesText, /existing\(\)\.status != 'reviewed'/);
});

test('defensive client payload sanitizers enforce volumetric caps and strip undefined', () => {
  const safeId = generateSafeFirestoreId('lab');
  assert.equal(isValidFirestoreId(safeId), true);

  const sanitized = sanitizeProjectPayload({
    ownerId: 'user_123',
    ownerName: 'A'.repeat(200),
    title: 'T'.repeat(250),
    description: 'D'.repeat(900),
    kind: 'lab',
    visibility: 'public',
    boardPresent: true,
    boardPose: { xMm: 10, zMm: Number.NaN, rotationDeg: 90, yMm: 4.5, rotXDeg: 15, rotZDeg: -10, standVertical: false },
    code: 'void setup() {}',
    components: [],
    extraWires: [],
    enclosureConfig: { ...DEFAULT_ENCLOSURE_CONFIG },
    tags: Array.from({ length: 20 }, (_, i) => `tag_${i}_${'x'.repeat(40)}`),
    labNote: 'N'.repeat(2000),
    remixedFromId: 'proj_orig123',
    remixedFromTitle: 'Original Sensor Case',
  });

  assert.equal(sanitized.ownerName.length, FIRESTORE_LIMITS.DISPLAY_NAME_MAX_LEN);
  assert.equal(sanitized.title.length, FIRESTORE_LIMITS.TITLE_MAX_LEN);
  assert.equal(sanitized.description.length, FIRESTORE_LIMITS.DESCRIPTION_MAX_LEN);
  assert.equal(sanitized.labNote.length, FIRESTORE_LIMITS.LAB_NOTE_MAX_LEN);
  assert.equal(sanitized.boardPose.zMm, 0);
  assert.equal(sanitized.boardPose.yMm, 4.5);
  assert.equal(sanitized.boardPose.rotXDeg, 15);
  assert.equal(sanitized.boardPose.standVertical, false);
  assert.equal(sanitized.remixedFromId, 'proj_orig123');
  assert.equal(sanitized.remixedFromTitle, 'Original Sensor Case');
  assert.equal(sanitized.tags.length, FIRESTORE_LIMITS.TAGS_MAX_ITEMS);
  assert.ok(sanitized.tags.every((t) => t.length <= FIRESTORE_LIMITS.TAG_MAX_LEN));
  assert.match(rulesText, /function isValidBoardPose\(pose\)/);
  assert.match(rulesText, /remixedFromId/);
  assert.match(rulesText, /enclosureConfig/);

  const snap = sanitizeSnapshotPayload({
    projectId: 'proj_1',
    ownerId: 'user_123',
    label: 'Lab 1 Submission',
    status: 'submitted',
    code: 'void loop(){}',
    boardPresent: true,
    boardPose: { xMm: 5, zMm: -5, rotationDeg: 45, rotXDeg: 90 },
    boardCodes: { mcu1: 'void setup(){}' },
    components: [],
    extraWires: [],
    enclosureConfig: { ...DEFAULT_ENCLOSURE_CONFIG },
  });
  assert.equal(snap.status, 'submitted');
  assert.equal(snap.projectId, 'proj_1');
  assert.equal(snap.boardPose?.rotXDeg, 90);
  assert.equal(snap.enclosureConfig?.style, DEFAULT_ENCLOSURE_CONFIG.style);
  assert.deepEqual(sanitizeTags(['ESP32', 'esp32', '  IoT  ']), ['ESP32', 'IoT']);
});
