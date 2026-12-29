import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '..');
const out = path.join(here, '../node_modules/.cache/gc-qr-join-ui/entry.mjs');

await build({
  entryPoints: [path.join(here, 'qrJoinUi.entry.tsx')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  jsx: 'automatic',
  define: { 'import.meta.env': '{}' },
  logLevel: 'silent',
  external: ['react', 'react-dom', 'react-dom/*', '@capacitor/*', '@supabase/supabase-js', 'qrcode', 'jspdf'],
});

const win = new Window({ url: 'https://www.gocanteen.online/join/demoToken1234567890' });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'localStorage', 'sessionStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  try { (globalThis as any)[k] = (win as any)[k] ?? (k === 'window' ? win : undefined); } catch {}
}
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const M = await import(pathToFileURL(out).href);
const { JoinCanteen, MemberQrSettings, buildMemberJoinUrl, extractJoinTokenFromPath, MEMBER_QR_ORIGIN, act, createElement, createRoot } = M;

const mounted: any[] = [];
after(() => { void win.close(); });
afterEach(async () => {
  for (const r of mounted.splice(0)) await act(async () => r.unmount());
  document.body.innerHTML = '';
});

async function mount(node: any) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const r = createRoot(host);
  mounted.push(r);
  await act(async () => { r.render(node); });
  await act(async () => { await new Promise((res) => setTimeout(res, 15)); });
  return host;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent((new win.Event('input', { bubbles: true }) as unknown as Event));
  input.dispatchEvent((new win.Event('change', { bubbles: true }) as unknown as Event));
}

test('routing helpers, index.tsx standalone mount, and vercel.json rewrite', () => {
  assert.equal(MEMBER_QR_ORIGIN, 'https://www.gocanteen.online');
  assert.equal(buildMemberJoinUrl('AbCdEf1234567890'), 'https://www.gocanteen.online/join/AbCdEf1234567890');
  assert.equal(extractJoinTokenFromPath('/join/AbCdEf1234567890'), 'AbCdEf1234567890');
  assert.equal(extractJoinTokenFromPath('/join/AbCdEf1234567890/'), 'AbCdEf1234567890');
  assert.equal(extractJoinTokenFromPath('/'), null);
  assert.equal(extractJoinTokenFromPath('/join/'), null);
  assert.equal(extractJoinTokenFromPath('/join/a/b'), null);

  const indexSrc = readFileSync(path.join(root, 'index.tsx'), 'utf8');
  assert.ok(indexSrc.includes("extractJoinTokenFromPath(window.location.pathname)"));
  assert.ok(indexSrc.includes("<JoinCanteen token={joinToken} />"));

  const vercel = JSON.parse(readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  assert.ok(
    Array.isArray(vercel.rewrites) &&
      vercel.rewrites.some((r: any) => r.source === '/join/:token' && r.destination === '/index.html'),
    'vercel.json must rewrite /join/:token to /index.html',
  );
  assert.ok(
    Array.isArray(vercel.headers) && vercel.headers.some((h: any) => h.source === '/GoCanteen.apk'),
    'vercel.json must preserve existing /GoCanteen.apk headers',
  );

  // EmployeeManagement refreshes scoped users when opened
  const empSrc = readFileSync(path.join(root, 'components/admin/EmployeeManagement.tsx'), 'utf8');
  assert.ok(empSrc.includes("void loadScopedUsers(authUser.canteenId).then(refreshed=>setUsers(refreshed))"));
});

test('JoinCanteen invalid/disabled token shows only error message in English', async () => {
  const host = await mount(
    createElement(JoinCanteen, {
      token: 'badToken1234567890',
      resolveToken: async () => {
        throw new Error('This QR code is no longer valid. Please contact your canteen admin.');
      },
    }),
  );
  const text = host.textContent || '';
  assert.ok(text.includes("This QR code is no longer valid. Please contact your canteen admin."));
  assert.equal(host.querySelector('form'), null);
  assert.doesNotMatch(text, /[\u0D00-\u0D7F]/, 'UI text must be English only');
});

test('JoinCanteen shows canteen name + form, handles validation/server errors, and shows success + Go to Home Page', async () => {
  let submitted: any = null;
  let wentHome = false;
  let shouldFailOnce = true;

  const host = await mount(
    createElement(JoinCanteen, {
      token: 'validToken1234567890',
      resolveToken: async () => ({ canteenName: 'Kochi Demo Canteen' }),
      submitJoin: async (payload: any) => {
        if (shouldFailOnce) {
          shouldFailOnce = false;
          throw new Error('This mobile number is already registered as a Member in this Canteen. Please log in with your mobile number.');
        }
        submitted = payload;
        return { ok: true as const };
      },
      onGoHome: () => {
        wentHome = true;
      },
    }),
  );

  // Initial form: canteen name, Name, Mobile Number, Add as member
  assert.equal(host.querySelector('h1')?.textContent, 'Kochi Demo Canteen');
  assert.match(host.textContent || '', /Name/);
  assert.match(host.textContent || '', /Mobile Number/);
  assert.match(host.textContent || '', /Add as member/);
  assert.doesNotMatch(host.textContent || '', /Admin Login|Settings|Logout/i);

  const nameInput = host.querySelector('#qr-join-name') as HTMLInputElement;
  const mobileInput = host.querySelector('#qr-join-mobile') as HTMLInputElement;
  const form = host.querySelector('form') as HTMLFormElement;

  // Client validation on invalid mobile
  await act(async () => {
    setInputValue(nameInput, 'Arun Kumar');
    setInputValue(mobileInput, '12345');
  });
  await act(async () => {
    form.dispatchEvent((new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event));
  });
  assert.match(host.querySelector('[role="alert"]')?.textContent || '', /valid 10-digit mobile number/i);

  // Server duplicate error
  await act(async () => {
    setInputValue(mobileInput, '+91 98765 43210');
  });
  await act(async () => {
    form.dispatchEvent((new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event));
    await new Promise((res) => setTimeout(res, 15));
  });
  assert.match(host.querySelector('[role="alert"]')?.textContent || '', /already registered as a Member in this Canteen/i);

  // Successful join
  await act(async () => {
    form.dispatchEvent((new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event));
    await new Promise((res) => setTimeout(res, 15));
  });
  assert.deepEqual(submitted, { token: 'validToken1234567890', fullName: 'Arun Kumar', mobileNumber: '9876543210' });
  const successText = host.textContent || '';
  assert.match(successText, /You're now a member!/);
  assert.ok(successText.includes("Your password is your mobile number."));
  assert.doesNotMatch(successText, /[\u0D00-\u0D7F]/, 'Success text must be English only');

  const homeBtn = Array.from(host.querySelectorAll('button')).find((b: any) => /Go to Home Page/.test(b.textContent || '')) as HTMLButtonElement;
  assert.ok(homeBtn, 'Go to Home Page button must be rendered');
  await act(async () => { homeBtn.click(); });
  assert.equal(wentHome, true);
});

test('MemberQrSettings hides QR for legacy SR-number canteens and shows explanatory message', async () => {
  const host = await mount(
    createElement(MemberQrSettings, {
      loadLink: async () => ({
        supported: false,
        member_login_mode: 'sr',
        canteen_name: 'Legacy SR Canteen',
        token: null,
        enabled: false,
      }),
    }),
  );
  const text = host.textContent || '';
  assert.match(text, /Legacy SR Canteen/);
  assert.match(text, /SR Number login/i);
  assert.equal(host.querySelector('img'), null);
  assert.doesNotMatch(text, /Regenerate QR|Disable QR joining/);
});

test('MemberQrSettings shows QR preview, Download/Print, Regenerate confirmation, and Disable/Enable toggle', async () => {
  let enabled = true;
  let token = 'TokenOne0123456789abcd';
  const renderedUrls: string[] = [];

  const host = await mount(
    createElement(MemberQrSettings, {
      loadLink: async () => ({
        supported: true,
        member_login_mode: 'mobile',
        canteen_name: 'Kochi Demo Canteen',
        token,
        enabled,
      }),
      regenerateLink: async () => {
        token = 'TokenTwo9876543210wxyz';
        return {
          supported: true,
          member_login_mode: 'mobile',
          canteen_name: 'Kochi Demo Canteen',
          token,
          enabled,
        };
      },
      setEnabledLink: async (next: boolean) => {
        enabled = next;
        return {
          supported: true,
          member_login_mode: 'mobile',
          canteen_name: 'Kochi Demo Canteen',
          token,
          enabled,
        };
      },
      renderPoster: async (opts: any) => {
        renderedUrls.push(opts.joinUrl);
        return 'data:image/png;base64,iVBORw0KGgo=';
      },
    }),
  );

  assert.equal(renderedUrls[0], 'https://www.gocanteen.online/join/TokenOne0123456789abcd');
  assert.match(host.textContent || '', /Member QR Code/);
  assert.match(host.textContent || '', /Kochi Demo Canteen/);
  assert.match(host.textContent || '', /Download/);
  assert.match(host.textContent || '', /Print/);

  // Regenerate opens confirmation dialog first
  const regenBtn = Array.from(host.querySelectorAll('button')).find((b: any) => b.textContent?.trim() === 'Regenerate QR') as HTMLButtonElement;
  assert.ok(regenBtn);
  await act(async () => { regenBtn.click(); });
  assert.ok(host.querySelector('[role="dialog"]'), 'Regenerate must show confirm dialog');

  const confirmBtn = Array.from(host.querySelectorAll('button')).find((b: any) => /Confirm Regenerate/.test(b.textContent || '')) as HTMLButtonElement;
  await act(async () => {
    confirmBtn.click();
    await new Promise((res) => setTimeout(res, 15));
  });
  assert.equal(renderedUrls[1], 'https://www.gocanteen.online/join/TokenTwo9876543210wxyz');

  // Toggle Disable -> Enable
  const disableBtn = Array.from(host.querySelectorAll('button')).find((b: any) => /Disable QR joining/.test(b.textContent || '')) as HTMLButtonElement;
  assert.ok(disableBtn);
  await act(async () => {
    disableBtn.click();
    await new Promise((res) => setTimeout(res, 15));
  });
  assert.equal(enabled, false);
  assert.match(host.textContent || '', /Enable QR joining/);
});
