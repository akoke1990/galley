import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

let bundle: Promise<string> | undefined;
/**
 * Microsoft's sign-in library, for nested app authentication. Classic Outlook on Windows loads one file, runs it without a
 * page, and in older builds knows nothing newer than ECMAScript 2016, so the library is packed to fit. Done once per start.
 */
export const signInLibrary = (): Promise<string> => (bundle ??= build({ stdin: { contents: "import { createNestablePublicClientApplication as create } from '@azure/msal-browser';\nglobalThis.galleySignIn = create;", resolveDir: dirname(fileURLToPath(import.meta.url)) }, bundle: true, minify: true, format: 'iife', target: 'es2016', platform: 'browser', legalComments: 'inline', write: false }).then((r) => r.outputFiles[0]!.text, (e: unknown) => { bundle = undefined; throw e; }));

/** How long a message may wait. Outlook would allow minutes, but nobody should start writing above a signature that is still on its way. */
const ALL_MS = 8000, NESTED_MS = 3000;
/**
 * Runs in Outlook each time someone starts a message, a reply or a forward. The handler comes first and is plain enough for
 * every client; the library follows in a `try`, so if it cannot even load, the older sign-in still works. Whatever goes
 * wrong, the person can keep writing: event.completed() is always called, once, and Outlook's own signature is switched off
 * only when Galley's has arrived.
 */
export const outlookScript = (c: { /** This company's own address, so its people can only ever be answered from its own records. */ address: string; clientId: string; directoryId: string; host: string }, library: string): string => `/* Galley: adds the approved signature to a message. */
var galleyApp;
function galleyNested() {
  return new Promise(function (ok, no) {
    if (typeof galleySignIn !== 'function' || !Office.context.requirements || !Office.context.requirements.isSetSupported('NestedAppAuth', '1.1')) { no(new Error('Not available')); return; }
    setTimeout(function () { no(new Error('Too slow')); }, ${NESTED_MS});
    galleyApp = galleyApp || galleySignIn({ auth: { clientId: ${JSON.stringify(c.clientId)}, authority: ${JSON.stringify(`https://login.microsoftonline.com/${c.directoryId}`)} } });
    galleyApp.then(function (app) { return app.acquireTokenSilent({ scopes: [${JSON.stringify(`api://${c.host}/${c.clientId}/access_as_user`)}] }); }).then(function (r) { ok(r.accessToken); }).catch(function (e) { galleyApp = undefined; no(e); });
  });
}
function galleyToken() {
  return galleyNested().catch(function () { return OfficeRuntime.auth.getAccessToken({ allowSignInPrompt: false, allowConsentPrompt: false }); });
}
function galleyClient() {
  try { return encodeURIComponent(String(Office.context.mailbox.diagnostics.hostName) + '/' + String(Office.context.diagnostics.platform)); } catch (e) { return ''; }
}
function onNewMessage(event) {
  var over = false, timer;
  function done() { if (!over) { over = true; clearTimeout(timer); event.completed(); } }
  timer = setTimeout(done, ${ALL_MS});
  try {
    var item = Office.context.mailbox.item;
    if (!item.body.setSignatureAsync) { done(); return; }
    galleyToken().then(function (token) {
      if (over) return null;
      return fetch(${JSON.stringify(`${c.address}/signature?with=`)} + galleyClient(), { headers: { Authorization: 'Bearer ' + token } });
    }).then(function (answer) { return answer && answer.status === 200 ? answer.json() : null; }).then(function (signature) {
      if (over || !signature) { done(); return; }
      item.body.getTypeAsync(function (type) {
        if (over) return;
        var html = type.status === 'succeeded' && type.value === Office.CoercionType.Html;
        function put() { if (!over) item.body.setSignatureAsync(html ? signature.html : signature.text, { coercionType: html ? Office.CoercionType.Html : Office.CoercionType.Text }, done); }
        if (item.disableClientSignatureAsync) item.disableClientSignatureAsync(put); else put();
      });
    }).catch(done);
  } catch (e) { done(); }
}
if (typeof Office !== 'undefined' && Office.actions) Office.actions.associate('onNewMessage', onNewMessage);
try {
${library}
} catch (e) { /* The older sign-in is used instead. */ }
`;

/** Outlook's own names for its clients, in the words people use. Anything else is shown as Outlook. */
export function clientName(raw: string): string {
  const [host = '', platform = ''] = raw.split('/');
  if (host === 'newOutlookWindows') return 'New Outlook on Windows'; if (/ios/i.test(host + platform)) return 'Outlook on iPhone or iPad'; if (/android/i.test(host + platform)) return 'Outlook on Android';
  if (host === 'OutlookWebApp' || platform === 'OfficeOnline') return 'Outlook on the web'; if (platform === 'Mac') return 'Outlook on Mac'; if (platform === 'PC') return 'Classic Outlook on Windows';
  return 'Outlook';
}
