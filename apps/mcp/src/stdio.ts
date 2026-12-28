import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { Api, type Session } from './client.js';
import { deviceSession } from './device.js';
import { buildServer } from './tools.js';
// stdout carries the protocol, so anything a library logs must go to stderr.
console.log = console.info = console.debug = console.error;
const apiUrl = (process.env.API_URL ?? 'http://localhost:4710').replace(/\/$/, ''), fixed = process.env.GALLEY_TOKEN;
const session: Session = fixed ? { source: 'environment', token: async () => fixed, rejected: async () => undefined } : deviceSession(apiUrl);
serveStdio(() => buildServer(() => new Api(apiUrl, session)));
console.error(`Galley MCP ready for ${apiUrl}`);
