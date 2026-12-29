export type ServiceKind = 'microsoft' | 'google' | 'custom';
export const SERVICE: Record<ServiceKind, string> = { microsoft: 'Microsoft', google: 'Google', custom: 'Another service' };
export const withService = (k: ServiceKind) => (k === 'custom' ? 'Continue with your work account' : `Continue with ${SERVICE[k]}`);
