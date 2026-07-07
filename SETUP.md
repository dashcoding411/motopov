# MOTO___POV — Setup Guide

## What you need (all free)
- Firebase project (already created: motopov-6f53d)
- Firebase Hosting (free)
- Firebase Firestore (free Spark plan)
- Firebase Auth (free)
- Stripe (free account — just needs a Payment Link)

---

## Step 1 — Firebase Auth (create your admin login)

1. Go to [console.firebase.google.com](https://console.firebase.google.com) → Select **motopov-6f53d**
2. Left sidebar → **Authentication** → **Get started**
3. Enable **Email/Password** provider
4. Click **Users** tab → **Add user**
5. Enter your email + a strong password → **Add user**
6. That's your admin login for the site

---

## Step 2 — Firestore Database

1. Left sidebar → **Firestore Database** → **Create database**
2. Choose **Start in production mode** → pick region closest to Brisbane (e.g. `australia-southeast1`)
3. After creation → **Rules** tab → paste the contents of `firestore.rules` → **Publish**

---

## Step 3 — Deploy to Firebase Hosting

```bash
# Install Firebase CLI (one-time)
npm install -g firebase-tools

# Login
firebase login

# In the motopov folder
firebase use motopov-6f53d
firebase deploy --only hosting,firestore:rules
```

Your site is now live at: `https://motopov-6f53d.web.app`

---

## Step 4 — Set up Stripe payments

1. Go to [dashboard.stripe.com](https://dashboard.stripe.com) → **Payment Links** → **+ New**
2. Add a product: name it "Photo — MOTO___POV", set price as **"Customer chooses"** (so each photo can have its own price shown in the UI)
3. Under **After payment** → set the redirect URL to:
   ```
   https://motopov-6f53d.web.app/?session_id={CHECKOUT_SESSION_ID}#find-my-photos
   ```
4. Copy the Payment Link URL (e.g. `https://buy.stripe.com/xxxxxxxx`)

**In the site:**
1. Go to `https://motopov-6f53d.web.app` → click **Find My Photos** → **Admin Login**
2. Log in with the Firebase Auth email/password from Step 1
3. Click **⚙ Settings**
4. Paste the Stripe Payment Link URL
5. (Optional but recommended) Create a **Restricted API Key** in Stripe → Developers → API keys, scoped to **Checkout Sessions: Read only** → paste it in Settings for payment verification
6. **Save Settings**

---

## Step 5 — Upload your first photos

1. Log in as Admin → **Admin Panel**
2. Click **+ Create Event** → enter a name (e.g. "Lakeside Track Day") + date
3. Select that event from the dropdown
4. Set category + price → drag & drop photos (batch upload supported)
5. Photos compress automatically and store in Firestore (free tier = 1GB free)

---

## How the purchase flow works (no paid plan needed)

```
Client clicks "Buy Clean — $25 AUD"
    ↓
Redirected to your Stripe Payment Link
    ↓
Client pays
    ↓
Stripe redirects to: your-site.com/?session_id=cs_xxx
    ↓
Site reads pending purchase from localStorage (same browser)
    ↓
If restricted key configured → verifies with Stripe API (CORS-enabled, no server needed)
    ↓
Fetches photo from Firestore → client can download clean file
```

---

## Firestore free plan limits (Spark)

| Resource | Free limit | Notes |
|---|---|---|
| Storage | 1 GiB | ~1000 photos at ~900KB each |
| Reads | 50,000/day | Plenty for a small biz |
| Writes | 20,000/day | 1 write per photo upload |
| Hosting bandwidth | 10 GB/month | More than enough |

---

## Adding photos after events

Same flow — log in → Admin Panel → Create Event (or pick existing) → drag photos in.
