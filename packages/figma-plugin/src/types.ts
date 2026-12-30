import type { ElementPatch, ModuleDef } from '@galley/ast';
import type { Declined } from '@galley/governance';

export interface FigmaModuleExport { key: string; version: number; elements: { id: number; patch: ElementPatch }[]; order: number }
export interface Fonts { heading: string; body: string }
/** Something a designer should know. `node` lets the UI jump to the layer. */
export interface Notice { level: 'blocked' | 'info'; message: string; node?: string }
/** A replaced picture that must be uploaded before the export is complete. */
export interface PendingImage { order: number; elementId: number; node: string; name: string; bytes?: Uint8Array; field?: 'src' | 'thumbnailSrc' }
export interface Reading { modules: FigmaModuleExport[]; notices: Notice[]; images: PendingImage[]; nodes: Record<string, string>; libraryId: string }
export interface SelectedImage { node: string; name: string; alt: string }
export interface Session { clientId: string; accessToken: string; refreshToken?: string }

export type ToMain =
  | { type: 'ready' }
  | { type: 'save-session'; session: Session | null }
  | { type: 'save-library'; libraryId: string }
  | { type: 'insert'; libraryId: string; modules: ModuleDef[]; fonts: Fonts; images: Record<string, Uint8Array>; palette: string[]; spacing?: number[] }
  | { type: 'read' }
  | { type: 'read-component' }
  | { type: 'set-alt'; node: string; alt: string }
  | { type: 'focus'; node: string };
export type ToUi =
  | { type: 'init'; session: Session | null; libraryId: string | null }
  | { type: 'inserted'; count: number; notices: Notice[] }
  | { type: 'reading'; reading: Reading; checks: Declined[] }
  | { type: 'component'; module: ModuleDef; notices: Notice[]; images: PendingImage[] }
  | { type: 'selection'; image: SelectedImage | null }
  | { type: 'error'; message: string };
