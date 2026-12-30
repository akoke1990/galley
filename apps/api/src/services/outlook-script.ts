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
 * Runs in Outlook when someone starts a message, a reply or a forward, picks another From address, or changes who it goes to.
 * Strict ES2016: classic Outlook on Windows loads this file without a page and rejects newer syntax.
 * Whatever goes wrong, the person can keep writing: event.completed() is always called once, and Outlook's own signature is
 * switched off only when Galley's has arrived.
 *
 * The answer can hold a second version for mail that stays inside the company. It leaves things out, so it is used only
 * when Outlook has named every recipient and each one is a person at one of the approved domains. Not knowing means outside.
 */
export const outlookScript = (c: { /** This company's own address, so its people can only ever be answered from its own records. */ address: string; clientId: string; directoryId: string; host: string }, library: string): string => `/* Galley: adds the approved signature to a message. */
var galleyApp;
function galleyNested() {
  return new Promise(function (ok, no) {
    if (typeof galleySignIn !== 'function' || !galleyHas('NestedAppAuth', '1.1')) { no(new Error('Not available')); return; }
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
function galleyHas(set, version) { return !!Office.context.requirements && Office.context.requirements.isSetSupported(set, version); }
/* Outlook answers through callbacks. A question it cannot answer is a rejection, so each caller decides what not knowing means. */
function galleyAsk(on, method) {
  var more = Array.prototype.slice.call(arguments, 2);
  return new Promise(function (ok, no) {
    if (!on || typeof on[method] !== 'function') { no(new Error(method)); return; }
    on[method].apply(on, more.concat(function (r) { if (r && r.status && r.status !== 'succeeded') no(new Error(method)); else ok(r ? r.value : undefined); }));
  });
}
/* Whether everyone on To, Cc and Bcc is a person inside the company. A group can have members outside it. */
function galleyInside(item, domains) {
  return Promise.all(['to', 'cc', 'bcc'].map(function (k) { return galleyAsk(item[k], 'getAsync'); })).then(function (lists) {
    var all = [].concat(lists[0], lists[1], lists[2]);
    return all.length > 0 && all.every(function (r) {
      var address = String(r.emailAddress || '').toLowerCase(), at = address.lastIndexOf('@');
      return (r.recipientType === 'user' || r.recipientType === 'externalUser') && at > 0 && domains.indexOf(address.slice(at + 1)) >= 0;
    });
  }).catch(function () { return false; });
}
/* Kept with the message itself, so a change of recipients needs no second visit to Galley. False when it could not be kept. */
function galleyKeep(item, answer) {
  if (!galleyHas('Mailbox', '1.11')) return Promise.resolve(false);
  return galleyAsk(item.sessionData, 'setAsync', 'galley', answer.internal ? JSON.stringify(answer) : '').then(function () { return !!answer.internal; }, function () {
    return galleyAsk(item.sessionData, 'removeAsync', 'galley').then(function () { return false; }, function () { return false; });
  });
}
function galleyNote(item, kept, what) { return kept ? galleyAsk(item.sessionData, 'setAsync', 'galleyUsed', what).catch(function () { return null; }) : Promise.resolve(null); }
/* Recipients can change while a signature is on its way in, so they are read again after each one until the two agree. */
function galleyPut(item, answer, kept, used, live) {
  var tries = 0;
  function step() {
    return (kept && tries < 5 ? galleyInside(item, answer.internal.domains) : Promise.resolve(false)).then(function (inside) {
      var want = inside ? 'inside' : 'all', s = inside ? answer.internal : answer;
      if (want === used) return null;
      tries += 1;
      return galleyNote(item, kept, '').then(function () { return galleyAsk(item.body, 'getTypeAsync'); }).catch(function () { return ''; }).then(function (type) {
        var html = type === Office.CoercionType.Html; live();
        return galleyAsk(item.body, 'setSignatureAsync', html ? s.html : s.text, { coercionType: html ? Office.CoercionType.Html : Office.CoercionType.Text });
      }).then(function () { used = want; return galleyNote(item, kept, want); }).then(step);
    });
  }
  return step();
}
function galleyRun(event, work) {
  var over = false, timer;
  function done() { if (!over) { over = true; clearTimeout(timer); event.completed(); } }
  function live() { if (over) throw new Error('Too late'); }
  timer = setTimeout(done, ${ALL_MS});
  try {
    var item = Office.context.mailbox.item;
    if (!item || !item.body || !item.body.setSignatureAsync) { done(); return; }
    work(item, live).then(done, done);
  } catch (e) { done(); }
}
function galleyFresh(event) {
  galleyRun(event, function (item, live) {
    var reply = galleyAsk(item, 'getComposeTypeAsync').then(function (v) { return !!v && (v.composeType === 'reply' || v.composeType === 'forward'); }).catch(function () { return false; });
    var from = galleyAsk(item.from, 'getAsync').then(function (v) { return v && v.emailAddress ? String(v.emailAddress) : ''; }).catch(function () { return ''; });
    return Promise.all([reply, from, galleyToken()]).then(function (x) {
      live();
      return fetch(${JSON.stringify(`${c.address}/signature?with=`)} + galleyClient() + (x[0] ? '&mode=compact' : '') + (x[1] ? '&from=' + encodeURIComponent(x[1]) : ''), { headers: { Authorization: 'Bearer ' + x[2] } });
    }).then(function (r) { return r.status === 200 ? r.json() : null; }).then(function (answer) {
      if (!answer) return null;
      live();
      return galleyAsk(item, 'disableClientSignatureAsync').catch(function () { return null; }).then(function () { return galleyKeep(item, answer); }).then(function (kept) { return galleyPut(item, answer, kept, '', live); });
    });
  });
}
function onNewMessage(event) { galleyFresh(event); }
function onFromChanged(event) { galleyFresh(event); }
function onRecipientsChanged(event) {
  galleyRun(event, function (item, live) {
    return Promise.all([galleyAsk(item.sessionData, 'getAsync', 'galley'), galleyAsk(item.sessionData, 'getAsync', 'galleyUsed').catch(function () { return ''; })]).then(function (x) {
      var answer = x[0] ? JSON.parse(x[0]) : null;
      return answer && answer.internal ? galleyPut(item, answer, true, x[1], live) : null;
    });
  });
}
if (typeof Office !== 'undefined' && Office.actions) {
  Office.actions.associate('onRecipientsChanged', onRecipientsChanged);
  Office.actions.associate('onFromChanged', onFromChanged);
  Office.actions.associate('onNewMessage', onNewMessage);
}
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
