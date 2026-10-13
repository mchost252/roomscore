/**
 * Structural guard for the messaging UI.
 *
 * Two careless edits today (a `/>` anchor that matched the wrong occurrence, and a
 * single quote closing a template literal) were only caught by luck and by the
 * compiler. This asserts the invariants those mistakes broke, so a bad edit fails
 * loudly here instead of silently removing a StatusBar or swallowing a file.
 *
 * Run: node _verify.mjs
 */
import fs from 'fs';
import ts from 'typescript';

let failures = 0;
const fail = (m) => { console.log('  FAIL ' + m); failures++; };
const pass = (m) => console.log('  ok   ' + m);

// Count JSX tags by name so an accidental deletion is visible as a delta.
function tagCounts(src) {
  const counts = {};
  const re = /<([A-Z][A-Za-z0-9_]*)/g;
  let m;
  while ((m = re.exec(src))) counts[m[1]] = (counts[m[1]] || 0) + 1;
  return counts;
}

function checkParse(rel) {
  const src = fs.readFileSync(rel, 'utf8');
  const sf = ts.createSourceFile(
    rel,
    src,
    ts.ScriptTarget.ESNext,
    true,
    rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const d = sf.parseDiagnostics || [];
  if (d.length) {
    const { line } = sf.getLineAndCharacterOfPosition(d[0].start);
    fail(`${rel} parse error at L${line + 1}: ${ts.flattenDiagnosticMessageText(d[0].messageText, ' ')}`);
    return null;
  }
  pass(`${rel} parses`);
  return src;
}

// A template literal must never be closed by a single quote. This exact bug
// swallowed 550 lines of sqliteService.ts and reported as an error 575 lines later.
function checkQuoteTemplates(rel) {
  const lines = fs.readFileSync(rel, 'utf8').split(/\r?\n/);
  const tail = /^\s*(VALUES|ORDER BY|WHERE|GROUP BY|LIMIT|FROM)\b/;
  let bad = 0;
  lines.forEach((l, i) => {
    const t = l.trimEnd();
    if (tail.test(t) && /'\s*[,;)]?\s*$/.test(t) && !t.includes('`')) {
      fail(`${rel}:${i + 1} SQL template closed with a quote: ${t.trim()}`);
      bad++;
    }
  });
  if (!bad) pass(`${rel} has no quote-closed SQL templates`);
}

const targets = [
  'app/_layout.tsx',
  'app/index.tsx',
  'components/brand/OnboardingScreen.tsx',
  'components/brand/BrandPanel.tsx',
  'app/(onboarding)/name-input.tsx',
  'app/(onboarding)/landing.tsx',
  'app/(onboarding)/ai-intro.tsx',
  'app/(onboarding)/auth-choice.tsx',
  'app/(home)/chat.tsx',
  'app/(home)/room-chat.tsx',
  'app/(home)/messages.tsx',
  'components/messaging/ChatBubble.tsx',
  'components/messaging/MessageActionSheet.tsx',
  'components/messaging/ForwardSheet.tsx',
  'components/messaging/ForwardConfirmation.tsx',
  'components/messaging/RoomRow.tsx',
  'components/messaging/MessageInput.tsx',
  'services/sqliteService.ts',
  'services/messageService.ts',
  'services/roomService.ts',
  'services/forwardService.ts',
];

console.log('STRUCTURAL GUARD\n');

const parsed = {};
for (const t of targets) {
  if (!fs.existsSync(t)) { fail(`${t} is MISSING`); continue; }
  const src = checkParse(t);
  if (src) {
    parsed[t] = { src, tags: tagCounts(src) };
    checkQuoteTemplates(t);
  }
}

// Screens must keep exactly one StatusBar. Losing it is invisible until the
// status bar renders wrong on device, so it is asserted rather than eyeballed.
console.log('\nINVARIANTS');
for (const rel of ['app/(home)/chat.tsx', 'app/(home)/room-chat.tsx']) {
  const n = (parsed[rel]?.src.match(/<StatusBar/g) || []).length;
  if (n === 1) pass(`${rel} has exactly 1 StatusBar`);
  else fail(`${rel} has ${n} StatusBar (expected exactly 1)`);
}

// The DM action sheet must keep all four original actions plus Forward.
const sheet = parsed['components/messaging/MessageActionSheet.tsx']?.src || '';
for (const label of ['Reply', 'Copy', 'Delete for me', 'Forward']) {
  if (sheet.includes(`label="${label}"`)) pass(`action sheet exposes ${label}`);
  else fail(`action sheet missing ${label}`);
}

// Guarded render branch: an unguarded caption block previously printed every
// message's text twice.
const bubble = parsed['components/messaging/ChatBubble.tsx']?.src || '';
if (bubble.includes('hasMedia && hasCaption')) pass('caption block still guarded on hasMedia');
else fail('caption block lost its hasMedia guard (messages will render twice)');
if (bubble.includes('showForwarded')) pass('forwarded label present');
else fail('forwarded label missing');

// Forward plumbing must be complete end to end.
const fw = parsed['services/forwardService.ts']?.src || '';
// Check behaviour, not a name: the id must reach BOTH transports.
if (/sendRoomChat\([^)]*forwardId\)/.test(fw)) pass('forwardService forwards to rooms');
else fail('forwardService does not pass the id to sendRoomChat');
if (/sendMessage\([\s\S]*?forwardId,?\s*\)/.test(fw)) pass('forwardService forwards to DMs');
else fail('forwardService does not pass the id to sendMessage');

for (const rel of ['app/(home)/chat.tsx', 'app/(home)/room-chat.tsx']) {
  const s = parsed[rel]?.src || '';
  if (s.includes('<ForwardSheet')) pass(`${rel} renders ForwardSheet`);
  else fail(`${rel} does not render ForwardSheet`);
}

// The messages list must render BOTH row kinds from one list, and must open a room
// chat directly rather than routing through the rooms screen first.
const msg = parsed['app/(home)/messages.tsx']?.src || '';
if (/<RoomRow/.test(msg) && /<ConversationCard/.test(msg)) {
  pass('messages.tsx renders both RoomRow and ConversationCard');
} else fail('messages.tsx is missing one of the two row types');
if (/'\/\(home\)\/room-chat'/.test(msg)) pass('messages.tsx opens room-chat directly');
else fail('messages.tsx does not route to room-chat');
// Non-members must never appear: only rooms the user belongs to/requested.
if (/viewerMembershipStatus/.test(msg)) pass('messages.tsx reads membership status');
else fail('messages.tsx does not read membership status');

// Forward feedback must be the dedicated card, not a generic toast. A regression
// here was reported as "toast looks too generic for forwarding".
for (const rel of ['app/(home)/chat.tsx', 'app/(home)/room-chat.tsx']) {
  const s = parsed[rel]?.src || '';
  if (s.includes('<ForwardConfirmation')) pass(`${rel} uses ForwardConfirmation`);
  else fail(`${rel} falls back to a generic toast for forward results`);
}

// A DM forward sends empty text (the server copies the source body), so the guard
// that rejects empty content must exempt forwards. Missing this broke every
// DM forward before the request was even made.
const ms = parsed['services/messageService.ts']?.src || '';
if (/if \(!text && !attachment && !forwardId\)/.test(ms)) {
  pass('messageService exempts forwards from the empty-content guard');
} else fail('messageService rejects empty-content forwards (DM forward will fail)');

// The optimistic local id is retained after sync, so canForward must key on
// synced/status instead, or Forward never appears on any DM.
const fwc = parsed['services/forwardService.ts']?.src || '';
if (/synced === 0/.test(fwc) && !/if \(message\.local_id\)/.test(fwc)) {
  pass('canForward keys on synced status, not local_id');
} else fail('canForward still blocks on local_id (Forward hidden on every DM)');

// A forwarded message must survive a chat reload, which reads history rather than
// the socket payload.
if (/forwarded: msg\.forwarded === true \? 1 : 0/.test(ms)) {
  pass('history path persists the forwarded flag');
} else fail('history path drops the forwarded flag (label lost on reload)');

// Auth routing must key on route GROUPS, not on path substrings. `usePathname()`
// strips groups, so `/(auth)/login` reads as `/login`; a substring test for
// 'auth' never matched, and the logged-out guard then replaced /login and /signup
// with login again. That is what made submitting signup appear to swipe back.
const rootLayout = parsed['app/_layout.tsx']?.src || '';
const routerImport = (rootLayout.match(/import\s*\{([^}]*)\}\s*from\s*'expo-router'/) || [, ''])[1];
if (/\buseSegments\b/.test(routerImport)) {
  pass('root AuthRedirect reads route groups via useSegments');
} else fail('root AuthRedirect does not use useSegments (group-blind auth guard)');
if (!/\busePathname\b/.test(routerImport)) {
  pass('root AuthRedirect does not match on group-stripped paths');
} else fail('root AuthRedirect still uses usePathname (strips route groups)');
// The guard must compare the group explicitly, not fall back to a substring test.
if (/group === '\(auth\)'/.test(rootLayout) && /group === '\(onboarding\)'/.test(rootLayout)) {
  pass('root AuthRedirect exempts the auth and onboarding groups');
} else fail('root AuthRedirect does not exempt (auth)/(onboarding) by group');

// The entry screen must not mark itself resolved before auth settles. The old
// `return` inside try/finally ran the finally on the authLoading early exit.
const indexScreen = parsed['app/index.tsx']?.src || '';
if (!/if \(authLoading \|\| resolved \|\| navigatedAway\) return;/.test(indexScreen)) {
  fail('app/index.tsx may resolve before auth settles');
} else pass('app/index.tsx waits for auth before deciding the entry route');

// Every onboarding screen must share the login/signup chrome. They were each
// built against a different layout, which made the flow feel like four apps.
const ONBOARDING = [
  'app/(onboarding)/name-input.tsx',
  'app/(onboarding)/landing.tsx',
  'app/(onboarding)/ai-intro.tsx',
  'app/(onboarding)/auth-choice.tsx',
];
for (const rel of ONBOARDING) {
  const s = parsed[rel]?.src || '';
  if (s.includes('<OnboardingScreen')) pass(`${rel} uses the shared OnboardingScreen shell`);
  else fail(`${rel} does not use OnboardingScreen (onboarding chrome will drift)`);
  // The old screens carried their own full-bleed background gradient and ambient
  // orbs, which fought the panel's curve.
  if (!/LinearGradient[\s\S]{0,120}absoluteFill/.test(s)) {
    pass(`${rel} has no competing full-bleed gradient`);
  } else fail(`${rel} paints a full-bleed gradient behind the panel curve`);
}

// The onboarding chain and the two storage writes that gate it. index.tsx reads
// hasCompletedOnboarding to pick the entry route, and signup reads userName.
const chain = [
  ['app/(onboarding)/name-input.tsx', /setItem\('userName'/, "writes 'userName'", /'\/\(onboarding\)\/landing'/],
  ['app/(onboarding)/landing.tsx', null, null, /'\/\(onboarding\)\/ai-intro'/],
  ['app/(onboarding)/ai-intro.tsx', /setItem\('hasCompletedOnboarding'/, "writes 'hasCompletedOnboarding'", /'\/\(onboarding\)\/auth-choice'/],
  ['app/(onboarding)/auth-choice.tsx', /setItem\('hasCompletedOnboarding'/, "writes 'hasCompletedOnboarding'", /\/\(auth\)\/(login|signup)/],
];
for (const [rel, writeRe, writeLabel, nextRe] of chain) {
  const s = parsed[rel]?.src || '';
  if (nextRe.test(s)) pass(`${rel} routes onward`);
  else fail(`${rel} lost its onward route`);
  if (writeRe) {
    if (writeRe.test(s)) pass(`${rel} ${writeLabel}`);
    else fail(`${rel} no longer ${writeLabel}`);
  }
}

const brandPanel = parsed['components/brand/BrandPanel.tsx']?.src || '';

// No screen may pick its own depth; they all inherit the shared default.
const ENTRY = [
  'app/(onboarding)/name-input.tsx',
  'app/(onboarding)/landing.tsx',
  'app/(onboarding)/ai-intro.tsx',
  'app/(onboarding)/auth-choice.tsx',
  'app/(auth)/login.tsx',
  'app/(auth)/signup.tsx',
];
const overrides = ENTRY.filter((rel) => /curveDepth=/.test(parsed[rel]?.src || ''));
if (overrides.length === 0) {
  pass('no entry screen overrides the shared curve depth');
} else fail(`curve depth overridden on: ${overrides.join(', ')}`);

// The seam must be a real circular arc, not a short box with a huge border radius.
// React Native scales all radii by one shared factor on overflow, so that trick
// silently yields two quarter-circles with a long flat top between them - which is
// exactly the "flat line in the middle" the seam was repeatedly reported as having.
if (/R = \(halfChord \* halfChord \+ depth \* depth\) \/ \(2 \* depth\)/.test(brandPanel)) {
  pass('BrandPanel derives the seam from real circle geometry');
} else fail('BrandPanel does not derive the seam from circle geometry');
if (/borderRadius: arc\.radius/.test(brandPanel) && /bottom: -arc\.drop/.test(brandPanel)) {
  pass('seam is an oversized circle anchored by radius and drop');
} else fail('seam circle is not anchored by its own radius/drop');
if (!/borderTopLeftRadius: 9999/.test(brandPanel)) {
  pass('seam no longer relies on an overflowing border radius');
} else fail('seam still uses borderTopLeftRadius: 9999 (flattens to a rounded box)');

// Depth is a ratio against a fixed half-width, so the failure modes are thresholds:
// too shallow reads flat, too deep reads as a mound parked on the panel.
const depthMatch = brandPanel.match(/curveDepth = (\d+)/);
const depth = depthMatch ? Number(depthMatch[1]) : 0;
if (depth >= 34 && depth <= 60) {
  pass(`curve depth ${depth} is a shallow stretched sweep`);
} else if (depth > 60) {
  fail(`curve depth ${depth} is deep enough to read as a mound on the panel`);
} else {
  fail(`curve depth ${depth} is too shallow; the seam will read as a flat edge`);
}

console.log('\n' + (failures === 0
  ? 'ALL CHECKS PASSED'
  : `${failures} CHECK(S) FAILED`));
process.exit(failures === 0 ? 0 : 1);