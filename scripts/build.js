#!/usr/bin/env node
/**
 * UWS ERP Production Build Script (Vercel + Supabase Realtime)
 * 1. Loads SUPABASE_URL & SUPABASE_ANON_KEY from Vercel env vars (or local .env)
 * 2. Reads src/index.html and src/realtime-sync.js
 * 3. Injects Supabase config placeholders and inlines the Realtime Sync Engine
 * 4. Writes production-ready dist/index.html
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ENV_FILE = path.join(ROOT, '.env');
const ENV_LOCAL_FILE = path.join(ROOT, '.env.local');
const SRC_HTML = path.join(ROOT, 'src', 'index.html');
const SRC_RT_JS = path.join(ROOT, 'src', 'realtime-sync.js');
const DIST_DIR = path.join(ROOT, 'dist');
const DIST_HTML = path.join(DIST_DIR, 'index.html');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(ENV_LOCAL_FILE);
loadEnvFile(ENV_FILE);

const SUPABASE_URL = (
  process.env.SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  ''
).trim().replace(/\/+$/, '');

const SUPABASE_ANON_KEY = (
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  ''
).trim();

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error('\n[BUILD ERROR] Missing required Supabase environment variables.');
  console.error('Set SUPABASE_URL and SUPABASE_ANON_KEY in Vercel Project Settings -> Environment Variables');
  console.error('(or in a local .env file copied from .env.example).\n');
  process.exit(1);
}

let SUPABASE_HOST = '';
try {
  SUPABASE_HOST = new URL(SUPABASE_URL).host;
} catch (_) {
  console.error(`[BUILD ERROR] Invalid SUPABASE_URL: "${SUPABASE_URL}"`);
  process.exit(1);
}

if (!fs.existsSync(SRC_HTML) || !fs.existsSync(SRC_RT_JS)) {
  console.error('[BUILD ERROR] Missing src/index.html or src/realtime-sync.js');
  process.exit(1);
}

const injectConfig = (str) =>
  str
    .split('__UWS_SUPABASE_URL__').join(SUPABASE_URL)
    .split('__UWS_SUPABASE_HOST__').join(SUPABASE_HOST)
    .split('__UWS_SUPABASE_ANON_KEY__').join(SUPABASE_ANON_KEY);

let html = injectConfig(fs.readFileSync(SRC_HTML, 'utf8'));
const rtScript = injectConfig(fs.readFileSync(SRC_RT_JS, 'utf8'));

const rtTag = `\n<script id="uwsRealtimeSyncV3">\n${rtScript}\n</script>\n`;
const bodyCloseIdx = html.lastIndexOf('</body>');
if (bodyCloseIdx !== -1) {
  html = html.slice(0, bodyCloseIdx) + rtTag + html.slice(bodyCloseIdx);
} else {
  html += rtTag;
}

if (
  html.includes('__UWS_SUPABASE_URL__') ||
  html.includes('__UWS_SUPABASE_HOST__') ||
  html.includes('__UWS_SUPABASE_ANON_KEY__')
) {
  console.error('[BUILD ERROR] Unsubstituted Supabase placeholder detected.');
  process.exit(1);
}

fs.mkdirSync(DIST_DIR, { recursive: true });
fs.writeFileSync(DIST_HTML, html, 'utf8');

console.log(`[BUILD OK] dist/index.html (${(html.length / 1024 / 1024).toFixed(2)} MB) built with Supabase Realtime for ${SUPABASE_HOST}`);
