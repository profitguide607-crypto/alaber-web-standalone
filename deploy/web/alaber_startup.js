// Versioned static release recovery. Never clear IndexedDB/localStorage.
(async function () {
  // alaber-cold-hash: the engine's history setup can strip the URL hash before
  // the router reads it on a cold load (observed live: /#/register silently
  // landed on /#/sign-in). Persist the fragment first; the router recovers it
  // exactly once via resolveInitialLocationFor and clears the key after use.
  try {
    if (location.hash.length > 1) {
      sessionStorage.setItem('alaber-cold-hash', location.hash);
    } else {
      sessionStorage.removeItem('alaber-cold-hash');
    }
  } catch (_) { /* storage-disabled contexts use the live fragment only */ }
  // Ctrl+wheel/trackpad pinch belongs to browser zoom, not canvas scrolling.
  // Leave the default action intact; ordinary wheel and keyboard are untouched.
  window.addEventListener('wheel', function (event) {
    if (event.ctrlKey) event.stopImmediatePropagation();
  }, { capture: true, passive: true });
  const release = document.querySelector('meta[name="alaber-release"]')?.content || 'source';
  const finish = async () => {
    const script = document.createElement('script');
    script.src = 'flutter_bootstrap.js?v=' + encodeURIComponent(release);
    script.async = true;
    script.onerror = () => {
      const box = document.getElementById('alaber-err');
      if (box) { box.style.display = 'block'; box.textContent = 'تعذر تحميل التطبيق. تحقق من الاتصال ثم أعد المحاولة.'; }
    };
    document.body.appendChild(script);
  };
  const cleanup = async () => { try {
    if ('serviceWorker' in navigator) {
      const base = new URL('./', document.baseURI).href;
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.filter(r => r.scope === base).map(r => r.unregister()));
    }
    if ('caches' in window) {
      const names = await caches.keys();
      const obsolete = names.filter(n => ['flutter-app-cache','flutter-temp-cache','flutter-app-manifest'].includes(n));
      await Promise.all(obsolete.map(n => caches.delete(n)));
    }
  } catch (_) { /* Limited storage access must not prevent online startup. */ } };
  // Bounded best-effort cache maintenance; never touches IndexedDB or localStorage.
  await Promise.race([cleanup(), new Promise(resolve => setTimeout(resolve, 1200))]);
  await finish();
})();
