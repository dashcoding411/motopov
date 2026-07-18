import { addDoc, collection } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";

// ─── StaticForms.xyz — instant email notification on top of the Firestore log ──
// Get a free Access Key at https://www.staticforms.xyz using sachinbmodi@gmail.com,
// then paste it in below. Until then this call fails silently and the booking
// still saves to Firestore (visible in the admin Bookings tab) as before.
const STATICFORMS_ACCESS_KEY = 'REPLACE_WITH_YOUR_STATICFORMS_ACCESS_KEY';
const STATICFORMS_ENDPOINT   = 'https://api.staticforms.xyz/submit';

function notifyStaticForms(data) {
  if (!STATICFORMS_ACCESS_KEY || STATICFORMS_ACCESS_KEY.startsWith('REPLACE_WITH_')) {
    return Promise.resolve();
  }
  return fetch(STATICFORMS_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accessKey: STATICFORMS_ACCESS_KEY,
      subject:   `New booking request — ${data.name}`,
      replyTo:   data.email,
      name:      data.name,
      email:     data.email,
      phone:     data.phone,
      shootType: data.type,
      preferredDate: data.date,
      vehicle:   data.vehicle,
      message:   data.message,
    }),
  }).catch(() => {}); // best-effort — Firestore is the source of truth
}

window.submitBooking = async function(ev) {
  ev.preventDefault();
  const form  = ev.target;
  const btn   = document.getElementById('booking-submit');
  const msgEl = document.getElementById('booking-msg');
  btn.disabled = true; btn.textContent = 'Sending…';

  const data = {
    name:    form.name.value.trim(),
    email:   form.email.value.trim(),
    phone:   form.phone.value.trim(),
    type:    form.type.value,
    date:    form.date.value,
    vehicle: form.vehicle.value.trim(),
    message: form.message.value.trim(),
    createdAt: new Date().toISOString(),
    status: 'pending',
  };

  const waitFb = () => new Promise(r => {
    if (window.__fb) return r(window.__fb);
    window.addEventListener('fb-ready', () => r(window.__fb), { once:true });
    setTimeout(() => r(null), 8000);
  });

  const firebase = await waitFb();
  if (!firebase) {
    msgEl.textContent = 'Connection issue — please email hello@motopov.com directly.';
    msgEl.className = 'err'; msgEl.style.display = 'block';
    btn.disabled = false; btn.textContent = 'Request Booking →';
    return;
  }
  try {
    await Promise.allSettled([
      addDoc(collection(firebase.db, 'bookings'), data),
      notifyStaticForms(data),
    ]).then(([fsResult]) => {
      if (fsResult.status === 'rejected') throw fsResult.reason;
    });
    msgEl.textContent = "✓ Request sent! I'll get back to you within 24 hours.";
    msgEl.className = 'ok'; msgEl.style.display = 'block';
    form.reset();
  } catch(e) {
    msgEl.textContent = 'Failed to send. Please email hello@motopov.com directly.';
    msgEl.className = 'err'; msgEl.style.display = 'block';
  }
  btn.disabled = false; btn.textContent = 'Request Booking →';
};
