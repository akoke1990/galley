import { GalleyError } from './errors.js';

export const PERMISSIONS = ['library.read', 'email.read', 'email.edit', 'email.copy_across', 'image.upload', 'comment.write', 'review.request', 'review.decide', 'email.deploy', 'brand.manage', 'module.manage', 'segment.manage', 'settings.manage', 'audit.read', 'user.manage', 'signature.preview', 'signature.people', 'signature.rollout'] as const;
export type Permission = (typeof PERMISSIONS)[number];
export const ROLES = ['super_admin', 'brand_admin', 'marketer', 'marketing_lead', 'brand_reviewer', 'legal_reviewer', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

const read: Permission[] = ['library.read', 'email.read'];
const build: Permission[] = [...read, 'email.edit', 'image.upload', 'comment.write', 'review.request', 'email.deploy', 'signature.preview'];
const review: Permission[] = [...read, 'comment.write', 'review.decide', 'audit.read', 'signature.preview'];
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  super_admin: PERMISSIONS,
  brand_admin: [...build, 'email.copy_across', 'review.decide', 'brand.manage', 'module.manage', 'segment.manage', 'audit.read', 'signature.people', 'signature.rollout'],
  marketer: build,
  marketing_lead: [...new Set([...build, ...review, 'email.copy_across' as const])],
  brand_reviewer: review,
  legal_reviewer: review,
  viewer: read,
};

export const SCOPES = ['libraries:read', 'emails:read', 'emails:write', 'images:write', 'dam:read', 'dynamic-content:read', 'dynamic-content:write', 'renders:write'] as const;
export type Scope = (typeof SCOPES)[number];

export interface Actor {
  tenantId: string;
  userId: string;
  name: string;
  role: Role;
  /** Empty = every library. */
  libraryIds: string[];
  /** 'session' is a person in the web app. 'agent' is an OAuth connection acting for a person. 'service' is server to server. */
  via: 'session' | 'agent' | 'service';
  scopes: readonly string[];
  clientName?: string;
}

/** Release actions, and other people's details, belong to a person in the app. No scope can grant them, so an agent token can never obtain them. */
export const HUMAN_ONLY: readonly Permission[] = ['review.request', 'review.decide', 'email.deploy', 'brand.manage', 'module.manage', 'segment.manage', 'settings.manage', 'user.manage', 'signature.preview', 'signature.people', 'signature.rollout'];

/** Scope (the connection) is checked before permission (the person). Both must pass. */
export function authorize(actor: Actor, permission: Permission, scope?: Scope): void {
  if (actor.via !== 'session') {
    if (HUMAN_ONLY.includes(permission)) throw new GalleyError('INSUFFICIENT_SCOPE', `Connections can create drafts only. "${permission}" must be done by a person in Galley.`, { permission });
    if (!scope || !actor.scopes.includes(scope)) throw new GalleyError('INSUFFICIENT_SCOPE', `Insufficient OAuth scope: this connection lacks ${scope ?? 'access to this action'}.`, { required: scope });
  }
  if (!ROLE_PERMISSIONS[actor.role].includes(permission)) throw new GalleyError('PERMISSION_DENIED', `Your role (${actor.role}) does not have the "${permission}" permission.`, { permission, role: actor.role });
}
export const can = (role: Role, p: Permission) => ROLE_PERMISSIONS[role].includes(p);
export function assertLibrary(actor: Actor, libraryId: string): void {
  if (actor.libraryIds.length && !actor.libraryIds.includes(libraryId)) throw new GalleyError('NOT_FOUND', 'Library not found.');
}
