/* www/offline-login.js  (load right AFTER scripttt.js)
 * Sign in without internet on a phone that has signed in online before.
 * "Logout" can LOCK the app (data and server session stay on the phone),
 * and the same email + password unlocks it, online or offline.
 * The password is never stored, only a salted PBKDF2 hash. */
(function () {
  const CRED = 'sm_offline_login', LOCK = 'sm_app_locked';
  const auth = supabaseClient.auth;
  const real = {
    signIn: auth.signInWithPassword.bind(auth),
    signUp: auth.signUp.bind(auth),
    signOut: auth.signOut.bind(auth),
    update: auth.updateUser.bind(auth),
    checkLogin: checkLogin,
    isOffline: smIsOffline
  };
  let noServer = false; // phone shows a signal, but the server cannot be reached

  const cred = () => smReadJson(CRED);
  const locked = () => !!(localStorage.getItem(LOCK) && cred());
  const clean = e => String(e || '').trim().toLowerCase();
  const fail = message => ({ data: { user: null, session: null }, error: { message } });
  const isNetwork = e => !!e && (e.name === 'AuthRetryableFetchError' ||
    /fetch|network|timeout|timed out/i.test(e.message || ''));

  async function hash(password, salt) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(salt), iterations: 210000 }, key, 256);
    return Array.from(new Uint8Array(bits)).join(',');
  }
  async function remember(user, password) {
    try {
      const salt = Array.from(crypto.getRandomValues(new Uint8Array(16)));
      localStorage.setItem(CRED, JSON.stringify({
        id: user.id, email: clean(user.email), salt, hash: await hash(password, salt)
      }));
    } catch (e) { console.error('Offline login not saved:', e); }
  }
  function forget() {
    localStorage.removeItem(CRED);
    localStorage.removeItem(LOCK);
  }

  smIsOffline = function () { return noServer || real.isOffline(); };
  window.addEventListener('online', () => { noServer = false; });

  checkLogin = async function () {
    if (locked()) { showLogin(); return; }
    return real.checkLogin();
  };

  // A different account wants in while this one is locked.
  async function removeLockedAccount() {
    if (real.isOffline()) return 'Offline: only the last account on this phone can sign in.';
    if (await Offline.pending()) return 'The last account has unsynced changes. Sign in with it first and let them sync.';
    if (!confirm('This removes the previous account\'s data from this phone. Continue?')) return 'Sign in cancelled.';
    const { error } = await real.signOut();
    if (error) return error.message;
    [STUDENT_DATA_STORAGE_KEY, STUDENT_SUBJECTS_STORAGE_KEY, REPORT_SETTINGS_STORAGE_KEY,
      SCHOOL_PROFILE_OWNER_KEY].forEach(k => localStorage.removeItem(k));
    smClearOfflineUser();
    await Offline.clearAll();
    forget();
    location.reload(); // start clean, then the new account signs in
    return 'Previous account removed. Please sign in again.';
  }

  auth.signInWithPassword = async function (creds) {
    const saved = cred();
    const same = saved && saved.email === clean(creds.email);
    if (locked() && !same) return fail(await removeLockedAccount());

    let result;
    if (real.isOffline()) {
      result = fail('Network unavailable');
    } else {
      try {
        const attempt = real.signIn(creds);
        result = await (same ? withTimeout(attempt, 10000, fail('Request timed out')) : attempt);
      } catch (e) { result = fail(e.message); }
    }

    if (!result.error) {
      noServer = false;
      localStorage.removeItem(LOCK);
      await remember(result.data.user, creds.password);
      return result;
    }
    if (!isNetwork(result.error)) return result; // e.g. wrong password
    if (!locked() || !same) {
      return fail('No internet. Sign in online once on this phone first.');
    }
    if (await hash(creds.password, saved.salt) !== saved.hash) return fail('Wrong password.');
    noServer = true;
    localStorage.removeItem(LOCK);
    return { data: { user: { id: saved.id, email: saved.email } }, error: null };
  };

  auth.signUp = async function (creds) {
    if (locked()) return fail(await removeLockedAccount());
    return real.signUp(creds);
  };

  auth.signOut = async function (options) {
    const result = await real.signOut(options);
    if (!result.error) forget();
    return result;
  };

  auth.updateUser = async function (attributes, options) {
    const result = await real.update(attributes, options);
    if (!result.error && attributes.password) await remember(result.data.user, attributes.password);
    return result;
  };

  // Runs before the existing Logout handlers.
  document.addEventListener('click', function (event) {
    if (!event.target.closest('#logoutButton, #staffStatusSignOut')) return;
    if (!cred()) return; // nothing saved yet: normal logout
    if (confirm('Lock the app and keep offline sign-in?\n\nOK = lock (data stays on this phone)\nCancel = more options')) {
      event.stopImmediatePropagation();
      event.preventDefault();
      localStorage.setItem(LOCK, '1');
      noServer = false;
      document.getElementById('password').value = '';
      hideStaffStatus();
      showLogin();
      setAuthStatus('🔒 Locked. Enter your password to open, even offline.');
    } else if (!confirm('Log out completely and remove this account\'s data from this phone?')) {
      event.stopImmediatePropagation();
      event.preventDefault();
    } // OK: the normal logout runs
  }, true);
})();
