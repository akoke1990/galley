export type ServiceKind = 'microsoft' | 'google' | 'custom';
export const SERVICE: Record<ServiceKind, string> = { microsoft: 'Microsoft', google: 'Google', custom: 'Another service' };
const BUTTON: Record<ServiceKind, string> = { microsoft: 'Continue with Microsoft', google: 'Continue with Google', custom: 'Continue with your work account' };
export const withService = (k: ServiceKind) => BUTTON[k];
