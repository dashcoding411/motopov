function switchTab(tab, anchor) {
  const pv = document.getElementById('portfolio-view');
  const dv = document.getElementById('deliveries-view');
  const nh = document.getElementById('nav-home');
  const nd = document.getElementById('nav-delivery');
  if (tab === 'deliveries') {
    pv.style.display = 'none';
    dv.style.display = 'block';
    nd?.classList.add('active');
    nh?.classList.remove('active');
    window.scrollTo({ top:0, behavior:'smooth' });
  } else {
    dv.style.display = 'none';
    pv.style.display = 'block';
    nd?.classList.remove('active');
    nh?.classList.add('active');
    if (anchor) setTimeout(() => {
      document.getElementById(anchor)?.scrollIntoView({ behavior:'smooth' });
    }, 60);
    else window.scrollTo({ top:0, behavior:'smooth' });
  }
}
window.switchTab = switchTab;

// Scroll reveal
const ro = new IntersectionObserver(entries =>
  entries.forEach(e => { if(e.isIntersecting) e.target.classList.add('on'); }),
  { threshold:.08, rootMargin:'0px 0px -32px 0px' }
);
document.querySelectorAll('.r').forEach(el => ro.observe(el));

// Nav solidify
const navEl = document.getElementById('nav');
window.addEventListener('scroll', () =>
  navEl.classList.toggle('solid', window.scrollY > 64), { passive:true });

// Hash routing
const initialHash = window.location.hash.replace('#','');
if (initialHash === 'deliveries' || initialHash === 'find-my-photos') {
  switchTab('deliveries');
} else {
  document.getElementById('nav-home')?.classList.add('active');
}
window.addEventListener('hashchange', () => {
  const h = window.location.hash.replace('#','');
  if (h === 'deliveries' || h === 'find-my-photos') switchTab('deliveries');
});

window.addEventListener("load", () => {
  const loader = document.getElementById("loader-overlay");
  // Safety: if for any reason the transitionend listener doesn't fire
  // (e.g. element already off-screen), make sure loader is removed.
  setTimeout(() => {
    loader.classList.add("loader-hidden");
    setTimeout(() => { loader.style.display = "none"; }, 700);
  }, 350);
});

// ─── MOBILE NAV (hamburger) ──────────────────────────────────────────────────
const burger   = document.getElementById('navBurger');
const navMob   = document.getElementById('navMobile');
function setMenu(open) {
  burger.classList.toggle('open', open);
  navMob.classList.toggle('open', open);
  burger.setAttribute('aria-expanded', open ? 'true' : 'false');
}
window.closeMenu = () => setMenu(false);
burger?.addEventListener('click', () => setMenu(!navMob.classList.contains('open')));
// Close menu on resize back to desktop
window.addEventListener('resize', () => { if (window.innerWidth > 1024) setMenu(false); });

// ─── EDIT COMPARISON — Before / Standard / Personalised with bike tabs ──────
const ec = document.getElementById('editCompare');
if (ec) {
  const left   = document.getElementById('ecLeft');
  const right  = document.getElementById('ecRight');
  const before = document.getElementById('ecBefore');

  // Real image sets for each bike
  const BIKES = {
    1: {
      before:       'https://i.ibb.co/0Rkx2YR6/before-1.jpg',
      standard:     'https://i.ibb.co/n8LQRG6j/standard-1.jpg',
      personalised: 'https://i.ibb.co/TxbzhJqX/personalised-1.jpg',
    },
    2: {
      before:       'https://i.ibb.co/RTJ4RNJp/before.jpg',
      standard:     'https://i.ibb.co/Q3pw4vv6/standard.jpg',
      personalised: 'https://i.ibb.co/xSCLFtDq/personalised.jpg',
    },
  };

  function setPos(pct) {
    pct = Math.max(2, Math.min(98, pct));
    ec.dataset.pos = pct;
    right.style.clipPath = `inset(0 0 0 ${pct}%)`;
    const handle = ec.querySelector('.ec-handle');
    const knob   = ec.querySelector('.ec-knob');
    if (handle) handle.style.left = pct + '%';
    if (knob)   knob.style.left   = pct + '%';
  }

  window.setBike = function(n) {
    const b = BIKES[n]; if (!b) return;
    if (before) before.src = b.before;
    left.src  = b.standard;
    right.src = b.personalised;
    setPos(50);
    // Update tab styles
    [1, 2].forEach(i => {
      const t = document.getElementById('bikeTab' + i);
      if (!t) return;
      const active = i === n;
      t.style.background = active ? 'var(--red)' : 'none';
      t.style.color      = active ? '#fff' : 'var(--g1)';
      t.style.border     = active ? 'none' : '1px solid var(--g3)';
    });
  };

  function moveFromEvent(ev) {
    const r = ec.getBoundingClientRect();
    const x = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left;
    setPos((x / r.width) * 100);
  }
  let dragging = false;
  ec.addEventListener('mousedown',  e => { dragging = true; moveFromEvent(e); });
  ec.addEventListener('touchstart', e => { dragging = true; moveFromEvent(e); }, { passive: true });
  window.addEventListener('mousemove', e => { if (dragging) moveFromEvent(e); });
  window.addEventListener('touchmove', e => { if (dragging) moveFromEvent(e); }, { passive: true });
  window.addEventListener('mouseup',   () => { dragging = false; });
  window.addEventListener('touchend',  () => { dragging = false; });
  setBike(1); // initialise on Bike 1
}
