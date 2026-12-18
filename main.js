/**
 * App bootstrap: connection setup, sign-in, Demo mode, and live refresh.
 */
import "./styles.css";
import UI from "./ui.js";
import {
  DemoBackend, SupabaseBackend, resolveConfig, writeStoredConfig, getClient
} from "./lib/backend.js";

const DEMO_FLAG = "concrete_schedule_web_demo_mode";
const gate = document.getElementById("gate-screen");
let backend = null;
let unsubscribe = null;
let refreshTimer = null;

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function showAppChrome(show) {
  document.querySelector(".app-header").hidden = !show;
  document.querySelector(".app-main").hidden = !show;
  gate.hidden = show;
}

function renderSetup(message) {
  showAppChrome(false);
  const cfg = resolveConfig();
  gate.innerHTML = `
    <div class="gate-card">
      <h1>Concrete Section Daily Schedule</h1>
      <p class="gate-sub">First-time setup</p>
      ${message ? `<div class="banner banner-warn"><div>${esc(message)}</div></div>` : ""}
      <p>Connect this app to your section's Supabase project. Paste the <strong>Project URL</strong> and the <strong>anon public key</strong> from Supabase &rarr; Project Settings &rarr; API. (If the site was built with those values already, you won't see this screen.)</p>
      <form id="setup-form">
        <label class="field-label" for="setup-url">Supabase Project URL</label>
        <input type="url" id="setup-url" placeholder="https://xxxxxxxx.supabase.co" value="${esc(cfg ? cfg.url : "")}" required>
        <label class="field-label" for="setup-key">Supabase anon public key</label>
        <input type="text" id="setup-key" placeholder="eyJhbGciOi..." value="${esc(cfg ? cfg.anonKey : "")}" required autocomplete="off">
        <div class="gate-actions">
          <button type="submit" class="btn btn-primary">Save &amp; Continue</button>
        </div>
      </form>
      <div class="gate-divider"><span>or</span></div>
      <button type="button" class="btn btn-secondary" id="btn-demo-mode">Try Demo / Preview Mode</button>
      <p class="gate-note">Demo mode runs entirely in this browser with sample data, so you can try every screen without Supabase. Nothing is shared or emailed.</p>
    </div>`;
  document.getElementById("setup-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const url = document.getElementById("setup-url").value.trim().replace(/\/+$/, "");
    const anonKey = document.getElementById("setup-key").value.trim();
    if (!/^https?:\/\//.test(url) || anonKey.length < 20) {
      renderSetup("Please enter a valid Supabase URL and anon key.");
      return;
    }
    writeStoredConfig({ url, anonKey });
    sessionStorage.removeItem(DEMO_FLAG);
    location.reload();
  });
  document.getElementById("btn-demo-mode").addEventListener("click", () => {
    sessionStorage.setItem(DEMO_FLAG, "1");
    startDemo();
  });
}

function renderLogin(client, message) {
  showAppChrome(false);
  gate.innerHTML = `
    <div class="gate-card">
      <h1>Concrete Section Daily Schedule</h1>
      <p class="gate-sub">Sign in with your section account</p>
      ${message ? `<div class="banner banner-danger" id="login-error"><div>${esc(message)}</div></div>` : `<div class="banner banner-danger" id="login-error" hidden></div>`}
      <form id="login-form">
        <label class="field-label" for="login-email">Email</label>
        <input type="email" id="login-email" autocomplete="username" required>
        <label class="field-label" for="login-password">Password</label>
        <input type="password" id="login-password" autocomplete="current-password" required>
        <div class="gate-actions">
          <button type="submit" class="btn btn-primary" id="btn-login">Sign In</button>
        </div>
      </form>
      <p class="gate-note">Accounts are created by the section admin in Supabase. There is no public sign-up.</p>
      <button type="button" class="btn-link" id="btn-demo-mode">Open Demo / Preview Mode instead</button>
      <span class="gate-sep">&middot;</span>
      <button type="button" class="btn-link" id="btn-change-conn">Change Supabase connection</button>
    </div>`;
  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("btn-login");
    btn.disabled = true;
    btn.textContent = "Signing in…";
    const { data, error } = await client.auth.signInWithPassword({
      email: document.getElementById("login-email").value.trim(),
      password: document.getElementById("login-password").value
    });
    if (error) {
      btn.disabled = false;
      btn.textContent = "Sign In";
      const box = document.getElementById("login-error");
      box.hidden = false;
      box.innerHTML = `<div>${esc(error.message === "Invalid login credentials" ? "Email or password is incorrect." : error.message)}</div>`;
      return;
    }
    await startSupabase(client, data.user);
  });
  document.getElementById("btn-demo-mode").addEventListener("click", () => {
    sessionStorage.setItem(DEMO_FLAG, "1");
    startDemo();
  });
  document.getElementById("btn-change-conn").addEventListener("click", () => renderSetup());
}

function setHeader(email, mode) {
  document.getElementById("header-user-email").textContent = email;
  const badge = document.getElementById("mode-badge");
  badge.textContent = mode === "demo" ? "DEMO MODE" : "Shared live";
  badge.className = "mode-badge " + mode;
  const info = document.getElementById("help-connection-info");
  if (info) info.textContent = mode === "demo"
    ? "You are in Demo / Preview Mode. Data is saved only in this browser."
    : "Connected to the shared Supabase database as " + email + ".";
}

async function startDemo() {
  backend = new DemoBackend();
  const state = await backend.load();
  showAppChrome(true);
  setHeader("Demo user (local only)", "demo");
  await UI.startApp({ backend, state });
}

async function reloadFromServer(reason) {
  if (!backend || backend.kind !== "supabase") return;
  try {
    const st = await backend.load();
    UI.applyRemoteState(st);
  } catch (err) {
    console.warn("Refresh failed", reason, err);
  }
}

async function startSupabase(client, user) {
  backend = new SupabaseBackend(client);
  let state;
  try {
    state = await backend.load();
  } catch (err) {
    renderLogin(client, "Signed in, but the database tables could not be loaded: " + err.message + ". Make sure 001_initial_schema.sql has been run.");
    return;
  }
  showAppChrome(true);
  setHeader(user.email || "Signed in", "live");
  await UI.startApp({ backend, state });
  if (unsubscribe) unsubscribe();
  unsubscribe = backend.subscribe(() => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => reloadFromServer("realtime"), 600);
  });
}

async function boot() {
  document.getElementById("btn-sign-out").addEventListener("click", async () => {
    if (backend && backend.kind === "supabase") {
      await backend.db.auth.signOut();
    }
    sessionStorage.removeItem(DEMO_FLAG);
    location.reload();
  });
  document.getElementById("btn-refresh-data").addEventListener("click", () => {
    if (backend && backend.kind === "supabase") reloadFromServer("manual");
    else UI.setBanner("info", "Demo mode: data is stored in this browser only.");
  });
  document.addEventListener("click", (e) => {
    if (e.target && e.target.id === "btn-change-connection") {
      if (confirm("Change the Supabase connection saved in this browser?")) {
        writeStoredConfig(null);
        sessionStorage.removeItem(DEMO_FLAG);
        location.reload();
      }
    }
  });
  document.getElementById("btn-apply-remote").addEventListener("click", () => location.reload());
  window.addEventListener("focus", () => reloadFromServer("focus"));

  if (sessionStorage.getItem(DEMO_FLAG) === "1") return startDemo();
  const cfg = resolveConfig();
  if (!cfg) return renderSetup();
  const client = getClient(cfg);
  const { data } = await client.auth.getSession();
  if (data && data.session && data.session.user) return startSupabase(client, data.session.user);
  return renderLogin(client);
}

boot();
