// The header button and dialog for signing in, signing out and deleting your data.
import { Account, AccountState, GoogleIdentity, loadGoogleIdentity } from './account';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export interface AccountUiOpts {
  account: Account;
  button: HTMLElement;
  root: HTMLElement;
  loadGoogle?: () => Promise<GoogleIdentity>;
  privacyHref?: string;
}

export function mountAccountUi(o: AccountUiOpts) {
  const { account, button, root } = o;
  const loadGoogle = o.loadGoogle ?? (() => loadGoogleIdentity());
  const privacy = o.privacyHref ?? '../about/#faq';
  let open = false, googleReady: string | null = null;

  const label = (s: AccountState) => s.user ? String(s.user.name ?? '').split(' ')[0] || 'Account' : 'Sign in';
  const paintButton = (s: AccountState) => {
    button.hidden = !s.available;
    const avatar = s.user?.picture ? `<img src="${esc(s.user.picture)}" alt="" width="22" height="22" referrerpolicy="no-referrer">` : '👤';
    button.innerHTML = `${avatar}<span>${esc(label(s))}</span>`;
    button.setAttribute('aria-label', s.user ? `Account: ${s.user.name}` : 'Sign in to save your progress');
  };

  const when = (t: number | null) => {
    if (!t) return '';
    const s = Math.round((Date.now() - t) / 1000);
    return s < 10 ? 'just now' : s < 60 ? `${s} seconds ago` : `${Math.round(s / 60)} minutes ago`;
  };

  function close() {
    if (!open) return;
    open = false; root.innerHTML = '';
    document.removeEventListener('keydown', onKey);
    button.focus();
  }
  function onKey(e: KeyboardEvent) { if (e.key === 'Escape') close(); }

  function render() {
    const s = account.state;
    const err = s.error ? `<p class="warn" role="alert">${esc(s.error)}</p>` : '';
    if (!s.user) {
      root.innerHTML = `<div class="modal card" role="dialog" aria-modal="true" aria-labelledby="acct-title">
        <h2 id="acct-title">💾 Save your progress</h2>
        <p>Sign in with Google to keep your stars and challenges safe and to carry on from any device. You can always play without signing in.</p>
        <p class="hint">We store your name, email address and your game progress, and nothing else. <a href="${esc(privacy)}">Privacy details</a>.</p>
        <div id="google-button" aria-live="polite" style="min-height:44px;margin:10px 0"></div>${err}
        <div class="actions"><button class="btn" id="acct-close">Close</button></div></div>`;
      root.querySelector<HTMLElement>('#acct-close')!.onclick = close;
      const target = root.querySelector<HTMLElement>('#google-button')!;
      loadGoogle().then(g => {
        if (googleReady !== s.clientId) { g.initialize({ client_id: s.clientId!, callback: r => { void account.signIn(r.credential); } }); googleReady = s.clientId; }
        g.renderButton(target, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill' });
      }).catch(() => { target.innerHTML = '<p class="warn" role="alert">Google sign-in could not be loaded. Check your connection and try again.</p>'; });
    } else {
      const u = s.user;
      const status = s.syncing ? 'Saving…' : s.lastSync ? `Saved to your account ${when(s.lastSync)}` : 'Signed in';
      root.innerHTML = `<div class="modal card" role="dialog" aria-modal="true" aria-labelledby="acct-title">
        <h2 id="acct-title">👤 ${esc(u.name)}</h2>
        <p>${esc(u.email)}</p>
        <p class="hint" role="status">${esc(status)}</p>${err}
        <p class="hint">Your progress is saved on this device and in your account. Signing out removes the copy on this device, so the next person using it starts fresh.</p>
        <div class="actions">
          <button class="btn small" id="acct-sync">🔄 Sync now</button>
          ${u.isAdmin ? '<a class="btn" id="acct-admin" href="../admin/">🛠 Admin</a>' : ''}
          <button class="btn" id="acct-out">Sign out</button>
          <button class="btn small" id="acct-del">🗑 Delete my account and data</button>
          <button class="btn small" id="acct-close">Close</button></div></div>`;
      root.querySelector<HTMLElement>('#acct-close')!.onclick = close;
      root.querySelector<HTMLElement>('#acct-sync')!.onclick = () => { void account.sync(); };
      root.querySelector<HTMLElement>('#acct-out')!.onclick = async () => { if (await account.signOut()) close(); };
      root.querySelector<HTMLElement>('#acct-del')!.onclick = async () => {
        if (confirm('Delete your account and everything saved in it? Progress on this device is kept. This cannot be undone.')) { if (await account.deleteAccount()) close(); }
      };
    }
    root.querySelector<HTMLElement>('.modal button, .modal a')?.focus();
  }

  button.onclick = () => {
    if (open) return;
    open = true; render(); document.addEventListener('keydown', onKey);
  };
  account.onChange(s => {
    paintButton(s);
    if (open) {
      const focused = document.activeElement?.id;
      render();
      if (focused) root.querySelector<HTMLElement>('#' + CSS.escape(focused))?.focus();
    }
  });
  paintButton(account.state);
  return { close };
}
