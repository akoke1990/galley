import type { BrandBook, Condition, Doc, LibraryConfig, ModuleDef, Segment, Variant } from '@galley/ast';
import type { Permission, QaReport, Role } from '@galley/governance';
export type Status = 'draft' | 'in_review' | 'approved' | 'deployed';
export interface EmailBrief { id: string; name: string; channel: Doc['channel']; lang: string; status: Status; library_id: string; library: string; save_version: number; content_hash: string; tags: string[]; source_id: string | null; author: string | null; created_via: string; updated_at: string }
export interface Stage { id: string; name: string; role: Role; dueAt: string; decision: 'approved' | 'changes_requested' | null; note: string | null; decidedByName: string | null; decidedAt: string | null; overdue: boolean }
export interface Review { id: string; status: 'open' | 'approved' | 'changes_requested' | 'superseded'; contentHash: string; saveVersion: number; requestedBy: string; createdAt: string; stages: Stage[] }
export interface EmailFull extends Omit<EmailBrief, 'library' | 'author' | 'created_via'> { doc: Doc; brief: string | null; library: { id: string; key: string; name: string }; variants: Variant[]; review: Review | null; qa: (QaReport & { stale: boolean }) | null; module_updates: { moduleId: number; rule: string; message: string; blocking: boolean }[] }
export interface SegmentSetView { id: string; name: string; segments: Segment[]; library_ids?: string[] }
export type { Doc };
export interface Library { id: string; key: string; name: string; region: string; config: LibraryConfig; brand: BrandBook; brand_book_id: string; modules: ModuleDef[]; templates: { id: string; name: string; description: string; channel: Doc['channel']; module_count: number }[]; segment_sets: SegmentSetView[] }
export interface LibraryBrief { id: string; key: string; name: string; region: string; brand_book_id: string; languages: string[] }
export interface Me { id: string; name: string; role: Role; permissions: Permission[]; tenant: { name: string }; can_change_password: boolean }
export interface Comment { id: string; parentId: string | null; moduleId: number | null; elementId: number | null; variant: string | null; body: string; author: string; saveVersion: number; resolvedAt: string | null; createdAt: string }
export interface Render { id: string; kind: 'shots' | 'pdf'; status: 'queued' | 'running' | 'done' | 'failed'; email_id: string | null; content_hash: string | null; error: string | null; created_at: string; share_url: string; file_url: string | null; note: string; name?: string; shots: { profile: string; client: string; variant: string; width: number; height: number; removed: { feature: string; count: number }[]; url: string }[] }
export interface Connection { id: string; provider: string; kind: 'email' | 'work' | 'review' | 'assets' | 'people' | 'mailbox' | 'cms'; name: string; base_url: string; sandbox: boolean; library_ids: string[] }
export interface AuditRow { seq: number; at: string; actorName: string; via: string; action: string; targetType: string; targetId: string; data: Record<string, unknown>; prevHash: string; hash: string }
export interface Image { id: string; src: string; url: string; name: string; width: number; height: number; bytes: number; alt: string; approved: boolean }
export interface SegmentRow { id: string; name: string; condition: Condition; libraryIds: string[] }
export interface ModuleRow { key: string; published: ModuleDef | null; draft: ModuleDef | null; libraries: { id: string; name: string }[] }
