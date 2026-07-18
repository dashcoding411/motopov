import { addDoc, collection } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";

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
    await addDoc(collection(firebase.db, 'bookings'), data);
    msgEl.textContent = "✓ Request sent! I'll get back to you within 24 hours.";
    msgEl.className = 'ok'; msgEl.style.display = 'block';
    form.reset();
  } catch(e) {
    msgEl.textContent = 'Failed to send. Please email hello@motopov.com directly.';
    msgEl.className = 'err'; msgEl.style.display = 'block';
  }
  btn.disabled = false; btn.textContent = 'Request Booking →';
};
