import { describe, expect, it } from 'vitest';
import { createRelayServer, describeMail, stampMimeMessage, stampMimeSignature } from '../src/index.js';

const SIG = {
  html: '<table role="presentation"><tr><td><strong>Amara Osei</strong><br>Acme Global Financial</td></tr></table>',
  text: 'Amara Osei\nAcme Global Financial',
};

describe('stampMimeSignature (RFC 2822 MIME stamper)', () => {
  it('stamps a plain-text email, preserves headers & CRLF, and is idempotent', () => {
    const raw = [
      'From: Amara Osei <amara.osei@acme.example>',
      'To: Client <client@other.example>',
      'Subject: Portfolio update',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Hello,',
      'Here is your quarterly summary.',
      '',
    ].join('\r\n');

    const first = stampMimeSignature(raw, SIG);
    expect(first.stamped).toBe(true);
    expect(first.mime).toContain('Subject: Portfolio update\r\n');
    expect(first.mime).toContain('Here is your quarterly summary.\r\n\r\n-- \r\nAmara Osei\r\nAcme Global Financial\r\n');

    // Re-relaying the stamped email must NOT double-stamp.
    const second = stampMimeSignature(first.mime, SIG);
    expect(second).toEqual({ mime: first.mime, stamped: false, reason: 'already_stamped' });
  });

  it('stamps an HTML email before </body> with data-galley-sig marker and is idempotent', () => {
    const raw = [
      'From: amara@acme.example',
      'To: client@other.example',
      'Subject: Welcome',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<html><body><p>Hello world</p></body></html>',
    ].join('\r\n');

    const first = stampMimeSignature(raw, SIG);
    expect(first.stamped).toBe(true);
    expect(first.mime).toMatch(/<p>Hello world<\/p>\r\n<br><div data-galley-sig="1"><table[\s\S]*?<\/table><\/div>\r\n<\/body><\/html>/);

    const second = stampMimeSignature(first.mime, SIG);
    expect(second).toEqual({ mime: first.mime, stamped: false, reason: 'already_stamped' });
  });

  it('stamps HTML fragment without </body> by appending cleanly and supports LF line endings', () => {
    const raw = [
      'From: a@acme.example',
      'Content-Type: text/html',
      '',
      '<p>Quick note</p>',
    ].join('\n');

    const res = stampMimeSignature(raw, SIG);
    expect(res.stamped).toBe(true);
    expect(res.mime).toContain('<p>Quick note</p>\n<br><div data-galley-sig="1">');
    expect(res.mime).not.toContain('\r\n');
  });

  it('stamps both parts of multipart/alternative while preserving boundaries, preamble, and epilogue', () => {
    const raw = [
      'From: amara@acme.example',
      'To: client@other.example',
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="=_alt_001"',
      '',
      'This is a multi-part message in MIME format.',
      '--=_alt_001',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Hello from Acme.',
      '--=_alt_001',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<html><body><p>Hello from Acme.</p></body></html>',
      '--=_alt_001--',
      'Trailing epilogue.',
    ].join('\r\n');

    const first = stampMimeSignature(raw, SIG);
    expect(first.stamped).toBe(true);
    expect(first.mime).toContain('This is a multi-part message in MIME format.\r\n--=_alt_001\r\n');
    expect(first.mime).toContain('-- \r\nAmara Osei\r\nAcme Global Financial');
    expect(first.mime).toContain('<div data-galley-sig="1">');
    expect(first.mime).toContain('--=_alt_001--\r\nTrailing epilogue.');

    const second = stampMimeSignature(first.mime, SIG);
    expect(second).toEqual({ mime: first.mime, stamped: false, reason: 'already_stamped' });
  });

  it('stamps multipart/mixed with nested multipart/alternative and leaves attachments byte-for-byte intact', () => {
    const pdfPayload = 'JVBERi0xLjcgVEVTVF9QREZfQllURVM=';
    const raw = [
      'From: amara@acme.example',
      'To: client@other.example',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="mix-boundary-99"',
      '',
      '--mix-boundary-99',
      'Content-Type: multipart/alternative;',
      '  boundary="alt-inner-77"',
      '',
      '--alt-inner-77',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'See attached report.',
      '--alt-inner-77',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<html><body><p>See attached report.</p></body></html>',
      '--alt-inner-77--',
      '--mix-boundary-99',
      'Content-Type: application/pdf; name="report.pdf"',
      'Content-Disposition: attachment; filename="report.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      pdfPayload,
      '--mix-boundary-99--',
      '',
    ].join('\r\n');

    const first = stampMimeSignature(raw, SIG);
    expect(first.stamped).toBe(true);
    expect(first.mime).toContain('Amara Osei\r\nAcme Global Financial');
    expect(first.mime).toContain('<div data-galley-sig="1">');
    // Attachment headers and base64 payload preserved untouched.
    expect(first.mime).toContain(`Content-Disposition: attachment; filename="report.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${pdfPayload}\r\n--mix-boundary-99--`);

    const second = stampMimeSignature(first.mime, SIG);
    expect(second).toEqual({ mime: first.mime, stamped: false, reason: 'already_stamped' });
  });

  it('handles quoted-printable and base64 Content-Transfer-Encoding and stays idempotent', () => {
    const html = '<html><body><p>Caf\u00e9 briefing = 100%</p></body></html>';
    const b64Raw = [
      'From: amara@acme.example',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(html, 'utf8').toString('base64'),
    ].join('\r\n');

    const b64Stamped = stampMimeSignature(b64Raw, SIG);
    expect(b64Stamped.stamped).toBe(true);
    const decodedB64 = Buffer.from(b64Stamped.mime.split('\r\n\r\n')[1]!.replace(/\s+/g, ''), 'base64').toString('utf8');
    expect(decodedB64).toContain('Caf\u00e9 briefing = 100%');
    expect(decodedB64).toContain('data-galley-sig="1"');
    expect(stampMimeSignature(b64Stamped.mime, SIG)).toMatchObject({ stamped: false, reason: 'already_stamped' });

    const qpRaw = [
      'From: amara@acme.example',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      '<html><body><p>Caf=C3=A9 briefing =3D 100% \uD83C\uDF89</p></body></html>',
    ].join('\r\n');

    const qpStamped = stampMimeSignature(qpRaw, SIG);
    expect(qpStamped.stamped).toBe(true);
    expect(qpStamped.mime).toContain('data-galley-sig=3D"1"');
    expect(qpStamped.mime).toContain('<p>Caf=C3=A9 briefing =3D 100% \uD83C\uDF89</p>');
    expect(stampMimeSignature(qpStamped.mime, SIG)).toMatchObject({ stamped: false, reason: 'already_stamped' });
  });

  it('stamps bare RFC 2822 emails with no explicit Content-Type header (defaults to text/plain)', () => {
    const bare = 'From: amara@acme.example\r\nTo: bob@other.example\r\nSubject: Hi\r\n\r\nQuick check-in.';
    const res = stampMimeSignature(bare, SIG);
    expect(res.stamped).toBe(true);
    expect(res.mime).toContain('Quick check-in.\r\n\r\n-- \r\nAmara Osei\r\nAcme Global Financial\r\n');
    expect(stampMimeSignature(res.mime, SIG)).toMatchObject({ stamped: false, reason: 'already_stamped' });
  });

  it('detects existing marker in forwarded HTML mail and supports custom markers', () => {
    const forwarded = [
      'From: colin@acme.example',
      'Subject: Fwd: Portfolio update',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<html><body><p>FYI</p><blockquote><div data-galley-sig="1">Old sig</div></blockquote></body></html>',
    ].join('\r\n');
    expect(stampMimeSignature(forwarded, SIG)).toEqual({ mime: forwarded, stamped: false, reason: 'already_stamped' });

    const custom = stampMimeSignature(
      'Content-Type: text/html\r\n\r\n<html><body><p>Hi</p></body></html>',
      { ...SIG, marker: 'data-acme-sig' },
    );
    expect(custom.stamped).toBe(true);
    expect(custom.mime).toContain('<div data-acme-sig="1">');
    expect(stampMimeSignature(custom.mime, { ...SIG, marker: 'data-acme-sig' })).toMatchObject({ stamped: false, reason: 'already_stamped' });
  });

  it('never modifies multipart/signed or invalid MIME payloads', () => {
    const signed = [
      'From: amara@acme.example',
      'Content-Type: multipart/signed; boundary="sig-1"; protocol="application/pkcs7-signature"',
      '',
      '--sig-1',
      'Content-Type: text/plain',
      '',
      'Signed body',
      '--sig-1--',
    ].join('\r\n');
    expect(stampMimeSignature(signed, SIG)).toEqual({ mime: signed, stamped: false, reason: 'signed_or_encrypted' });
    expect(stampMimeSignature('Not a MIME message at all', SIG)).toEqual({ mime: 'Not a MIME message at all', stamped: false, reason: 'invalid_mime' });
  });
});

/** Letters with accents in the signature, so that every charset has to cope with them. */
const FULL = { html: '<table role="presentation"><tr><td><strong>Zo\u00eb Sant\u2019Ana</strong><br>Senior Adviser</td></tr><tr><td>+1 617 555 0101</td></tr><tr><td>Investing involves risk \u2014 including loss of principal.</td></tr></table>', text: 'Zo\u00eb Sant\u2019Ana\nSenior Adviser\n+1 617 555 0101\nInvesting involves risk \u2014 including loss of principal.' };
const bytes = (...x: (string | Buffer)[]) => Buffer.concat(x.map((y) => (typeof y === 'string' ? Buffer.from(y, 'utf8') : y)));
const mail = (head: string[], body: string) => ['From: zoe@acme.example', 'To: client@other.example', 'MIME-Version: 1.0', ...head, '', body].join('\r\n');
/** What a receiver reads in a message with one text. */
const reading = (raw: Buffer) => {
  const s = raw.toString('latin1'), i = s.indexOf('\r\n\r\n'), head = s.slice(0, i), charset = /charset="?([^"\r\n;]+)/i.exec(head)?.[1] ?? 'us-ascii', how = /transfer-encoding: (\S+)/i.exec(head)?.[1]?.toLowerCase(), body = s.slice(i + 4);
  const plain = how === 'base64' ? Buffer.from(body, 'base64') : Buffer.from(how === 'quoted-printable' ? body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) : body, 'latin1');
  return { head, body, text: new TextDecoder(charset, { fatal: true }).decode(plain) };
};
const count = (s: string, x: string) => s.split(x).length - 1;

describe('a real message comes out whole', () => {
  it('in an old charset, whatever it is packed in', () => {
    const said = '\u00ff Gr\u00fc\u00dfe aus K\u00f6ln. Der Preis: 5 \u20ac \u2013 bis morgen!', cp1252 = Buffer.from([...said].map((c) => ({ '\u20ac': 0x80, '\u2013': 0x96 } as Record<string, number>)[c] ?? c.charCodeAt(0)));
    const qp = [...cp1252].map((b) => (b > 126 || b === 61 ? `=${b.toString(16).toUpperCase()}` : String.fromCharCode(b))).join('');
    for (const type of ['plain', 'html']) for (const [how, body] of [['8bit', cp1252], ['quoted-printable', Buffer.from(qp)], ['base64', Buffer.from(cp1252.toString('base64'))]] as const) {
      const r = stampMimeMessage(bytes(mail([`Content-Type: text/${type}; charset="windows-1252"; format=fixed`, `Content-Transfer-Encoding: ${how}`], ''), body), FULL), got = reading(r.mime);
      expect(r.stamped, `${type} ${how}`).toBe(true); expect(got.text, `${type} ${how}`).toContain(said); expect(got.head).toContain('format=fixed');
      if (type === 'plain') expect(got.text).toContain(FULL.text.replace(/\n/g, '\r\n')); else expect(got.text).toContain('Zo&#235; Sant&#8217;Ana');
      expect(got.body.split('\r\n').every((l) => l.length <= 998)).toBe(true); expect(stampMimeMessage(r.mime, FULL)).toMatchObject({ stamped: false, reason: 'already_stamped' });
    }
  });
  it('with a signature that plain ASCII can’t hold', () => {
    const r = stampMimeSignature(mail([], 'All good = done.'), FULL), got = reading(Buffer.from(r.mime));
    expect(got.head).toMatch(/Content-Type: text\/plain; charset=utf-8/); expect(got.head).toMatch(/Content-Transfer-Encoding: quoted-printable/); expect(r.mime).toMatch(/^\p{ASCII}*$/u);
    expect(got.text).toBe(`All good = done.\r\n\r\n-- \r\n${FULL.text.replace(/\n/g, '\r\n')}\r\n`);
  });
  it('with files, odd boundaries and parts nobody expected', () => {
    // A picture is bytes that are no text in any charset, and one boundary is the start of the other.
    const picture = Buffer.from(Array.from({ length: 700 }, (_, i) => (i * 37 + 11) % 256).filter((b) => b !== 10 && b !== 13));
    const raw = bytes(mail(['Content-Type: multipart/mixed; boundary="b"'], ''), '--b  \r\nContent-Type: multipart/alternative; boundary=b2\r\n\r\n--b2\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\nVoil\u00e0 \r\n--b2\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Voil\u00e0</p>\r\n--b2--\r\n\r\n--b\r\nContent-Type: image/png; name="a.png"\r\nContent-Transfer-Encoding: binary\r\n\r\n', picture, '\r\n--b\r\nContent-Type: text/plain; charset=utf-8; name="notes.txt"\r\nContent-Disposition: attachment; filename="notes.txt"\r\n\r\n--b\r\nContent-Type: message/rfc822\r\n\r\nSubject: Old\r\n\r\nOld text\r\n--b--\r\n');
    const r = stampMimeMessage(raw, FULL), out = r.mime.toString('latin1'); expect(r.stamped).toBe(true);
    // Take out what was added, and the original is back, to the byte.
    const added = ['X-Galley-Signature: added\r\n', `\r\n\r\n-- \r\n${Buffer.from(FULL.text.replace(/\n/g, '\r\n')).toString('latin1')}`, /\r\n<br><div data-galley-sig="1">[^\r]*<\/div>\r\n/.exec(out)![0]];
    expect(added.reduce((s, x) => { expect(count(s, x)).toBe(1); return s.replace(x, () => ''); }, out)).toBe(raw.toString('latin1'));
  });
  it('when its text is empty, and the photo is the message', () => {
    const r = stampMimeSignature(mail(['Content-Type: multipart/mixed; boundary=x'], '--x\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n--x\r\nContent-Type: image/jpeg; name=a.jpg\r\nContent-Transfer-Encoding: base64\r\n\r\n/9j/\r\n--x--\r\n'), SIG);
    expect(r.mime).toMatch(/Content-Type: text\/plain; charset=utf-8\r\n\r\n\r\n\r\n-- \r\nAmara Osei\r\nAcme Global Financial\r\n\r\n--x\r\n/);
  });
  it('untouched when a change could break it, with the reason', () => {
    const why = (head: string[], body = 'Hello') => { const raw = mail(head, body), r = stampMimeSignature(raw, FULL); expect(r.mime).toBe(raw); return r.stamped ? 'stamped' : r.reason; };
    expect(why(['DKIM-Signature: v=1; a=rsa-sha256; d=acme.example'])).toBe('dkim_signed'); expect(why(['Auto-Submitted: auto-replied'])).toBe('automatic'); expect(why(['Content-Type: application/x-pkcs7-mime; smime-type=enveloped-data'], 'MIIB')).toBe('signed_or_encrypted');
    expect(why([], '-----BEGIN PGP SIGNED MESSAGE-----\r\nHash: SHA256\r\n\r\nHello')).toBe('signed_or_encrypted'); expect(why(['Content-Type: text/plain; charset=utf-16'], 'H\0i\0')).toBe('unsupported_charset');
    expect(why(['Content-Type: multipart/alternative; boundary=c'], '--c\r\n\r\nHello\r\n--c\r\nContent-Type: text/calendar; method=REQUEST\r\n\r\nBEGIN:VCALENDAR\r\n--c--')).toBe('calendar');
    expect(why(['Content-Type: multipart/mixed; boundary=c'], '--c\r\n\r\nCut off on the w')).toBe('malformed_multipart'); expect(why(['Content-Type: text/plain', 'Content-Type: text/html'])).toBe('malformed'); expect(why(['Content-Transfer-Encoding: x-uuencode'])).toBe('unsupported_encoding');
    // Held as text, a message that isn't in UTF-8 has already lost what its letters were.
    expect(why(['Content-Type: text/plain; charset=iso-8859-1'], 'Caf\u00e9')).toBe('unclear_charset');
    // One version of the text can't be signed, so neither is.
    expect(why(['Content-Type: multipart/alternative; boundary=c'], '--c\r\n\r\nHello\r\n--c\r\nContent-Type: text/html; charset=utf-7\r\n\r\n<p>Hello</p>\r\n--c--')).toBe('unsupported_charset');
    expect(stampMimeSignature(mail(['DKIM-Signature: v=1; d=acme.example'], 'Hello'), FULL, { resigned: true }).stamped).toBe(true);
  });
});

describe('the signature stands where people look for it', () => {
  const html = (body: string) => { const r = stampMimeSignature(mail(['Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: 8bit'], body), SIG); return r.stamped ? r.mime.slice(r.mime.indexOf('\r\n\r\n') + 4).replace(/\r\n<br><div data-galley-sig="1">.*?<\/div>(<br>)?\r\n/s, '[SIGNATURE]') : r.reason; };
  const text = (body: string, type = 'text/plain; charset=utf-8') => { const r = stampMimeSignature(mail([`Content-Type: ${type}`, 'Content-Transfer-Encoding: 8bit'], body), SIG); return r.stamped ? r.mime.slice(r.mime.indexOf('\r\n\r\n') + 4).replace('Amara Osei\r\nAcme Global Financial', '[SIGNATURE]') : r.reason; };

  it('above the thread, as each mail app marks it', () => {
    expect(html('<div dir="auto">Yes.</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Tue, Dec 1, 2026, Dana wrote:<br></div><blockquote class="gmail_quote"><div>Old</div></blockquote></div>')).toBe('<div dir="auto">Yes.</div><br>[SIGNATURE]<div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Tue, Dec 1, 2026, Dana wrote:<br></div><blockquote class="gmail_quote"><div>Old</div></blockquote></div>');
    expect(html('<html><body dir="auto">Yes.<div dir="ltr">Sent from my iPhone</div><div dir="ltr"><br><blockquote type="cite">On Dec 1, 2026, at 10:04, Dana wrote:<br><br></blockquote></div><blockquote type="cite"><div>Old</div></blockquote></body></html>')).toBe('<html><body dir="auto">Yes.<div dir="ltr">Sent from my iPhone</div><div dir="ltr"><br>[SIGNATURE]<blockquote type="cite">On Dec 1, 2026, at 10:04, Dana wrote:<br><br></blockquote></div><blockquote type="cite"><div>Old</div></blockquote></body></html>');
    expect(html('<html><body><div>Yes.</div><div id="ms-outlook-mobile-signature">Get Outlook</div><hr style="width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><b>From:</b> Dana</div><div>Old</div></body></html>')).toBe('<html><body><div>Yes.</div><div id="ms-outlook-mobile-signature">Get Outlook</div>[SIGNATURE]<hr style="width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><b>From:</b> Dana</div><div>Old</div></body></html>');
    expect(html('<div>Yes.</div><div>-------- Original message --------</div><div>From: Dana</div><div>Old</div>')).toBe('<div>Yes.</div>[SIGNATURE]<div>-------- Original message --------</div><div>From: Dana</div><div>Old</div>');
    // Thunderbird and older Apple Mail put the line that introduces the quote in front of it.
    expect(html('<p>Ja.</p><div>Am 01.12.2026 um 10:04 schrieb <a href="mailto:d@o.example">Dana</a>:</div><br><blockquote type="cite">Alt</blockquote>')).toBe('<p>Ja.</p>[SIGNATURE]<div>Am 01.12.2026 um 10:04 schrieb <a href="mailto:d@o.example">Dana</a>:</div><br><blockquote type="cite">Alt</blockquote>');
    expect(html('Yes.<br><br>On Dec 1, 2026 Dana wrote:<br><blockquote type="cite">Old</blockquote>')).toBe('Yes.<br><br>[SIGNATURE]On Dec 1, 2026 Dana wrote:<br><blockquote type="cite">Old</blockquote>');
  });
  it('below what they wrote between the lines', () => {
    expect(html('<blockquote type="cite">Lunch?</blockquote><p>Yes.</p><blockquote type="cite">Monday?</blockquote><p>No.</p>')).toBe('<blockquote type="cite">Lunch?</blockquote><p>Yes.</p><blockquote type="cite">Monday?</blockquote><p>No.</p>[SIGNATURE]');
    expect(html('<blockquote type="cite">Lunch?</blockquote><p>Yes.</p><blockquote type="cite">Old signature</blockquote><div>&nbsp;</div>')).toBe('<blockquote type="cite">Lunch?</blockquote><p>Yes.</p>[SIGNATURE]<blockquote type="cite">Old signature</blockquote><div>&nbsp;</div>');
    expect(text('> Lunch?\r\nYes.\r\n> Monday?\r\nNo.\r\n')).toBe('> Lunch?\r\nYes.\r\n> Monday?\r\nNo.\r\n\r\n-- \r\n[SIGNATURE]\r\n');
  });
  it('in plain text too, where "-- " would cut the thread off', () => {
    expect(text('Yes.\r\n\r\nOn Tue, Dec 1, 2026 at 10:04 AM Dana Whitfield <dana@other.example>\r\nwrote:\r\n\r\n> Old\r\n>\r\n> Older\r\n')).toBe('Yes.\r\n\r\n[SIGNATURE]\r\n\r\nOn Tue, Dec 1, 2026 at 10:04 AM Dana Whitfield <dana@other.example>\r\nwrote:\r\n\r\n> Old\r\n>\r\n> Older\r\n');
    expect(text('Yes.\r\n\r\n________________________________\r\nFrom: Dana <dana@other.example>\r\n\r\nOld\r\n')).toBe('Yes.\r\n\r\n[SIGNATURE]\r\n\r\n________________________________\r\nFrom: Dana <dana@other.example>\r\n\r\nOld\r\n');
    expect(text('Agenda\r\n---- Lunch ----\r\nPizza\r\n')).toBe('Agenda\r\n---- Lunch ----\r\nPizza\r\n\r\n-- \r\n[SIGNATURE]\r\n');
  });
  it('once: not again when Gmail or Outlook added it, but under a new answer when only the thread has it', () => {
    const inGmail = '<div dir="ltr">Hi<br><div class="gmail_signature"><table><tbody><tr><td><b>Amara Osei</b><br>Acme Global&nbsp;Financial</td></tr></tbody></table></div></div>', old = `<div class="gmail_quote">${inGmail}</div>`;
    expect(html(inGmail)).toBe('already_stamped'); expect(html(`<div>Thanks!</div>${old}`)).toBe(`<div>Thanks!</div>[SIGNATURE]${old}`); expect(html('<p>Regards, Amara Osei</p>')).toBe('<p>Regards, Amara Osei</p>[SIGNATURE]');
    expect(text('Hi\r\n\r\n*Amara Osei*\r\nAcme Global Financial\r\n')).toBe('already_stamped'); expect(text('Thanks!\r\n\r\nOn Dec 1, 2026 Dana wrote:\r\n> Amara Osei\r\n> Acme Global Financial\r\n')).toContain('Thanks!\r\n\r\n[SIGNATURE]\r\n\r\nOn Dec 1');
  });
  it('after the second half of a text that Apple Mail cut in two around a file', () => {
    const r = stampMimeSignature(mail(['Content-Type: multipart/mixed; boundary=x'], '--x\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>See this:</p>\r\n--x\r\nContent-Type: application/pdf; name=a.pdf\r\nContent-Disposition: inline; filename=a.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBE\r\n--x\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Thanks</p>\r\n--x--\r\n'), SIG);
    expect(count(r.mime, 'data-galley-sig')).toBe(1); expect(r.mime.indexOf('data-galley-sig')).toBeGreaterThan(r.mime.indexOf('<p>Thanks</p>'));
  });
  it('knows an answer from a new message', () => {
    expect(describeMail('From: "Osei, Amara" <Amara@Acme.example>\r\nIn-Reply-To:\r\n <1@x>\r\n\r\nHi')).toEqual({ from: 'amara@acme.example', reply: true }); expect(describeMail(mail([], 'References: none'))).toEqual({ from: 'zoe@acme.example', reply: false });
    // Two senders, so nobody's signature.
    expect(describeMail('From: a@acme.example\r\nFrom: b@acme.example\r\n\r\nHi')).toEqual({ reply: false });
  });
});

it('stays quick with a thread somebody made to be slow', () => {
  for (const bad of ['<div ', '<a "', "<a '\">", '<!--', '<div class="gmail_quote">', '<blockquote type="cite">On 2026:', '&#', '<style>', '= \t', '>\r\n', '-----'])
    for (const type of ['html', 'plain']) for (const how of ['7bit', 'quoted-printable']) { const t0 = performance.now(); stampMimeSignature(mail([`Content-Type: text/${type}`, `Content-Transfer-Encoding: ${how}`], bad.repeat(400_000 / bad.length)), SIG); expect(performance.now() - t0, `${JSON.stringify(bad)} ${type} ${how}`).toBeLessThan(1500); }
});

describe('the relay', () => {
  const version = (x: string) => ({ html: `<p>${x}<br>Acme Global Financial</p>`, text: `${x}\nAcme Global Financial` });
  const relay = createRelayServer({ secret: 'relay-secret', resolveSignature: async (_, { mode }) => ({ ...version(`Zoe, ${mode}`), internal: { domains: ['acme.example'], ...version(`Zoe, ${mode}, to colleagues`) } }) });
  const send = (payload: string | Buffer | object, headers: Record<string, string> = {}) => relay.app.inject({ method: 'POST', url: '/stamp', headers: { authorization: 'Bearer relay-secret', 'content-type': typeof payload === 'string' || Buffer.isBuffer(payload) ? 'message/rfc822' : 'application/json', ...headers }, payload });

  it('hands back the bytes it was given, in any charset', async () => {
    const said = Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80]), raw = bytes(mail(['Content-Type: text/plain; charset=windows-1252', 'Content-Transfer-Encoding: 8bit'], ''), said), r = await send(raw);
    expect([r.statusCode, r.headers['x-galley-stamped'], r.headers['content-type']]).toEqual([200, 'true', 'message/rfc822']); expect(r.rawPayload.includes(said)).toBe(true); expect(r.rawPayload.toString('latin1')).toContain('Zoe, full\r\n');
    const signed = bytes(mail(['Content-Type: multipart/signed; boundary=x'], '--x\r\n\r\n'), said, '\r\n--x--'), left = await send(signed); expect(left.headers['x-galley-reason']).toBe('signed_or_encrypted'); expect(left.rawPayload.equals(signed)).toBe(true);
  });
  it('gives answers the short version, and colleagues theirs only when everyone is one', async () => {
    const to = async (recipients: string[] | undefined, head: string[] = []) => (await send({ rawMime: mail(head, 'Hi'), ...(recipients ? { recipients } : {}) })).json().mime as string;
    expect(await to(undefined, ['References: <1@x>'])).toContain('Zoe, compact\r\n'); expect(await to(['Leo <leo@acme.example>', 'mia@ACME.example'])).toContain('Zoe, full, to colleagues');
    for (const all of [undefined, [], ['leo@acme.example', 'x@other.example'], ['leo@acme.example.evil.example'], ['"leo@acme.example" <x@other.example>'], ['x@other.example@acme.example', 'nobody']]) expect(await to(all), String(all)).toContain('Zoe, full\r\n');
  });
  it('says why messages went on without a signature', async () => {
    await send(mail(['Auto-Submitted: auto-replied'], 'Away')); await send('Subject: Hi\r\n\r\nNobody sent this');
    expect((await relay.app.inject({ url: '/health' })).json().reasons).toEqual({ signed_or_encrypted: 1, automatic: 1, missing_sender: 1 });
  });
});
