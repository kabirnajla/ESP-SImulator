# ESP32 Studio — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Default Deny**: All unspecified paths under `/databases/{database}/documents` are denied for read and write.
2. **PII Isolation**: `/users/{userId}` contains `email` and is readable only by the matching `userId` owner or a verified admin. Non-admins cannot list `/users`.
3. **No Self-Assigned Privilege**: On `/users/{userId}` creation, `role` MUST equal `'member'`. On update, `role`, `uid`, and `createdAt` are immutable.
4. **Verified Identity & Ownership**: Every write requires `request.auth != null && request.auth.token.email_verified == true`. `ownerId` / `uid` must strictly match `request.auth.uid` on create and remain immutable on update.
5. **Path Variable Hardening**: Every single-document `get`, `create`, `update`, and `delete` validates IDs via `^[a-zA-Z0-9_\-]+$` and max length 128.
6. **Temporal Integrity**: `createdAt == request.time` on create (immutable thereafter) and `updatedAt == request.time` on create & update.
7. **Master Gate & Orphan Prevention**: `/projects/{projectId}/snapshots/{snapshotId}` MUST verify via `get()` that `/projects/$(projectId)` exists and belongs to `request.auth.uid` (or user is admin), and `incoming().projectId == projectId`.
8. **Terminal State Locking**: Once a snapshot reaches `status == 'reviewed'`, non-admins cannot modify or delete it.
9. **Secure List Queries**: `allow list` on `/projects` evaluates `resource.data.visibility == 'public' || (isSignedIn() && (resource.data.ownerId == request.auth.uid || isAdmin()))` so clients cannot scrape private projects.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Self-Admin Escalation**: Create `/users/u1` with `role: "admin"` as non-admin `u1`.
2. **PII Blanket Read**: Read `/users/u2` as authenticated user `u1`.
3. **Unverified Email Write**: Create `/projects/p1` with `email_verified: false`.
4. **Shadow Field Injection (Create)**: Create `/projects/p1` with ghost field `isFeatured: true`.
5. **Shadow Field Injection (Update)**: Update `/projects/p1` adding ghost field `verified: true`.
6. **Owner Spoofing**: Create `/projects/p1` with `ownerId: "victim_uid"` while signed in as `attacker_uid`.
7. **Immutable Owner Tampering**: Update `/projects/p1` changing `ownerId` from `u1` to `u2`.
8. **Client-Spoofed Timestamp**: Create `/projects/p1` with `createdAt` != `request.time`.
9. **Path ID Poisoning**: Create `/projects/../../evil$id` or 200-char ID.
10. **Denial-of-Wallet Oversized String/Array**: Create `/projects/p1` with `title` > 120 chars or `tags.size()` > 10.
11. **Orphaned Snapshot Creation**: Create `/projects/nonexistent/snapshots/s1` or snapshot under another user's project.
12. **Terminal State Bypass**: Non-admin attempts to update `/projects/p1/snapshots/s1` when `existing().status == "reviewed"`.
