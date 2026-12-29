import js from '@eslint/js';
import hooks from 'eslint-plugin-react-hooks';
import ts from 'typescript-eslint';
export default ts.config(
  { ignores: ['**/dist/**', '**/.next/**', '**/node_modules/**', 'e2e/results/**', '**/next-env.d.ts', '.turbo/**', '**/.turbo/**'] },
  js.configs.recommended, ...ts.configs.recommended,
  { rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', ignoreRestSiblings: true }], 'no-empty': ['error', { allowEmptyCatch: true }], eqeqeq: 'error' } },
  { files: ['**/*.mjs', '**/*.js', 'packages/figma-plugin/**'], languageOptions: { globals: Object.fromEntries(['process', 'console', 'fetch', 'setTimeout', 'clearTimeout', 'URL', 'URLSearchParams', 'Buffer', 'FormData', 'Blob', 'document', 'window', 'location', 'innerWidth', 'figma', '__html__', 'parent', 'AbortSignal', 'TextEncoder', 'crypto', 'btoa', 'atob'].map((g) => [g, 'readonly'])) } },
  // A reply sent inside a transaction leaves before the change is saved, so the caller can be told "done" too soon, or wrongly.
  { files: ['apps/api/src/**'], rules: { 'no-restricted-syntax': ['error', { selector: "CallExpression[callee.property.name='transaction'] > ArrowFunctionExpression CallExpression[callee.property.name=/^(send|redirect)$/]", message: 'Return the data and reply after the transaction, with .then().' }] } },
  { files: ['apps/web/**/*.{ts,tsx}'], plugins: { 'react-hooks': hooks }, rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' } },
  // These two read JSON from other systems, whose shapes nothing here can promise.
  { files: ['apps/mcp/src/**', 'packages/connectors/src/**'], rules: { '@typescript-eslint/no-explicit-any': 'off' } },
  { files: ['**/test/**', 'e2e/**'], rules: { '@typescript-eslint/no-explicit-any': 'off', 'no-empty-pattern': 'off' } },
);
