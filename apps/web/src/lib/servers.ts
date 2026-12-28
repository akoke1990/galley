/** Tool servers, as the API describes them. Everything a server says about itself is its own claim. */
export interface Argument { name: string; type: 'string' | 'number' | 'integer' | 'boolean'; description: string; required: boolean }
export interface Tool { name: string; title: string | null; description: string; state: 'on' | 'off' | 'changed' | 'gone'; fingerprint: string; says_read_only: boolean; arguments: Argument[]; other_required: string[]; schema: unknown; was: { title: string | null; description: string; schema: unknown } | null; allowed_by: string | null }
export interface Job { tool: string; id: string; fixed: Record<string, string | number | boolean>; text: string[] | null; title: string[] | null; link: string[] | null }
interface Base { id: string; name: string; url: string; sandbox: boolean; library_ids: string[]; sign_in: 'oauth' | 'token'; signed_in: boolean; client_id: string | null; issuer: string | null; access: string | null }
export interface ServerRow extends Base { tools: { on: number; changed: number; total: number }; jobs: string[] }
export interface Server extends Base { redirect_uri: string; job: Job | null; job_problem: string | null; tools: Tool[]; skipped?: number }
export interface Known { servers: { id: string; label: string; url: string; needsClient?: boolean; sandbox: boolean }[]; redirect_uri: string }
export const SIGN_IN: Record<string, [string, 'go' | 'stop' | 'plain']> = { done: ['Signed in. Now choose which tools Galley may use.', 'go'], cancelled: ['Sign-in was cancelled. Nothing changed.', 'plain'], expired: ['That sign-in took too long, was used already or started in another browser. Start again.', 'stop'], failed: ['The service did not complete the sign-in. Start again, or check the client ID.', 'stop'] };
