import {
  collection, doc, getDoc, getDocs, setDoc, deleteDoc, addDoc,
  query, orderBy
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";
import {
  signInWithEmailAndPassword, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js";

// ─── constants ────────────────────────────────────────────────────────────────
const FD   = '"Barlow Condensed","Arial Black",sans-serif';
const RED  = '#FF3200';
const PENDING_KEY = 'mpov_pending';

// ─── wait for Firebase window object ─────────────────────────────────────────
function fb() { return window.__fb; }
function waitFb() {
  return new Promise(res => {
    if (window.__fb) return res(window.__fb);
    window.addEventListener('fb-ready', () => res(window.__fb), { once: true });
  });
}

// ─── DOM root ────────────────────────────────────────────────────────────────
const root = document.getElementById('delivery-root');
function render(html) { root.innerHTML = html; }

// ─── State ───────────────────────────────────────────────────────────────────
let STATE = {
  view: 'events',   // events | gallery | photo | download | login | admin | bookings | settings
  events: [],
  photos: [],
  bookings: [],
  curEvt: null,
  curPhoto: null,
  admin: null,       // Firebase user or null
  cfg: { stripeLink:'', stripeKey:'', payEmail:'', defaultPrice: 25 },
  eventSearch: '',
  filter: 'All',
  uploading: false,
  upProgress: [0,0],
  selectedEventId: '',
  unlockedEvents: {},    // eventId → true once album code verified
  unlockedPhotoIds: {},  // photoId → true once photo code verified
  adminTab: 'events',    // 'events' | 'upload'
  expandedEvIds: {},     // eventId → true (expanded in admin)
  selectedPhotoIds: {},  // photoId → true (bulk delete)
  toast: null,
  toastTimer: null,
  drag: false,
  showPay: false,
  dlLoading: false,
  dlPhoto: null,
  dlAlbum: null,
  dlError: null,
};

function setState(patch) {
  Object.assign(STATE, patch);
  draw();
}

// ─── toast ───────────────────────────────────────────────────────────────────
function toast(msg, isErr) {
  if (STATE.toastTimer) clearTimeout(STATE.toastTimer);
  const timer = setTimeout(() => setState({ toast: null, toastTimer: null }), 4000);
  setState({ toast: { msg, isErr }, toastTimer: timer });
}

// ─── Image compression — fits within Firestore's 1MiB doc limit ──────────────
// Photos are compressed client-side then stored as base64 in Firestore.
// No Firebase Storage needed — 100% free Spark plan.
function compressImage(file) {
  return new Promise((res, rej) => {
    const reader = new FileReader();
    reader.onerror = () => rej(new Error('File read failed'));
    reader.onload = e => {
      const img = new Image();
      img.onerror = () => rej(new Error('Image decode failed'));
      img.onload = () => {
        // Firestore document limit = 1,048,576 bytes.
        // base64 chars ≈ bytes stored, so target < 950,000 chars (leaves metadata headroom).
        const TARGET = 950000;
        // Hard cap on canvas dimension to avoid memory crash on huge RAW files.
        const MAX_DIM = 4096;

        // Scale down only if the source image exceeds MAX_DIM
        let [w, h] = [img.width, img.height];
        if (w > MAX_DIM || h > MAX_DIM) {
          if (w > h) { h = Math.round(h * MAX_DIM / w); w = MAX_DIM; }
          else       { w = Math.round(w * MAX_DIM / h); h = MAX_DIM; }
        }

        const draw = (dw, dh, q) => {
          const cv = document.createElement('canvas');
          cv.width = dw; cv.height = dh;
          const ctx = cv.getContext('2d');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, dw, dh);
          return cv.toDataURL('image/jpeg', q);
        };

        // Try full resolution at descending quality first.
        // Only shrink dimensions as a last resort.
        const TRIES = [
          [w,              h,              0.97],
          [w,              h,              0.95],
          [w,              h,              0.92],
          [w,              h,              0.89],
          [w,              h,              0.85],
          [w,              h,              0.80],
          [Math.round(w * .85), Math.round(h * .85), 0.92],
          [Math.round(w * .75), Math.round(h * .75), 0.90],
          [Math.round(w * .65), Math.round(h * .65), 0.88],
          [Math.round(w * .55), Math.round(h * .55), 0.86],
        ];

        let result = draw(TRIES[0][0], TRIES[0][1], TRIES[0][2]);
        if (result.length < TARGET) { res(result); return; } // fits at best quality — done

        for (const [dw, dh, q] of TRIES.slice(1)) {
          result = draw(Math.max(dw, 1), Math.max(dh, 1), q);
          if (result.length < TARGET) break;
        }
        res(result);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

// ─── Canvas watermark ────────────────────────────────────────────────────────
// Called on EVERY image render — "bakes in" the watermark so right-click-save
// always grabs the watermarked canvas pixels, not the underlying clean data.
function drawWatermarked(canvas, src, cb) {
  if (!canvas || !src) return;
  const img = new Image();
  img.onload = () => {
    canvas.width  = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);

    // Tiled diagonal repeat watermark
    const s  = Math.min(img.width, img.height);
    const fs = Math.max(16, s * .068 | 0);
    ctx.save();
    ctx.font         = `900 ${fs}px ${FD}`;
    ctx.fillStyle    = 'rgba(255,255,255,.38)';
    ctx.strokeStyle  = 'rgba(0,0,0,.32)';
    ctx.lineWidth    = fs * .065;
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    ctx.translate(img.width / 2, img.height / 2);
    ctx.rotate(-28 * Math.PI / 180);
    for (let y = -img.height * 1.5; y < img.height * 1.5; y += fs * 4.2)
      for (let x = -img.width  * 1.5; x < img.width  * 1.5; x += fs * 8.8) {
        ctx.strokeText('MOTO___POV', x, y);
        ctx.fillText  ('MOTO___POV', x, y);
      }
    ctx.restore();

    // Large centred stamp (harder to crop out)
    const bf = Math.max(28, s * .13 | 0);
    ctx.font         = `900 ${bf}px ${FD}`;
    ctx.fillStyle    = 'rgba(255,255,255,.55)';
    ctx.strokeStyle  = 'rgba(0,0,0,.30)';
    ctx.lineWidth    = bf * .055;
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeText('MOTO___POV', img.width / 2, img.height / 2);
    ctx.fillText  ('MOTO___POV', img.width / 2, img.height / 2);

    if (cb) cb();
  };
  img.onerror = () => { /* placeholder already visible */ };
  img.src = src;
}

// ─── Watermarked download (free option) ─────────────────────────────────────
// ─── Watermarked blob (used for free album ZIP) ──────────────────────────────
function getWatermarkedBlob(photo) {
  return new Promise(resolve => {
    const cv = document.createElement('canvas');
    drawWatermarked(cv, photo.src, () => cv.toBlob(resolve, 'image/jpeg', .92));
  });
}

// ─── Free album download — all photos watermarked ZIP ────────────────────────
async function downloadAlbumWm(evtPhotos, evtName) {
  if (!window.JSZip) { toast('ZIP library loading — try again in 2s.', true); return; }
  toast('Building watermarked ZIP…');
  const zip = new JSZip(), folder = zip.folder(evtName);
  for (let i = 0; i < evtPhotos.length; i++) {
    const p = evtPhotos[i], n = String(i+1).padStart(3,'0');
    try { folder.file(`${n}_${p.title}_preview.jpg`, await getWatermarkedBlob(p)); }
    catch(err) { console.warn('Skipped', p.title, err); }
  }
  const blob = await zip.generateAsync({type:'blob',compression:'DEFLATE',compressionOptions:{level:5}});
  const u = URL.createObjectURL(blob), a = document.createElement('a');
  a.href=u; a.download=`${evtName}_preview_moto___pov.zip`; a.click();
  setTimeout(() => URL.revokeObjectURL(u), 3000);
  toast(`${evtPhotos.length} watermarked photos downloaded as ZIP`);
}

// ─── Paid album download — all photos clean ZIP ───────────────────────────────
async function downloadAlbumClean(evtPhotos, evtName) {
  if (!window.JSZip) { toast('ZIP library loading — try again in 2s.', true); return; }
  toast(`Building clean ZIP — ${evtPhotos.length} photos…`);
  const zip = new JSZip(), folder = zip.folder(evtName);
  evtPhotos.forEach((p,i) => {
    const n = String(i+1).padStart(3,'0');
    const b64 = p.src.includes(',') ? p.src.split(',')[1] : p.src;
    folder.file(`${n}_${p.title}.jpg`, b64, {base64:true});
  });
  const blob = await zip.generateAsync({type:'blob',compression:'DEFLATE',compressionOptions:{level:6}});
  const u = URL.createObjectURL(blob), a = document.createElement('a');
  a.href=u; a.download=`${evtName}_clean_moto___pov.zip`; a.click();
  setTimeout(() => URL.revokeObjectURL(u), 3000);
  toast(`${evtPhotos.length} clean photos downloaded`);
}

// ─── Copy shareable album link ────────────────────────────────────────────────
function copyAlbumLink(eventId) {
  const url = `${window.location.origin}${window.location.pathname}?event=${eventId}#find-my-photos`;
  if (navigator.clipboard) {
    navigator.clipboard.writeText(url).then(() => toast('Album link copied!')).catch(() => prompt('Copy this link:', url));
  } else { prompt('Copy this link:', url); }
}

// ─── Access code helpers ──────────────────────────────────────────────────────
function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 8; i++) { if (i === 4) c += '-'; c += chars[Math.floor(Math.random() * chars.length)]; }
  return c; // e.g. MXPK-7R3N
}

async function regenerateCode(eventId) {
  const code = generateCode();
  await setDoc(doc(fb().db, 'gallery_events', eventId), { accessCode: code }, { merge: true });
  const idx = STATE.events.findIndex(e => e.id === eventId);
  if (idx >= 0) { STATE.events[idx] = { ...STATE.events[idx], accessCode: code }; }
  draw();
  toast('New code generated: ' + code);
}

function copyCode(code) {
  if (navigator.clipboard) {
    navigator.clipboard.writeText(code).then(() => toast('Code copied: ' + code)).catch(() => prompt('Copy code:', code));
  } else { prompt('Copy code:', code); }
}

function verifyCode(eventId) {
  const entered = (document.getElementById('code-input-' + eventId)?.value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const stored  = (STATE.events.find(e => e.id === eventId)?.accessCode || '').replace('-', '');
  if (entered === stored || entered === stored.replace('-', '')) {
    STATE.unlockedEvents[eventId] = true;
    toast('✓ Access granted — clean downloads unlocked');
    draw();
  } else {
    toast('Incorrect code — check with your photographer', true);
    const inp = document.getElementById('code-input-' + eventId);
    if (inp) { inp.style.borderColor = 'var(--red)'; setTimeout(() => { inp.style.borderColor = '#1e1e1e'; }, 1500); }
  }
}

function isUnlocked(eventId) {
  return !!STATE.admin || !!STATE.unlockedEvents[eventId];
}

function isPhotoUnlocked(photo) {
  return !!STATE.admin || !!STATE.unlockedEvents[photo?.eventId] || !!STATE.unlockedPhotoIds[photo?.id];
}

// ─── Bulk delete selected photos ──────────────────────────────────────────────
async function deleteSelectedPhotos() {
  const ids = Object.keys(STATE.selectedPhotoIds);
  if (!ids.length) return toast('No photos selected', true);
  if (!confirm(`Delete ${ids.length} selected photo${ids.length!==1?'s':''}? This can't be undone.`)) return;
  const { db } = fb();
  for (const id of ids) {
    await deleteDoc(doc(db, 'gallery_photos', id)).catch(() => {});
  }
  STATE.photos = STATE.photos.filter(p => !ids.includes(p.id));
  if (STATE.curPhoto && ids.includes(STATE.curPhoto.id)) STATE.curPhoto = null;
  STATE.selectedPhotoIds = {};
  draw();
  toast(`${ids.length} photo${ids.length!==1?'s':''} deleted`);
}

function togglePhotoSelect(id) {
  if (STATE.selectedPhotoIds[id]) delete STATE.selectedPhotoIds[id];
  else STATE.selectedPhotoIds[id] = true;
  draw();
}

function selectAllInEvent(evId) {
  const evPhotos = STATE.photos.filter(p => p.eventId === evId);
  const allSelected = evPhotos.every(p => STATE.selectedPhotoIds[p.id]);
  if (allSelected) { evPhotos.forEach(p => delete STATE.selectedPhotoIds[p.id]); }
  else { evPhotos.forEach(p => { STATE.selectedPhotoIds[p.id] = true; }); }
  draw();
}

function toggleEventExpand(evId) {
  if (STATE.expandedEvIds[evId]) delete STATE.expandedEvIds[evId];
  else STATE.expandedEvIds[evId] = true;
  draw();
}

// ─── Universal code resolver (Find My Photos code entry) ─────────────────────
async function resolveCode(raw) {
  const code = raw.trim().toUpperCase().replace(/\s/g, '');
  if (!code) return;

  // Check event codes
  const ev = STATE.events.find(ev => {
    const stored = (ev.accessCode || '').toUpperCase();
    return stored === code || stored.replace('-','') === code.replace('-','');
  });
  if (ev) {
    STATE.unlockedEvents[ev.id] = true;
    STATE.curEvt = ev; STATE.view = 'gallery'; STATE.filter = 'All';
    toast('✓ Album unlocked — clean downloads available');
    if (window.switchTab) window.switchTab('deliveries');
    draw(); return;
  }

  // Check photo codes
  let ph = STATE.photos.find(p => (p.photoCode||'').toUpperCase() === code);
  if (!ph) {
    // Try Firestore (photo might have been loaded before photoCode existed)
    try {
      const { db } = fb();
      const snap = await getDocs(query(collection(db,'gallery_photos'),orderBy('date','desc')));
      const all  = snap.docs.map(d=>({id:d.id,...d.data()}));
      ph = all.find(p => (p.photoCode||'').toUpperCase() === code);
      if (ph) {
        // Merge into state
        const exists = STATE.photos.find(x => x.id === ph.id);
        if (!exists) STATE.photos = [ph, ...STATE.photos];
      }
    } catch(err) {}
  }
  if (ph) {
    STATE.unlockedPhotoIds[ph.id] = true;
    STATE.curPhoto = ph; STATE.view = 'photo'; STATE.showPay = false;
    // Also set curEvt so back-button works
    STATE.curEvt = STATE.events.find(ev => ev.id === ph.eventId) || null;
    toast('✓ Photo unlocked — clean download available');
    if (window.switchTab) window.switchTab('deliveries');
    draw(); return;
  }

  toast('Code not found — double check with your photographer', true);
}

function wmDownload(photo) {
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement('canvas');
    drawWatermarked(cv, photo.src, () => {
      cv.toBlob(b => {
        const u = URL.createObjectURL(b), a = document.createElement('a');
        a.download = `${photo.title}_preview_moto___pov.jpg`;
        a.href = u; a.click();
        setTimeout(() => URL.revokeObjectURL(u), 1000);
      }, 'image/jpeg', .97);
    });
  };
  img.src = photo.src;
  toast('Downloading watermarked preview...');
}

// ─── Clean download (admin or post-purchase) ─────────────────────────────────
function cleanDownload(photo) {
  const a = document.createElement('a');
  a.download = `${photo.title}_clean.jpg`;
  a.href = photo.src; a.click();
}

// ─── Stripe purchase ─────────────────────────────────────────────────────────
function startCheckout(photo) {
  if (!STATE.cfg.stripeLink) {
    toast('Payments not configured yet — DM @moto___pov to buy.', true);
    return;
  }
  localStorage.setItem(PENDING_KEY, JSON.stringify({
    type: 'photo', photoId: photo.id, title: photo.title, price: photo.price, ts: Date.now()
  }));
  const url = new URL(STATE.cfg.stripeLink);
  url.searchParams.set('client_reference_id', photo.id);
  window.location.href = url.toString();
}

function startAlbumCheckout(evt, evtPhotos) {
  if (!STATE.cfg.stripeLink) { toast('Payments not set up — DM @moto___pov to buy the album.', true); return; }
  const albumPrice = evt.albumPrice
    || STATE.cfg.defaultAlbumPrice
    || Math.round(evtPhotos.reduce((s, p) => s + (p.price || STATE.cfg.defaultPrice || 25), 0) * 0.7);
  localStorage.setItem(PENDING_KEY, JSON.stringify({
    type: 'album', eventId: evt.id, eventName: evt.name,
    photoIds: evtPhotos.map(p => p.id), price: albumPrice, ts: Date.now(),
  }));
  const url = new URL(STATE.cfg.stripeLink);
  url.searchParams.set('client_reference_id', 'album_' + evt.id);
  window.location.href = url.toString();
}

async function resolvePurchase(sessionId) {
  setState({ dlLoading: true, dlError: null, dlPhoto: null, dlAlbum: null });
  let pending = null;
  try { pending = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null'); } catch(e) {}

  if (!pending) {
    setState({ dlLoading: false, dlError: "We couldn't link this payment to a file in this browser. DM @moto___pov on Instagram with your Stripe receipt." });
    return;
  }

  // ── ALBUM purchase ──────────────────────────────────────────────────────────
  if (pending.type === 'album') {
    try {
      const { db } = fb();
      let evtPhotos = pending.photoIds?.length
        ? STATE.photos.filter(p => pending.photoIds.includes(p.id))
        : STATE.photos.filter(p => p.eventId === pending.eventId);
      if (!evtPhotos.length) {
        const snap = await getDocs(query(collection(db,'gallery_photos'),orderBy('date','desc')));
        evtPhotos = snap.docs.map(d=>({id:d.id,...d.data()})).filter(p=>p.eventId===pending.eventId);
      }
      if (!evtPhotos.length) {
        setState({ dlLoading:false, dlError:'Album photos not found. DM @moto___pov with your receipt.' });
        return;
      }
      addDoc(collection(db,'purchases'),{
        sessionId, type:'album', eventId:pending.eventId, eventName:pending.eventName,
        photoCount:evtPhotos.length, amountAUD:pending.price, purchasedAt:new Date().toISOString()
      }).catch(()=>{});
      localStorage.removeItem(PENDING_KEY);
      setState({ dlLoading:false, dlAlbum:{ photos:evtPhotos, name:pending.eventName, price:pending.price } });
    } catch(e) {
      setState({ dlLoading:false, dlError:'Error loading album. DM @moto___pov with your receipt.' });
    }
    return;
  }

  // ── SINGLE PHOTO purchase (type === 'photo') ───────────────────────────────────────────────────

  // NOTE: Stripe payment verification requires a server (Cloud Function or
  // webhook → Firestore flag). Stripe's REST API blocks direct browser calls
  // (CORS), so we use same-browser trust: if Stripe redirected back with a
  // session_id, the buyer almost certainly completed checkout. Log the
  // purchase event for your records, and the manual-DM fallback handles the
  // rare cross-browser case.

  // Fetch clean photo from Firestore
  try {
    const { db } = fb();
    const snap = await getDoc(doc(db, 'gallery_photos', pending.photoId));
    if (!snap.exists()) {
      setState({ dlLoading: false, dlError: 'Photo not found. DM @moto___pov with your receipt.' });
      return;
    }
    const photo = { id: snap.id, ...snap.data() };
    // Log purchase (best-effort)
    addDoc(collection(db, 'purchases'), {
      sessionId, photoId: photo.id, photoTitle: photo.title,
      amountAUD: pending.price, purchasedAt: new Date().toISOString()
    }).catch(() => {});
    localStorage.removeItem(PENDING_KEY);
    setState({ dlLoading: false, dlPhoto: photo });
  } catch(e) {
    setState({ dlLoading: false, dlError: 'Error loading photo. DM @moto___pov with your receipt.' });
  }
}

// ─── Upload photos ────────────────────────────────────────────────────────────
async function uploadFiles(files, eventId) {
  const chosenEventId = eventId || STATE.selectedEventId || document.getElementById('up-event')?.value;
  if (!chosenEventId) return toast('Pick an event first!', true);
  const imgs = Array.from(files).filter(f => f.type.startsWith('image/'));
  if (!imgs.length) return toast('Images only (JPEG, PNG, HEIC, WebP)', true);

  setState({ uploading: true, upProgress: [0, imgs.length] });
  const { db } = fb();

  for (let i = 0; i < imgs.length; i++) {
    setState({ upProgress: [i + 1, imgs.length] });
    try {
      const src = await compressImage(imgs[i]);
      const id  = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const photoCode = 'PH-' + Math.random().toString(36).slice(2,6).toUpperCase();
      await setDoc(doc(db, 'gallery_photos', id), {
        id,
        title:     imgs[i].name.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' '),
        eventId:   chosenEventId,
        price:     STATE.cfg.defaultPrice || 25,
        date:      new Date().toISOString(),
        photoCode,
        src,
      });
      STATE.photos = [{ id, title: imgs[i].name.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' '), eventId: chosenEventId, price: STATE.cfg.defaultPrice || 25, date: new Date().toISOString(), photoCode, src }, ...STATE.photos];
    } catch(e) {
      toast(`Failed on "${imgs[i].name}": ${e.message}`, true);
    }
  }
  setState({ uploading: false, upProgress: [0, 0] });
  toast(`${imgs.length} photo${imgs.length !== 1 ? 's' : ''} uploaded!`);
}

// ─── Firebase CRUD helpers ────────────────────────────────────────────────────
async function createEvent(name, date) {
  const { db } = fb();
  const id = 'ev-' + Date.now().toString(36);

  try {
    const accessCode = generateCode();
    await setDoc(doc(db, 'gallery_events', id), { id, name, date, accessCode });
  } catch (err) {
    console.error('Create event failed:', err);
    toast('Event creation is currently blocked by Firestore permissions.', true);
    throw err;
  }

  STATE.selectedEventId = id;
  STATE.events = [{ id, name, date, accessCode: STATE.events[0]?.accessCode || '' }, ...STATE.events].sort((a,b)=>new Date(b.date)-new Date(a.date));
  // reload events to pick up generated code
  const _evSnap = await getDocs(query(collection(db,'gallery_events'),orderBy('date','desc'))).catch(()=>null);
  if (_evSnap) STATE.events = _evSnap.docs.map(d=>({id:d.id,...d.data()}));
  draw();
  return id;
}

async function deleteEvent(id) {
  const { db } = fb();
  const evPhotos = STATE.photos.filter(p => p.eventId === id);
  if (!confirm(`Delete event + ${evPhotos.length} photo${evPhotos.length!==1?'s':''}? This can't be undone.`)) return;
  for (const p of evPhotos) await deleteDoc(doc(db, 'gallery_photos', p.id)).catch(()=>{});
  await deleteDoc(doc(db, 'gallery_events', id));
  if (STATE.selectedEventId === id) STATE.selectedEventId = '';
  STATE.events = STATE.events.filter(e => e.id !== id);
  STATE.photos = STATE.photos.filter(p => p.eventId !== id);
  draw();
  toast('Event deleted');
}

async function deletePhoto(id) {
  const { db } = fb();
  if (!confirm('Delete this photo? This can\'t be undone.')) return;
  await deleteDoc(doc(db, 'gallery_photos', id));
  STATE.photos = STATE.photos.filter(p => p.id !== id);
  if (STATE.curPhoto?.id === id) setState({ curPhoto: null, view: 'gallery' });
  else draw();
  toast('Photo deleted');
}

async function saveCfg(cfg) {
  await setDoc(doc(fb().db, 'gallery_config', 'settings'), cfg);
  STATE.cfg = cfg;
  toast('Settings saved!');
  setState({ view: 'admin' });
}

async function boot() {
  const { db, auth } = fb();

  try {
    // Load config (public read — needed for Stripe link for anonymous buyers)
    const cfgSnap = await getDoc(doc(db, 'gallery_config', 'settings')).catch(() => null);
    if (cfgSnap?.exists()) STATE.cfg = { ...STATE.cfg, ...cfgSnap.data() };

    // Load events
    const evSnap = await getDocs(query(collection(db, 'gallery_events'), orderBy('date', 'desc'))).catch(() => null);
    if (evSnap) STATE.events = evSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Load photos (metadata + compressed src)
    const phSnap = await getDocs(query(collection(db, 'gallery_photos'), orderBy('date', 'desc'))).catch(() => null);
    if (phSnap) STATE.photos = phSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.error('Gallery boot failed:', err);
  }

  // Auth listener
  onAuthStateChanged(auth, user => {
    STATE.admin = user;
    if (user) loadBookings();
    draw();
  });

  // Auto-open event from ?event=ev-xxx shareable link
  const _evParam = new URLSearchParams(window.location.search).get('event');
  if (_evParam) {
    const _targetEv = STATE.events.find(ev => ev.id === _evParam);
    if (_targetEv) { STATE.curEvt = _targetEv; STATE.view = 'gallery'; STATE.filter = 'All'; }
  }
}

async function loadBookings() {
  const snap = await getDocs(query(collection(fb().db, 'bookings'), orderBy('createdAt', 'desc'))).catch(() => null);
  if (snap) { STATE.bookings = snap.docs.map(d => ({ id: d.id, ...d.data() })); draw(); }
}

// ─── Stripe return detection on page load ────────────────────────────────────
const _params = new URLSearchParams(window.location.search);
const _sid    = _params.get('session_id');
if (_sid) {
  window.history.replaceState({}, '', window.location.pathname + '#find-my-photos');
  window.switchTab('deliveries');
  STATE.view = 'download';
  waitFb().then(() => resolvePurchase(_sid));
}

// ─── HTML helpers ─────────────────────────────────────────────────────────────
const e = (s) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const fmtDate = (d) => new Date(d).toLocaleDateString('en-AU',{day:'numeric',month:'short',year:'numeric'});
const fmtDateLong = (d) => new Date(d).toLocaleDateString('en-AU',{weekday:'long',day:'numeric',month:'long',year:'numeric'});

// ─── DRAW — re-renders the entire delivery portal ────────────────────────────
function draw() {
  const S = STATE;
  const isAdmin = !!S.admin;

  // toast
  const toastHtml = S.toast ? `
    <div style="position:fixed;bottom:28px;left:50%;transform:translateX(-50%);z-index:999;
      background:${S.toast.isErr?'#2a0500':'#111'};
      border:1px solid ${S.toast.isErr?RED:'#2a2a2a'};
      color:${S.toast.isErr?'#ff6644':'#fff'};
      padding:12px 24px;border-radius:8px;font-size:13px;font-weight:500;
      letter-spacing:.04em;max-width:90vw;pointer-events:none;
      box-shadow:0 8px 32px rgba(0,0,0,.7);animation:fadeIn .2s ease;">
      ${e(S.toast.msg)}
    </div>` : '';

  // top nav inside portal
  const portalNav = `
  <div style="display:flex;align-items:center;justify-content:space-between;
    padding:14px 28px;border-bottom:1px solid #141414;margin-bottom:28px;flex-wrap:wrap;gap:12px;">
    <div style="display:flex;align-items:center;gap:14px;">
      <button onclick="setView('events')" style="background:none;border:none;cursor:pointer;
        font-family:${FD};font-weight:900;font-size:17px;letter-spacing:.12em;
        color:${S.view==='events'?'#fff':'#4a4a4a'};">
        STORE PORTAL
      </button>
      ${(S.view==='gallery'||S.view==='photo')&&S.curEvt?`
        <span style="color:#2a2a2a;font-size:18px;">›</span>
        <button onclick="setView('gallery')" style="background:none;border:none;cursor:pointer;
          font-family:${FD};font-weight:900;font-size:15px;letter-spacing:.1em;
          color:${S.view==='gallery'?'#fff':'#4a4a4a'};text-transform:uppercase;">
          ${e(S.curEvt.name)}
        </button>` : ''}
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      ${isAdmin ? `
        <button onclick="setView(${['admin','bookings','settings'].includes(S.view)?`'events'`:`'admin'`})"
          style="background:${['admin','bookings','settings'].includes(S.view)?RED:'none'};
          color:#fff;border:${['admin','bookings','settings'].includes(S.view)?'none':'1px solid #1e1e1e'};
          border-radius:100px;padding:7px 16px;font-size:11px;font-weight:600;
          letter-spacing:.09em;text-transform:uppercase;cursor:pointer;">
          ${['admin','bookings','settings'].includes(S.view)?'← Exit Admin':'Admin Panel'}
        </button>
        ${S.view==='admin'?`
          <button onclick="setView('bookings');loadBk()" style="background:#161616;border:1px solid #1e1e1e;
            color:#9a9a9a;border-radius:100px;padding:7px 14px;font-size:11px;cursor:pointer;
            letter-spacing:.08em;text-transform:uppercase;position:relative;">
            Bookings${S.bookings.length?`<span style="position:absolute;top:-4px;right:-4px;background:${RED};color:#fff;border-radius:50%;width:16px;height:16px;font-size:9px;display:flex;align-items:center;justify-content:center;font-weight:700;">${S.bookings.length}</span>`:''}
          </button>
          <button onclick="setView('settings')" style="background:none;border:1px solid #1e1e1e;
            color:#9a9a9a;border-radius:100px;padding:7px 14px;font-size:11px;cursor:pointer;
            letter-spacing:.08em;text-transform:uppercase;">⚙ Settings</button>`:''}
        <button onclick="doLogout()" style="background:none;border:none;color:#4a4a4a;
          font-size:11px;cursor:pointer;padding:0 6px;letter-spacing:.06em;">✕ Logout</button>
      ` : `
        <button onclick="setView('login')" style="background:none;border:1px solid #1e1e1e;
          color:#9a9a9a;border-radius:100px;padding:7px 16px;font-size:11px;
          letter-spacing:.09em;text-transform:uppercase;cursor:pointer;">
          Admin Login
        </button>
      `}
    </div>
  </div>`;

  let content = '';

  // ── EVENTS VIEW ──────────────────────────────────────────────────────────
  if (S.view === 'events') {
    const filtered = S.events.filter(ev => {
      const q = S.eventSearch.toLowerCase();
      if (!q) return true;
      return ev.name.toLowerCase().includes(q) || fmtDate(ev.date).toLowerCase().includes(q);
    });
    const cards = filtered.map(ev => {
      const cover = S.photos.find(p => p.eventId === ev.id)?.src || '';
      const count = S.photos.filter(p => p.eventId === ev.id).length;
      const placeholderStyle = 'width:100%;height:180px;background:#0f0f0f;display:flex;align-items:center;justify-content:center;color:#2a2a2a;font-family:'+FD+';font-size:15px;text-transform:uppercase;letter-spacing:.1em;';
      return `
      <button onclick="openEvent('${ev.id}')" style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:10px;overflow:hidden;cursor:pointer;text-align:left;padding:0;display:block;width:100%;transition:border-color .2s,transform .2s;">
        ${cover
          ? `<div style="width:100%;height:180px;overflow:hidden;position:relative;">
               <canvas id="cover-${ev.id}" style="width:100%;height:100%;object-fit:cover;display:block;"></canvas>
             </div>`
          : `<div style="${placeholderStyle}">No photos yet</div>`}
        <div style="padding:14px 16px;">
          <div style="font-size:10px;font-weight:500;letter-spacing:.2em;text-transform:uppercase;color:${RED};margin-bottom:4px;">${fmtDate(ev.date)}</div>
          <div style="font-family:${FD};font-weight:900;font-size:20px;text-transform:uppercase;line-height:1.05;margin-bottom:4px;">${e(ev.name)}</div>
          <div style="color:#9a9a9a;font-size:12px;">${count} photo${count!==1?'s':''}</div>
        </div>
      </button>`;
    }).join('');

    content = `
      <div style="max-width:1200px;margin:0 auto;padding:10px 28px 80px;">
        <div style="margin-bottom:28px;">
          <div style="font-size:10px;font-weight:600;letter-spacing:.24em;text-transform:uppercase;color:${RED};margin-bottom:8px;">Find My Photos</div>
          <h1 style="font-family:${FD};font-weight:900;font-size:clamp(34px,5vw,62px);text-transform:uppercase;line-height:.92;letter-spacing:-.01em;margin-bottom:10px;">Your Photos,<br>Your Way.</h1>
          <p style="color:#9a9a9a;font-size:14px;max-width:500px;line-height:1.65;margin-bottom:20px;">Got a code from your photographer? Enter it to unlock clean downloads — completely free. Or browse the events below and download watermarked previews.</p>

          <!-- Universal code entry -->
          <div style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:14px;padding:20px 22px;margin-bottom:18px;max-width:520px;">
            <div style="font-size:11px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#4a4a4a;margin-bottom:10px;">Enter your code</div>
            <div style="display:flex;gap:8px;">
              <input id="universal-code" type="text" placeholder="e.g. MXPK-7R3N or PH-A3F7"
                maxlength="12"
                onkeydown="if(event.key==='Enter')resolveCode(this.value)"
                style="flex:1;background:#161616;border:1px solid #1e1e1e;border-radius:8px;
                  padding:11px 16px;color:#fff;font-size:14px;font-family:monospace;font-weight:600;
                  letter-spacing:.1em;text-transform:uppercase;outline:none;transition:border-color .2s;">
              <button onclick="resolveCode(document.getElementById('universal-code').value)"
                style="background:${RED};color:#fff;border:none;border-radius:8px;padding:11px 22px;
                  font-size:13px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;
                  cursor:pointer;white-space:nowrap;font-family:'Inter',sans-serif;">
                Unlock →
              </button>
            </div>
            <div style="margin-top:8px;font-size:11px;color:#4a4a4a;">
              Album code unlocks the whole gallery · Photo code unlocks a single image
            </div>
          </div>

          <input type="search" value="${e(S.eventSearch)}" placeholder="Or search events by name or date"
            oninput="STATE.eventSearch=this.value;draw()"
            style="background:#161616;border:1px solid #1e1e1e;border-radius:100px;padding:10px 18px;
              color:#fff;font-size:14px;width:100%;max-width:360px;outline:none;font-family:'Inter',sans-serif;">
        </div>
        ${S.events.length === 0
          ? `<div style="text-align:center;padding:80px 24px;border:1px dashed #1e1e1e;border-radius:12px;">
               <div style="font-family:${FD};font-weight:900;font-size:26px;text-transform:uppercase;color:#2a2a2a;margin-bottom:8px;">No events yet</div>
               <div style="color:#2a2a2a;font-size:13px;">Log in as admin to create events and upload photos.</div>
             </div>`
          : filtered.length === 0
            ? `<div style="text-align:center;padding:60px;color:#4a4a4a;">
                 <div style="font-family:${FD};font-weight:900;font-size:22px;text-transform:uppercase;margin-bottom:8px;">No matching events</div>
               </div>`
            : `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:20px;">${cards}</div>`
        }
      </div>`;
  }

  // ── GALLERY VIEW ─────────────────────────────────────────────────────────
  else if (S.view === 'gallery') {
    const ev = S.curEvt;
    const evPhotos = S.photos.filter(p => p.eventId === ev?.id);
    const cats = ['All', ...new Set(evPhotos.map(p => p.category).filter(Boolean))];
    const visible = S.filter === 'All' ? evPhotos : evPhotos.filter(p => p.category === S.filter);

    content = `
      <div style="max-width:1200px;margin:0 auto;padding:10px 28px 80px;">
        <div style="margin-bottom:20px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <div>
            <button onclick="setView('events')" style="background:none;border:1px solid #1e1e1e;color:#9a9a9a;border-radius:100px;padding:6px 12px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;margin-bottom:10px;">
              ← Back to Events
            </button>
            <div style="font-size:10px;font-weight:600;letter-spacing:.24em;text-transform:uppercase;color:${RED};margin-bottom:6px;">Event Gallery</div>
            <h2 style="font-family:${FD};font-weight:900;font-size:clamp(28px,4.2vw,48px);text-transform:uppercase;line-height:.92;margin-bottom:3px;">${ev?e(ev.name):'Event'}</h2>
            <p style="color:#9a9a9a;font-size:13px;">${ev?fmtDateLong(ev.date):''} · ${evPhotos.length} photo${evPhotos.length!==1?'s':''}</p>
          </div>
          ${cats.length>1?`<div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${cats.map(c=>`<button onclick="STATE.filter='${c}';draw()" style="background:${S.filter===c?RED:'none'};
              color:${S.filter===c?'#fff':'#9a9a9a'};border:1px solid ${S.filter===c?RED:'#1e1e1e'};
              border-radius:100px;padding:6px 12px;font-size:11px;cursor:pointer;
              letter-spacing:.08em;text-transform:uppercase;">${c}</button>`).join('')}
          </div>`:''}
        </div>
        ${evPhotos.length > 0 ? `
        <!-- Code entry / unlock panel (shown only when event has a code and not yet unlocked) -->
        ${!isUnlocked(S.curEvt?.id) && S.curEvt?.accessCode ? `
        <div style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:10px;padding:16px 18px;margin-bottom:12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <div style="flex:1;min-width:200px;">
            <div style="font-size:10px;font-weight:600;letter-spacing:.18em;text-transform:uppercase;color:#4a4a4a;margin-bottom:6px;">Have an access code?</div>
            <div style="font-size:13px;color:#9a9a9a;line-height:1.5;">Your photographer gave you a code to unlock free clean downloads for this album.</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <input id="code-input-${S.curEvt.id}" type="text" placeholder="e.g. MXPK-7R3N" maxlength="9"
              onkeydown="if(event.key==='Enter')verifyCode('${S.curEvt.id}')"
              style="background:#161616;border:1px solid #1e1e1e;border-radius:8px;padding:9px 14px;
                color:#fff;font-size:13px;font-family:monospace;font-weight:600;letter-spacing:.12em;
                text-transform:uppercase;width:150px;outline:none;transition:border-color .2s;">
            <button onclick="verifyCode('${S.curEvt.id}')"
              style="background:${RED};color:#fff;border:none;border-radius:8px;padding:9px 18px;
                font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;">
              Unlock
            </button>
          </div>
        </div>` : ''}

        <!-- Album action bar -->
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;
          padding:14px 18px;background:#0f0f0f;border:1px solid #1e1e1e;border-radius:10px;margin-bottom:16px;">
          <div>
            <div style="font-size:10px;font-weight:600;letter-spacing:.2em;text-transform:uppercase;color:#4a4a4a;margin-bottom:2px;">Full Album · ${evPhotos.length} photo${evPhotos.length!==1?'s':''}</div>
            ${isUnlocked(S.curEvt?.id) ? `<div style="font-size:11px;color:#00c864;font-weight:500;">✓ Unlocked — clean downloads available</div>` : ''}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button onclick="doAlbumWmDl()"
              style="background:none;border:1px solid #1e1e1e;color:#9a9a9a;border-radius:100px;
                padding:8px 16px;font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;">
              ↓ Free (Watermarked)
            </button>
            ${isUnlocked(S.curEvt?.id)
              ? `<button onclick="doAlbumCleanAdminDl()"
                  style="background:${RED};color:#fff;border:none;border-radius:100px;
                    padding:8px 16px;font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;">
                  ↓ Download Clean Album
                </button>`
              : `<button onclick="doAlbumBuy()"
                  style="background:#fff;color:#070707;border:none;border-radius:100px;
                    padding:8px 16px;font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;">
                  Buy Clean Album →
                </button>`
            }
            ${isAdmin ? `<button onclick="doCopyAlbumLink()" title="Share this event link with the client"
                style="background:#161616;color:#9a9a9a;border:1px solid #1e1e1e;border-radius:100px;
                  padding:8px 14px;font-size:11px;cursor:pointer;">🔗 Share Link</button>` : ''}
          </div>
        </div>` : ''}

        ${evPhotos.length === 0
          ? `<div style="text-align:center;padding:80px;border:1px dashed #1e1e1e;border-radius:12px;color:#4a4a4a;">
               <div style="font-family:${FD};font-weight:900;font-size:24px;text-transform:uppercase;margin-bottom:8px;">No photos yet</div>
               <div style="font-size:13px;">Photos will appear here once uploaded.</div>
             </div>`
          : `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px;">
               ${visible.map(p=>`
                 <div onclick="openPhoto('${p.id}')"
                   style="cursor:pointer;border-radius:8px;background:#0f0f0f;border:1px solid #1e1e1e;overflow:hidden;display:block;">
                   <canvas id="ph-${p.id}" style="width:100%;display:block;"></canvas>
                   <div style="padding:10px 12px;">
                     <div style="font-size:9px;font-weight:600;letter-spacing:.18em;text-transform:uppercase;color:${RED};margin-bottom:2px;">${e(p.category||'Photo')}</div>
                     <div style="font-family:${FD};font-weight:900;font-size:16px;text-transform:uppercase;line-height:1.05;">${e(p.title)}</div>
                   </div>
                 </div>`).join('')}
             </div>`
        }
      </div>`;
  }

  // ── PHOTO DETAIL VIEW ────────────────────────────────────────────────────
  else if (S.view === 'photo') {
    const p = S.curPhoto;
    content = p ? `
      <div style="max-width:1060px;margin:0 auto;padding:10px 28px 80px;animation:fadeIn .3s ease;">
        <button onclick="setView('gallery')" style="background:none;border:none;color:#9a9a9a;
          font-size:12px;cursor:pointer;letter-spacing:.1em;text-transform:uppercase;
          margin-bottom:28px;padding:0;display:flex;align-items:center;gap:6px;">← Back to Gallery</button>

        <div style="background:#161616;border-radius:10px;overflow:hidden;margin-bottom:28px;
          display:flex;justify-content:center;align-items:center;min-height:40vh;">
          <canvas id="detail-canvas" style="width:100%;max-height:72vh;object-fit:contain;display:block;"></canvas>
        </div>

        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:20px;flex-wrap:wrap;margin-bottom:20px;">
          <div>
            <div style="font-size:10px;font-weight:600;letter-spacing:.2em;text-transform:uppercase;color:${RED};margin-bottom:6px;">${e(p.category||'Photo')}</div>
            <h2 style="font-family:${FD};font-weight:900;font-size:clamp(24px,3.5vw,42px);text-transform:uppercase;line-height:.95;letter-spacing:-.01em;">${e(p.title)}</h2>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
            <button onclick="doWmDownload()" style="background:none;border:1px solid #1e1e1e;color:#9a9a9a;
              border-radius:100px;padding:10px 16px;font-size:12px;font-weight:500;
              letter-spacing:.07em;text-transform:uppercase;cursor:pointer;">
              Free Preview
            </button>
            ${isAdmin
              ? `<button onclick="doCleanDownload()" style="background:${RED};color:#fff;border:none;border-radius:100px;padding:10px 16px;font-size:12px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;cursor:pointer;">Clean Download</button>`
              : isPhotoUnlocked(p)
                ? `<button onclick="doCleanFree()" style="background:${RED};color:#fff;border:none;border-radius:100px;padding:10px 16px;font-size:12px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;cursor:pointer;">↓ Download Clean (Free)</button>`
                : `<button onclick="STATE.showPay=!STATE.showPay;draw()" style="background:#fff;color:#070707;border:none;border-radius:100px;padding:10px 16px;font-size:12px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;cursor:pointer;">Buy Clean · $${p.price}</button>`
            }
          </div>
        </div>

        ${S.showPay && !isAdmin ? `
          <div style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:12px;padding:32px 36px;margin-bottom:24px;animation:fadeIn .25s ease;">
            <div style="display:flex;align-items:baseline;gap:10px;margin-bottom:16px;">
              <div style="font-family:${FD};font-weight:900;font-size:52px;line-height:1;">$${p.price}</div>
              <div style="color:#9a9a9a;font-size:13px;">AUD · full resolution · no watermark</div>
            </div>
            ${STATE.cfg.stripeLink ? `
              <div style="background:#161616;border-radius:8px;padding:14px 18px;margin-bottom:20px;font-size:13px;color:#9a9a9a;line-height:1.7;">
                <strong style="color:#fff;display:block;margin-bottom:4px;">Instant download after payment</strong>
                You'll be redirected to a secure Stripe checkout. After payment you'll be brought straight back here with your download link.
              </div>
              <button onclick="doCheckout()" style="background:${RED};color:#fff;border:none;border-radius:8px;padding:14px 36px;font-weight:600;font-size:14px;letter-spacing:.07em;text-transform:uppercase;cursor:pointer;">
                Pay $${p.price} AUD →
              </button>
            ` : `
              <div style="background:#161616;border-radius:8px;padding:16px 20px;margin-bottom:20px;font-size:13px;color:#9a9a9a;line-height:1.75;">
                <strong style="color:#fff;display:block;margin-bottom:5px;">How to buy:</strong>
                DM <strong style="color:#fff;">@moto___pov on Instagram</strong>${STATE.cfg.payEmail?` or email <strong style="color:#fff;">${STATE.cfg.payEmail}</strong>`:''} and I'll send a payment link — clean file delivered once confirmed.
              </div>
              <a href="https://www.instagram.com/moto___pov/" target="_blank"
                style="background:#161616;color:#9a9a9a;text-decoration:none;border:1px solid #1e1e1e;border-radius:8px;padding:13px 24px;font-size:13px;letter-spacing:.07em;text-transform:uppercase;display:inline-block;">
                @moto___pov on Instagram
              </a>
            `}
          </div>` : ''}

        <div style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:8px;padding:14px 16px;color:#9a9a9a;font-size:12px;line-height:1.6;">
          Preview downloads include the watermark. Clean files are available for purchase and are delivered in higher quality.
        </div>
      </div>` : '';
  }

  // ── DOWNLOAD VIEW (post-Stripe return) ───────────────────────────────────
  else if (S.view === 'download') {
    content = `
      <div style="max-width:560px;margin:0 auto;padding:60px 28px;text-align:center;animation:fadeIn .3s ease;">
        <div style="font-family:${FD};font-weight:900;font-size:14px;letter-spacing:.2em;color:${RED};margin-bottom:16px;">PAYMENT RETURN</div>
        ${S.dlLoading ? `
          <div style="font-family:${FD};font-weight:900;font-size:40px;text-transform:uppercase;margin-bottom:16px;">Verifying…</div>
          <div style="width:36px;height:36px;border:2px solid ${RED};border-top-color:transparent;border-radius:50%;animation:spin .8s linear infinite;margin:0 auto 16px;"></div>
          <div style="color:#9a9a9a;font-size:13px;">Confirming your payment…</div>
        ` : S.dlPhoto ? `
          <div style="font-family:${FD};font-weight:900;font-size:clamp(32px,5vw,52px);text-transform:uppercase;line-height:.93;margin-bottom:8px;">Your photo is ready.</div>
          <div style="color:#9a9a9a;font-size:14px;margin-bottom:24px;">${e(S.dlPhoto.title)}</div>
          <div style="background:#161616;border-radius:10px;overflow:hidden;margin:0 auto 24px;max-width:400px;">
            <canvas id="dl-canvas" style="width:100%;display:block;"></canvas>
          </div>
          <p style="color:#9a9a9a;font-size:14px;line-height:1.7;margin-bottom:28px;">
            Click below to download your full-resolution clean file — no watermark.
          </p>
          <a id="dl-link" download="${e(S.dlPhoto.title)}_clean.jpg" href="${S.dlPhoto.src}"
            style="display:inline-block;background:${RED};color:#fff;text-decoration:none;
              border-radius:100px;padding:16px 40px;font-weight:700;font-size:14px;
              letter-spacing:.08em;text-transform:uppercase;margin-bottom:20px;">
            Download Clean File →
          </a>
          <p style="color:#4a4a4a;font-size:12px;">
            <a href="https://www.instagram.com/moto___pov/" target="_blank" style="color:#4a4a4a;">@moto___pov</a> for more
          </p>
        ` : S.dlAlbum ? `
          <div style="font-family:${FD};font-weight:900;font-size:clamp(28px,5vw,48px);text-transform:uppercase;line-height:.93;margin-bottom:8px;">Your album is ready.</div>
          <div style="color:#9a9a9a;font-size:14px;margin-bottom:20px;">${e(S.dlAlbum.name)} · ${S.dlAlbum.photos.length} photos</div>
          <div style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:12px;padding:20px 24px;margin-bottom:24px;text-align:left;">
            <div style="font-size:11px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#4a4a4a;margin-bottom:10px;">What you get</div>
            <div style="font-size:14px;color:#fff;line-height:2;">
              ✓ ${S.dlAlbum.photos.length} full-resolution photos<br>
              ✓ No watermarks<br>
              ✓ Delivered as a single ZIP file
            </div>
          </div>
          <button id="dl-album-btn" onclick="doAlbumCleanPaidDl()"
            style="display:block;width:100%;background:${RED};color:#fff;border:none;border-radius:100px;
              padding:18px 40px;font-weight:700;font-size:15px;letter-spacing:.08em;
              text-transform:uppercase;cursor:pointer;margin-bottom:20px;">
            ↓ Download Clean Album ZIP
          </button>
          <p style="color:#4a4a4a;font-size:12px;">
            <a href="https://www.instagram.com/moto___pov/" target="_blank" style="color:#4a4a4a;">@moto___pov</a> on Instagram
          </p>
        ` : S.dlError ? `
          <div style="font-family:${FD};font-weight:900;font-size:30px;text-transform:uppercase;margin-bottom:16px;color:${RED};">Couldn't verify automatically</div>
          <div style="background:rgba(255,50,0,.08);border:1px solid rgba(255,50,0,.2);border-radius:8px;
            padding:16px 20px;margin-bottom:24px;color:#9a9a9a;font-size:13px;line-height:1.7;text-align:left;">
            ${e(S.dlError)}
          </div>
          <a href="https://www.instagram.com/moto___pov/" target="_blank"
            style="display:inline-block;background:#fff;color:#070707;text-decoration:none;
              border-radius:100px;padding:14px 32px;font-weight:600;font-size:13px;
              letter-spacing:.07em;text-transform:uppercase;">
            Message @moto___pov →
          </a>
        ` : ''}
      </div>`;
  }

  // ── LOGIN VIEW ───────────────────────────────────────────────────────────
  else if (S.view === 'login') {
    content = `
      <div style="display:flex;align-items:center;justify-content:center;min-height:60vh;padding:24px;">
        <div style="max-width:340px;width:100%;animation:fadeIn .3s ease;">
          <div style="text-align:center;margin-bottom:32px;">
            <div style="font-family:${FD};font-weight:900;font-size:44px;text-transform:uppercase;margin-bottom:6px;">Admin</div>
            <div style="color:#9a9a9a;font-size:13px;">Firebase Auth credentials</div>
          </div>
          <input id="li-email" type="email" placeholder="admin@email.com" autocomplete="email"
            style="width:100%;background:#161616;border:1px solid #1e1e1e;border-radius:6px;
              padding:12px 14px;color:#fff;font-size:14px;font-family:'Inter',sans-serif;outline:none;margin-bottom:10px;">
          <input id="li-pw" type="password" placeholder="Password"
            onkeydown="if(event.key==='Enter')doLogin()"
            style="width:100%;background:#161616;border:1px solid #1e1e1e;border-radius:6px;
              padding:12px 14px;color:#fff;font-size:14px;font-family:'Inter',sans-serif;outline:none;margin-bottom:8px;">
          <div id="li-err" style="color:${RED};font-size:12px;min-height:18px;margin-bottom:8px;"></div>
          <button onclick="doLogin()" style="width:100%;background:#fff;color:#070707;border:none;
            border-radius:8px;padding:14px;font-weight:600;font-size:14px;
            letter-spacing:.07em;text-transform:uppercase;cursor:pointer;margin-top:4px;
            font-family:'Inter',sans-serif;">Sign In</button>
          <button onclick="setView('events')" style="width:100%;background:none;border:1px solid #1e1e1e;
            color:#9a9a9a;border-radius:8px;padding:12px;font-size:12px;cursor:pointer;
            margin-top:10px;letter-spacing:.07em;text-transform:uppercase;font-family:'Inter',sans-serif;">
            Back to Gallery
          </button>
        </div>
      </div>`;
  }

  // ── ADMIN VIEW ───────────────────────────────────────────────────────────
  else if (S.view === 'admin') {
    const selCount  = Object.keys(S.selectedPhotoIds).length;
    const evOptions = S.events.map(ev => `<option value="${ev.id}" ${S.selectedEventId===ev.id?'selected':''}>${e(ev.name)} — ${fmtDate(ev.date)}</option>`).join('');

    // ── Tab bar ──────────────────────────────────────────────────────────────
    const tabs = `
      <div style="display:flex;gap:2px;margin-bottom:28px;background:#0a0a0a;border:1px solid #1e1e1e;border-radius:10px;padding:4px;width:fit-content;">
        ${['events','upload'].map(t=>`
          <button onclick="STATE.adminTab='${t}';draw()"
            style="background:${S.adminTab===t?'#161616':'none'};color:${S.adminTab===t?'#fff':'#4a4a4a'};
              border:none;border-radius:7px;padding:8px 20px;font-size:12px;font-weight:600;
              letter-spacing:.08em;text-transform:uppercase;cursor:pointer;transition:all .2s;">
            ${{events:'Events & Photos',upload:'Upload'}[t]}
          </button>`).join('')}
      </div>`;

    // ── EVENTS TAB ───────────────────────────────────────────────────────────
    const eventsTab = `
      <!-- Create Event -->
      <div style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:12px;padding:20px 22px;margin-bottom:20px;">
        <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.12em;color:#4a4a4a;margin-bottom:14px;">New Event</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          <input id="ev-name" placeholder="Event name" style="flex:2;min-width:180px;
            background:#161616;border:1px solid #1e1e1e;border-radius:8px;padding:10px 14px;
            color:#fff;font-size:14px;font-family:'Inter',sans-serif;outline:none;">
          <input id="ev-date" type="date" style="flex:1;min-width:130px;
            background:#161616;border:1px solid #1e1e1e;border-radius:8px;padding:10px 14px;
            color:#fff;font-size:14px;font-family:'Inter',sans-serif;outline:none;">
          <button onclick="doCreateEvent()" style="background:${RED};color:#fff;border:none;
            border-radius:8px;padding:10px 22px;font-weight:600;font-size:13px;
            cursor:pointer;white-space:nowrap;font-family:'Inter',sans-serif;">+ Create</button>
        </div>
      </div>

      ${S.events.length === 0 ? `
        <div style="text-align:center;padding:60px 24px;border:1px dashed #1e1e1e;border-radius:12px;color:#4a4a4a;">
          <div style="font-family:${FD};font-weight:900;font-size:22px;text-transform:uppercase;margin-bottom:8px;">No events yet</div>
          <div style="font-size:13px;">Create your first event above, then upload photos.</div>
        </div>
      ` : S.events.map(ev => {
        const evPhotos   = S.photos.filter(p => p.eventId === ev.id);
        const expanded   = !!S.expandedEvIds[ev.id];
        const evSelCount = evPhotos.filter(p => S.selectedPhotoIds[p.id]).length;
        const allSel     = evPhotos.length > 0 && evPhotos.every(p => S.selectedPhotoIds[p.id]);
        return `
        <div style="border:1px solid #1e1e1e;border-radius:12px;overflow:hidden;margin-bottom:12px;">
          <!-- Event header row -->
          <div style="background:#0f0f0f;padding:14px 18px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <!-- Left: name + date + count -->
            <div style="flex:1;min-width:0;">
              <div style="font-family:${FD};font-weight:900;font-size:20px;text-transform:uppercase;
                overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${e(ev.name)}</div>
              <div style="font-size:11px;color:#4a4a4a;margin-top:2px;">
                ${fmtDate(ev.date)} · ${evPhotos.length} photo${evPhotos.length!==1?'s':''}
              </div>
            </div>
            <!-- Middle: event code -->
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <div style="font-size:10px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:#4a4a4a;margin-right:4px;">Album Code</div>
              <code style="background:#161616;border:1px solid #2a2a2a;border-radius:6px;
                padding:4px 10px;font-size:12px;font-weight:700;letter-spacing:.14em;
                color:${RED};font-family:monospace;">${ev.accessCode||'—'}</code>
              ${ev.accessCode?`<button onclick="copyCode('${ev.accessCode}')"
                style="background:none;border:1px solid #2a2a2a;color:#9a9a9a;cursor:pointer;
                  font-size:10px;padding:3px 8px;border-radius:6px;">Copy</button>`:''}
              <button onclick="regenerateCode('${ev.id}')"
                style="background:none;border:1px solid #2a2a2a;color:#9a9a9a;cursor:pointer;
                  font-size:10px;padding:3px 8px;border-radius:6px;">↻</button>
            </div>
            <!-- Right: actions + expand -->
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <button onclick="copyAlbumLink('${ev.id}')"
                style="background:none;border:1px solid #2a2a2a;color:#9a9a9a;cursor:pointer;
                  font-size:10px;padding:4px 10px;border-radius:6px;">🔗 Share</button>
              <button onclick="delEvent('${ev.id}')"
                style="background:none;border:1px solid rgba(255,50,0,.25);color:${RED};
                  cursor:pointer;font-size:10px;padding:4px 10px;border-radius:6px;">Delete Event</button>
              <button onclick="toggleEventExpand('${ev.id}')"
                style="background:#161616;border:1px solid #2a2a2a;color:#fff;
                  cursor:pointer;font-size:14px;padding:4px 10px;border-radius:6px;
                  transition:transform .2s;${expanded?'transform:rotate(180deg)':''}">▾</button>
            </div>
          </div>

          <!-- Expanded: photo grid with selection -->
          ${expanded && evPhotos.length > 0 ? `
            <!-- Selection toolbar -->
            <div style="background:#0a0a0a;border-top:1px solid #1e1e1e;padding:10px 18px;
              display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <label style="display:flex;align-items:center;gap:7px;cursor:pointer;font-size:12px;color:#9a9a9a;">
                <input type="checkbox" ${allSel?'checked':''} onchange="selectAllInEvent('${ev.id}')"
                  style="accent-color:${RED};width:14px;height:14px;cursor:pointer;">
                Select all
              </label>
              ${evSelCount > 0 ? `
                <span style="font-size:12px;color:#fff;font-weight:500;">${evSelCount} selected</span>
                <button onclick="deleteSelectedPhotos()"
                  style="background:rgba(255,50,0,.12);border:1px solid rgba(255,50,0,.3);color:${RED};
                    cursor:pointer;font-size:11px;font-weight:600;padding:4px 12px;border-radius:6px;
                    letter-spacing:.06em;text-transform:uppercase;">Delete Selected</button>
              ` : ''}
            </div>
            <!-- Photo rows -->
            <div style="background:#070707;">
              ${evPhotos.map((p,i) => {
                const sel = !!S.selectedPhotoIds[p.id];
                return `
                <div style="display:flex;align-items:center;gap:12px;padding:10px 18px;
                  border-top:${i>0?'1px solid #111':'none'};
                  background:${sel?'rgba(255,50,0,.04)':'transparent'};">
                  <!-- Checkbox -->
                  <input type="checkbox" ${sel?'checked':''} onchange="togglePhotoSelect('${p.id}')"
                    style="accent-color:${RED};width:14px;height:14px;cursor:pointer;flex-shrink:0;">
                  <!-- Thumb -->
                  ${p.src
                    ? `<img src="${p.src}" style="width:52px;height:40px;object-fit:cover;border-radius:5px;flex-shrink:0;">`
                    : `<div style="width:52px;height:40px;background:#161616;border-radius:5px;flex-shrink:0;"></div>`}
                  <!-- Info -->
                  <div style="flex:1;min-width:0;">
                    <div style="font-weight:500;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#fff;">${e(p.title)}</div>
                    <div style="font-size:11px;color:#4a4a4a;margin-top:2px;">$${p.price} per clean download</div>
                  </div>
                  <!-- Photo code -->
                  <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                    <div style="font-size:10px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#4a4a4a;">Photo Code</div>
                    <code style="background:#0a0a0a;border:1px solid #2a2a2a;border-radius:5px;
                      padding:3px 8px;font-size:11px;font-weight:700;letter-spacing:.1em;
                      color:#9a9a9a;font-family:monospace;">${p.photoCode||'—'}</code>
                    ${p.photoCode?`<button onclick="copyCode('${p.photoCode}')"
                      style="background:none;border:1px solid #2a2a2a;color:#9a9a9a;cursor:pointer;
                        font-size:10px;padding:2px 7px;border-radius:5px;">Copy</button>`:''}
                  </div>
                  <!-- Actions -->
                  <div style="display:flex;gap:6px;flex-shrink:0;">
                    <button onclick="doAdminClean('${p.id}')"
                      style="background:none;border:1px solid #2a2a2a;color:#9a9a9a;
                        border-radius:6px;padding:4px 10px;font-size:10px;cursor:pointer;">↓ Clean</button>
                    <button onclick="delPhoto('${p.id}')"
                      style="background:none;border:1px solid rgba(255,50,0,.2);color:${RED};
                        border-radius:6px;padding:4px 10px;font-size:10px;cursor:pointer;">✕</button>
                  </div>
                </div>`;
              }).join('')}
            </div>
          ` : expanded && evPhotos.length === 0 ? `
            <div style="padding:24px;text-align:center;color:#4a4a4a;font-size:13px;border-top:1px solid #1e1e1e;">
              No photos in this event yet. Switch to the Upload tab to add some.
            </div>
          ` : ''}
        </div>`;
      }).join('')}
    `;

    // ── UPLOAD TAB ──────────────────────────────────────────────────────────
    const uploadTab = `
      ${S.events.length === 0 ? `
        <div style="text-align:center;padding:60px 24px;border:1px dashed #1e1e1e;border-radius:12px;color:#4a4a4a;">
          <div style="font-family:${FD};font-weight:900;font-size:22px;text-transform:uppercase;margin-bottom:8px;">No events yet</div>
          <div style="font-size:13px;">Switch to the Events tab to create one first.</div>
        </div>
      ` : `
        <!-- Step 1: Event -->
        <div style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:12px;padding:20px 22px;margin-bottom:16px;">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">
            <div style="width:22px;height:22px;background:${RED};color:#fff;border-radius:50%;
              display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0;">1</div>
            <div style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.1em;">Select Event</div>
          </div>
          <select id="up-event" onchange="STATE.selectedEventId=this.value" style="width:100%;
            background:#161616;border:1px solid #1e1e1e;border-radius:8px;padding:11px 14px;
            color:#fff;font-size:14px;font-family:'Inter',sans-serif;outline:none;cursor:pointer;">
            <option value="">— choose an event —</option>${evOptions}
          </select>
          ${S.selectedEventId ? `
            <div style="margin-top:10px;font-size:12px;color:#9a9a9a;">
              ✓ <strong style="color:#fff;">${e(S.events.find(ev=>ev.id===S.selectedEventId)?.name||'')}</strong>
              — photos will be added here
            </div>` : ''}
        </div>

        <!-- Step 2: Price -->
        <div style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:12px;padding:20px 22px;margin-bottom:16px;">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">
            <div style="width:22px;height:22px;background:${RED};color:#fff;border-radius:50%;
              display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0;">2</div>
            <div style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.1em;">Price Per Clean Download (AUD)</div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <span style="color:#4a4a4a;font-size:20px;">$</span>
            <input type="number" value="${S.cfg.defaultPrice||25}" min="1" max="999"
              onchange="STATE.cfg.defaultPrice=+this.value"
              style="width:100px;background:#161616;border:1px solid #1e1e1e;border-radius:8px;
                padding:10px 14px;color:#fff;font-size:18px;font-family:'Barlow Condensed',sans-serif;
                font-weight:700;outline:none;text-align:center;">
            <span style="font-size:12px;color:#4a4a4a;">per photo · applies to all uploaded in this session</span>
          </div>
        </div>

        <!-- Step 3: Drop zone -->
        <div style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:12px;padding:20px 22px;">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
            <div style="width:22px;height:22px;background:${RED};color:#fff;border-radius:50%;
              display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex-shrink:0;">3</div>
            <div style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.1em;">Upload Photos</div>
          </div>
          <!-- Outer div handles drag events; inner label handles click → file picker natively -->
          <div id="dropzone"
            ondragover="event.preventDefault();this.style.borderColor='${RED}';this.style.background='rgba(255,50,0,.04)'"
            ondragleave="this.style.borderColor='#2a2a2a';this.style.background='transparent'"
            ondrop="event.preventDefault();this.style.borderColor='#2a2a2a';this.style.background='transparent';handleDrop(event)"
            style="border:2px dashed #2a2a2a;border-radius:10px;overflow:hidden;transition:border-color .2s,background .2s;">
            <label for="file-input" style="display:block;padding:44px 24px;text-align:center;cursor:pointer;">
              <input id="file-input" type="file" accept="image/*,.heic,.heif" multiple
                style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;opacity:0;"
                onchange="handleFileInput(this.files)">
              ${S.uploading ? `
                <div style="font-family:${FD};font-weight:900;font-size:22px;text-transform:uppercase;margin-bottom:6px;">
                  Uploading ${S.upProgress[0]} of ${S.upProgress[1]}
                </div>
                <div style="font-size:13px;color:#9a9a9a;margin-bottom:14px;">
                  ${S.upProgress[0] < S.upProgress[1]
                    ? 'Compressing &amp; saving — keeping max quality…'
                    : 'Finalising…'}
                </div>
                <div style="width:100%;max-width:320px;height:5px;background:#161616;border-radius:3px;margin:0 auto;overflow:hidden;">
                  <div style="height:100%;width:${S.upProgress[1]?Math.round(S.upProgress[0]/S.upProgress[1]*100):0}%;
                    background:${RED};border-radius:3px;transition:width .4s ease;"></div>
                </div>
                <div style="margin-top:10px;font-size:11px;color:#4a4a4a;">Each photo gets a unique download code · max quality preserved</div>
              ` : `
                <div style="font-size:36px;margin-bottom:10px;color:#2a2a2a;">↑</div>
                <div style="font-family:${FD};font-weight:900;font-size:22px;text-transform:uppercase;margin-bottom:6px;">Drop photos here</div>
                <div style="color:#9a9a9a;font-size:13px;margin-bottom:8px;">or click to browse · JPEG · PNG · HEIC · WebP</div>
                <div style="font-size:11px;color:#4a4a4a;">Batch upload supported · uploads at maximum quality · each photo gets a unique code</div>
              `}
            </label>
          </div>
        </div>
      `}
    `;

    content = `
      <div style="max-width:860px;margin:0 auto;padding:20px 28px 80px;animation:fadeIn .3s ease;">
        <!-- Header -->
        <div style="display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:24px;">
          <div>
            <div style="font-family:${FD};font-weight:900;font-size:clamp(28px,4vw,40px);text-transform:uppercase;line-height:.92;margin-bottom:4px;">Admin Panel</div>
            <div style="color:#4a4a4a;font-size:12px;">${S.admin?.email||''} · ${S.events.length} events · ${S.photos.length} photos</div>
          </div>
          ${!S.cfg.stripeLink?`<div style="background:rgba(255,180,0,.06);border:1px solid rgba(255,180,0,.2);border-radius:8px;padding:8px 14px;font-size:11px;color:#ffb800;max-width:260px;">⚠ No Stripe link set — add one in Settings</div>`:''}
        </div>

        ${tabs}
        ${S.adminTab === 'upload' ? uploadTab : eventsTab}
      </div>`;
  }
  // ── BOOKINGS VIEW ────────────────────────────────────────────────────────
  else if (S.view === 'bookings') {
    content = `
      <div style="max-width:820px;margin:0 auto;padding:20px 28px 80px;animation:fadeIn .3s ease;">
        <div style="font-family:${FD};font-weight:900;font-size:clamp(28px,4vw,48px);text-transform:uppercase;line-height:.92;margin-bottom:8px;">Booking Requests</div>
        <div style="color:#9a9a9a;font-size:13px;margin-bottom:32px;">${S.bookings.length} pending</div>
        ${S.bookings.length === 0
          ? `<div style="text-align:center;padding:80px;border:1px dashed #1e1e1e;border-radius:12px;color:#4a4a4a;">
               <div style="font-family:${FD};font-weight:900;font-size:24px;text-transform:uppercase;margin-bottom:8px;">All clear</div>
               <div style="font-size:13px;">Booking requests from the website form appear here.</div>
             </div>`
          : S.bookings.map(b=>`
              <div style="background:#0f0f0f;border:1px solid #1e1e1e;border-radius:12px;padding:24px 28px;margin-bottom:14px;">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;">
                  <div style="flex:1;">
                    <div style="display:flex;align-items:center;gap:12px;margin-bottom:10px;flex-wrap:wrap;">
                      <div style="font-family:${FD};font-weight:900;font-size:22px;text-transform:uppercase;">${e(b.name)}</div>
                      ${b.type?`<span style="background:#161616;border:1px solid #1e1e1e;border-radius:100px;padding:3px 12px;font-size:11px;">${e(b.type)}</span>`:''}
                    </div>
                    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:6px 24px;font-size:13px;color:#9a9a9a;">
                      ${b.email?`<div>📧 <a href="mailto:${e(b.email)}" style="color:#fff;text-decoration:none;">${e(b.email)}</a></div>`:''}
                      ${b.phone?`<div>📱 ${e(b.phone)}</div>`:''}
                      ${b.date?`<div>📅 ${e(b.date)}</div>`:''}
                      ${b.vehicle?`<div>🚗 ${e(b.vehicle)}</div>`:''}
                    </div>
                    ${b.message?`<div style="margin-top:10px;padding:10px 14px;background:#161616;border-radius:6px;font-size:13px;color:#9a9a9a;line-height:1.6;">${e(b.message)}</div>`:''}
                  </div>
                  <div style="display:flex;gap:8px;flex-direction:column;flex-shrink:0;">
                    <button onclick="bkCreateEvent('${b.id}')"
                      style="background:${RED};color:#fff;border:none;border-radius:100px;padding:8px 16px;font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;white-space:nowrap;">+ Create Event</button>
                    <a href="mailto:${e(b.email)}?subject=MOTO___POV Booking"
                      style="background:#fff;color:#070707;text-decoration:none;border:none;border-radius:100px;padding:8px 16px;font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;text-align:center;">Reply</a>
                    <button onclick="bkDismiss('${b.id}')"
                      style="background:none;border:1px solid #1e1e1e;color:#4a4a4a;border-radius:100px;padding:8px 16px;font-size:11px;cursor:pointer;letter-spacing:.07em;text-transform:uppercase;">Dismiss</button>
                  </div>
                </div>
              </div>`).join('')
        }
      </div>`;
  }

  // ── SETTINGS VIEW ────────────────────────────────────────────────────────
  else if (S.view === 'settings') {
    content = `
      <div style="max-width:520px;margin:0 auto;padding:20px 28px 80px;animation:fadeIn .3s ease;">
        <div style="font-family:${FD};font-weight:900;font-size:clamp(28px,4vw,44px);text-transform:uppercase;line-height:.92;margin-bottom:32px;">Settings</div>

        <div style="background:#0f0f0f;border-radius:12px;border:1px solid #1e1e1e;padding:24px 28px;margin-bottom:16px;">
          <div style="font-size:11px;font-weight:500;letter-spacing:.12em;text-transform:uppercase;color:${RED};margin-bottom:12px;">Default Photo Price (AUD)</div>
          <input id="s-price" type="number" min="1" value="${STATE.cfg.defaultPrice||25}"
            style="width:160px;background:#161616;border:1px solid #1e1e1e;border-radius:6px;padding:11px 14px;color:#fff;font-size:20px;font-family:'Barlow Condensed',sans-serif;font-weight:700;outline:none;">
          <div style="font-size:12px;color:#4a4a4a;margin-top:8px;">Applied to every photo you upload. You can change this anytime — it won't affect photos already uploaded.</div>
        </div>

        <div style="background:#0f0f0f;border-radius:12px;border:1px solid #1e1e1e;padding:24px 28px;margin-bottom:16px;">
          <div style="font-size:11px;font-weight:500;letter-spacing:.12em;text-transform:uppercase;color:${RED};margin-bottom:6px;">Stripe Payment Link</div>
          <div style="font-size:12px;color:#4a4a4a;margin-bottom:12px;line-height:1.7;">
            Create a Payment Link in Stripe Dashboard → Payment Links → New. After payment, Stripe must redirect to:<br>
            <code style="display:block;margin-top:6px;background:#161616;padding:8px 12px;border-radius:6px;font-size:11px;color:#fff;word-break:break-all;">${window.location.origin}${window.location.pathname}?session_id={CHECKOUT_SESSION_ID}#find-my-photos</code>
          </div>
          <input id="s-link" type="url" value="${e(STATE.cfg.stripeLink||'')}" placeholder="https://buy.stripe.com/xxxxxxxx"
            style="width:100%;background:#161616;border:1px solid #1e1e1e;border-radius:6px;padding:11px 14px;color:#fff;font-size:14px;font-family:'Inter',sans-serif;outline:none;">
        </div>

        <div style="background:#0f0f0f;border-radius:12px;border:1px solid #1e1e1e;padding:24px 28px;margin-bottom:16px;">
          <div style="font-size:11px;font-weight:500;letter-spacing:.12em;text-transform:uppercase;color:${RED};margin-bottom:8px;">Fallback Contact Email</div>
          <input id="s-email" type="email" value="${e(STATE.cfg.payEmail||'')}" placeholder="hello@motopov.com"
            style="width:100%;background:#161616;border:1px solid #1e1e1e;border-radius:6px;padding:11px 14px;color:#fff;font-size:14px;font-family:'Inter',sans-serif;outline:none;">
        </div>

        <div style="display:flex;gap:10px;">
          <button onclick="doSaveCfg()" style="flex:1;background:#fff;color:#070707;border:none;border-radius:8px;
            padding:13px;font-weight:600;font-size:13px;letter-spacing:.07em;text-transform:uppercase;
            cursor:pointer;font-family:'Inter',sans-serif;">Save Settings</button>
          <button onclick="setView('admin')" style="background:none;border:1px solid #1e1e1e;color:#9a9a9a;
            border-radius:8px;padding:13px 20px;font-size:12px;cursor:pointer;
            letter-spacing:.07em;text-transform:uppercase;font-family:'Inter',sans-serif;">Cancel</button>
        </div>
      </div>`;
  }

  root.innerHTML = toastHtml + `<div style="background:#070707;min-height:80vh;">${portalNav}${content}</div>`;

  // ── After render: draw canvas watermarks ──────────────────────────────────
  requestAnimationFrame(() => {
    // Event cover thumbs
    if (S.view === 'events') {
      S.events.forEach(ev => {
        const cover = S.photos.find(p => p.eventId === ev.id);
        if (cover) {
          const cv = document.getElementById(`cover-${ev.id}`);
          if (cv) drawWatermarked(cv, cover.src);
        }
      });
    }
    // Gallery grid
    if (S.view === 'gallery') {
      const evPhotos = S.photos.filter(p => p.eventId === S.curEvt?.id);
      const visible  = S.filter === 'All' ? evPhotos : evPhotos.filter(p => p.category === S.filter);
      visible.forEach(p => {
        const cv = document.getElementById(`ph-${p.id}`);
        if (cv) drawWatermarked(cv, p.src);
      });
    }
    // Photo detail
    if (S.view === 'photo' && S.curPhoto) {
      const cv = document.getElementById('detail-canvas');
      if (cv) drawWatermarked(cv, S.curPhoto.src);
    }
    // Download preview — show clean (they paid)
    if (S.view === 'download' && S.dlPhoto) {
      const cv = document.getElementById('dl-canvas');
      if (cv) {
        // Show a small watermarked preview in the UI, but the download link is clean
        drawWatermarked(cv, S.dlPhoto.src);
      }
    }
  });
}

// ─── Global event handlers (called from onclick in HTML strings) ─────────────
window.STATE    = STATE;
window.draw     = draw;
window.copyAlbumLink = copyAlbumLink;
window.setView  = (v) => setState({ view: v });
window.loadBk   = loadBookings;

window.openEvent = (id) => {
  const ev = STATE.events.find(e => e.id === id);
  if (ev) setState({ curEvt: ev, view: 'gallery', filter: 'All', curPhoto: null });
};

window.openPhoto = (id) => {
  const p = STATE.photos.find(x => x.id === id);
  if (p) setState({ curPhoto: p, view: 'photo', showPay: false });
};

window.doWmDownload  = () => wmDownload(STATE.curPhoto);
window.doCleanDownload = () => cleanDownload(STATE.curPhoto);
window.doAdminClean  = (id) => { const p = STATE.photos.find(x=>x.id===id); if(p) cleanDownload(p); };
window.doCheckout          = () => startCheckout(STATE.curPhoto);
window.doAlbumWmDl         = () => { const ev=STATE.curEvt, ph=STATE.photos.filter(p=>p.eventId===ev?.id); downloadAlbumWm(ph, ev?.name||'album'); };
window.doAlbumCleanAdminDl = () => { const ev=STATE.curEvt, ph=STATE.photos.filter(p=>p.eventId===ev?.id); downloadAlbumClean(ph, ev?.name||'album'); };
window.doCleanFree         = () => { if(STATE.curPhoto) cleanDownload(STATE.curPhoto); };
window.verifyCode          = verifyCode;
window.regenerateCode      = regenerateCode;
window.copyCode            = copyCode;
window.isUnlocked          = isUnlocked;
window.doAlbumBuy          = () => { const ev=STATE.curEvt, ph=STATE.photos.filter(p=>p.eventId===ev?.id); if(ev) startAlbumCheckout(ev, ph); };
window.doAlbumCleanPaidDl  = () => { if(STATE.dlAlbum) downloadAlbumClean(STATE.dlAlbum.photos, STATE.dlAlbum.name); };
window.doCopyAlbumLink      = () => { if(STATE.curEvt) copyAlbumLink(STATE.curEvt.id); };
window.deleteSelectedPhotos = deleteSelectedPhotos;
window.togglePhotoSelect    = togglePhotoSelect;
window.selectAllInEvent     = selectAllInEvent;
window.toggleEventExpand    = toggleEventExpand;
window.resolveCode          = resolveCode;
window.delEvent      = (id) => deleteEvent(id);
window.delPhoto      = (id) => deletePhoto(id);

window.handleDrop = (ev) => {
  ev.preventDefault();
  const eventId = STATE.selectedEventId || document.getElementById('up-event')?.value;
  uploadFiles(ev.dataTransfer.files, eventId);
};
window.handleFileInput = (files) => {
  const eventId = STATE.selectedEventId || document.getElementById('up-event')?.value;
  uploadFiles(files, eventId);
};

window.doCreateEvent = async () => {
  const name = document.getElementById('ev-name')?.value?.trim();
  const date = document.getElementById('ev-date')?.value;
  if (!name || !date) return toast('Fill in both event name and date', true);
  const id = await createEvent(name, date);
  requestAnimationFrame(() => {
    const sel = document.getElementById('up-event');
    if (sel) sel.value = id;
  });
  toast('Event created!');
};

window.doLogin = async () => {
  const email = document.getElementById('li-email')?.value;
  const pw    = document.getElementById('li-pw')?.value;
  const errEl = document.getElementById('li-err');
  if (!email || !pw) { if(errEl) errEl.textContent='Enter email and password'; return; }
  try {
    const result = await signInWithEmailAndPassword(fb().auth, email, pw);
    STATE.admin = result.user;
    if (errEl) errEl.textContent = '';
    setState({ view:'admin', admin: result.user });
    draw();
  } catch(err) {
    console.error('Login failed:', err);
    const m = {
      'auth/invalid-credential':'Wrong email or password.',
      'auth/user-not-found':'No account found.',
      'auth/wrong-password':'Wrong password.',
      'auth/too-many-requests':'Too many attempts — wait a moment.',
      'auth/invalid-email':'Please enter a valid email address.',
      'auth/network-request-failed':'Network error. Check your connection and try again.',
      'auth/operation-not-allowed':'Email/password sign-in is not enabled. Turn it on in Firebase Console > Authentication > Sign-in method.'
    };
    const detail = err?.code === 'auth/invalid-credential'
      ? 'If you already enabled Email/Password, make sure the same account exists under Authentication → Users.'
      : '';
    if(errEl) errEl.textContent = `${m[err?.code] || 'Login failed. Check Firebase Auth setup.'}${detail ? ` ${detail}` : ''}`;
  }
};

window.doLogout = () => { signOut(fb().auth); setState({ admin:null, view:'events' }); };

window.doSaveCfg = () => {
  const cfg = {
    defaultPrice: +(document.getElementById('s-price')?.value) || 25,
    stripeLink:  document.getElementById('s-link')?.value?.trim()  || '',
    payEmail:    document.getElementById('s-email')?.value?.trim() || '',
  };
  saveCfg(cfg);
};

window.bkCreateEvent = async (bkId) => {
  const b = STATE.bookings.find(x => x.id === bkId);
  if (!b) return;
  const id = await createEvent(`${b.name} — Shoot`, b.date || new Date().toISOString().slice(0,10));
  toast(`Event created for ${b.name}!`);
  requestAnimationFrame(() => {
    const sel = document.getElementById('up-event');
    if (sel) sel.value = id;
  });
};
window.bkDismiss = async (id) => {
  await deleteDoc(doc(fb().db, 'bookings', id)).catch(()=>{});
  STATE.bookings = STATE.bookings.filter(b => b.id !== id);
  draw();
};

// ─── Boot ────────────────────────────────────────────────────────────────────
draw(); // show loading state immediately
waitFb().then(() => boot().then(() => draw()).catch(err => {
  console.error('Boot failed:', err);
  toast('Could not load gallery. Check your connection.', true);
}));

