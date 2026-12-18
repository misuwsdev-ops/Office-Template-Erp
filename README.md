# UWS ERP — Production-Ready Multi-Device Real-Time Sync (Supabase + Vercel)

Production deployment package for **Ultra Wiring Connectivity System Limited — Wiper Production Planner & Purchase Master ERP** upgraded with **instant multi-device Supabase Realtime WebSocket synchronization**.

## Real-Time Sync Architecture

1. **Supabase Realtime WebSockets (`src/realtime-sync.js`)**
   - Subscribes directly to `postgres_changes` on `public.kv` and `public.mst_materials` via `wss://<project>.supabase.co/realtime/v1/websocket`.
   - Changes made on Device A (PC, tablet, or mobile) push instantly to Device B without manual page refreshes.
   - Ignores self-echoes using per-device IDs (`SPMS_DEVICE_ID_V1`) to prevent redundant UI re-renders.
2. **Automatic Reconnect & Fallback Polling**
   - 25-second Phoenix WebSocket heartbeat keeps idle connections alive.
   - Exponential backoff auto-reconnects after Wi-Fi drops or sleep/wake.
   - If a corporate firewall blocks WebSockets, seamlessly switches to 6-second fallback polling.
3. **Instant Same-Device Multi-Tab Sync (`BroadcastChannel`)**
   - Multiple tabs open on the same browser synchronize immediately via `BroadcastChannel('uws_erp_realtime_v3')` and `storage` events.
4. **Offline Write Queue**
   - Edits made while offline are saved locally and automatically flushed in order when internet connectivity returns.
5. **Live Sync Status Indicator**
   - Top header chip and bottom-right sync pill show live state (`Realtime Live`, `Reconnecting…`, `Live Sync (Fallback)`, `Offline — Local Saved`). Click either indicator to force an immediate full sync.

---

## Step 1: Enable Database & Realtime in Supabase

1. Open your project in the [Supabase Dashboard](https://supabase.com/dashboard).
2. Open **SQL Editor** and run `supabase/migrations/001_init_uws_erp_realtime.sql`.
   - Creates `public.kv` and `public.mst_materials`
   - Enables `REPLICA IDENTITY FULL` and adds both tables to the `supabase_realtime` publication
   - Configures the `alerts` PDF storage bucket and scoped Row-Level Security (RLS) policies
3. Copy your **Project URL** and **Publishable / Anon Key** from **Project Settings → API**.

---

## Step 2: Deploy to Vercel

1. Extract this ZIP and upload/push the folder to GitHub (or deploy directly via Vercel CLI).
2. Import the repository in [Vercel](https://vercel.com/new) — `vercel.json` automatically configures:
   - Build Command: `npm run build`
   - Output Directory: `dist`
   - Security headers (`Content-Security-Policy` with `wss://*.supabase.co`, `HSTS`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`)
3. Add these Environment Variables in **Vercel Project Settings → Environment Variables**:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
4. Click **Deploy**.

---

## Multi-Device Real-Time Verification Test

1. Open your deployed Vercel URL on **Device 1** (e.g., PC) and **Device 2** (e.g., phone or second browser).
2. Confirm the header indicator reads **Realtime Live** (green dot) on both devices.
3. Create or edit a record in Store, Warehouse, Purchase, or Production on Device 1.
4. Confirm the update appears automatically on Device 2 within ~1 second.
