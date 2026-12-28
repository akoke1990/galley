import type { NextConfig } from 'next';
const config: NextConfig = { poweredByHeader: false, devIndicators: false, agentRules: false, async headers() { return [{ source: '/((?!api/).*)', headers: [{ key: 'x-frame-options', value: 'DENY' }, { key: 'x-content-type-options', value: 'nosniff' }, { key: 'referrer-policy', value: 'same-origin' }] }]; } };
export default config;
