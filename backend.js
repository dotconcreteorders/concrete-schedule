/**
 * Storage backends for the hosted Concrete Section Daily Schedule.
 *  - DemoBackend: browser localStorage only (Demo / Preview Mode, no Supabase needed)
 *  - SupabaseBackend: shared Postgres tables with RLS + Realtime
 * Both expose the same interface and use the standalone app's state shape,
 * so the UI and the standalone JSON backups stay compatible.
 */
import { createClient } from "@supabase/supabase-js";
import Store from "./model.js";

export const DEMO_KEY = "concrete_schedule_web_demo_v1";
export const CONFIG_KEY = "concrete_schedule_web_config_v1";

function clone(o) { return JSON.parse(JSON.stringify(o)); }

// ---------------------------------------------------------------- config
export function readStoredConfig() {
  try { return JSON.parse(localStorage.getItem(CONFIG_KEY) || "null"); } catch (_) { return null; }
}
export function writeStoredConfig(cfg) {
  if (!cfg) localStorage.removeItem(CONFIG_KEY);
  else localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
}
export function resolveConfig() {
  const envUrl = (import.meta.env.VITE_SUPABASE_URL || "").trim();
  const envKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || "").trim();
  if (envUrl && envKey && !envUrl.includes("YOUR-")) return { url: envUrl, anonKey: envKey, source: "build" };
  const stored = readStoredConfig();
  if (stored && stored.url && stored.anonKey) return { url: stored.url, anonKey: stored.anonKey, source: "browser" };
  return null;
}

let clientCache = null;
export function getClient(cfg) {
  if (!clientCache || clientCache.__url !== cfg.url) {
    clientCache = createClient(cfg.url, cfg.anonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
    });
    clientCache.__url = cfg.url;
  }
  return clientCache;
}

// ---------------------------------------------------------------- demo
export class DemoBackend {
  constructor() {
    this.kind = "demo";
    this.logs = { imports: [], dispatches: [] };
  }
  async load() {
    let state;
    try {
      const raw = localStorage.getItem(DEMO_KEY);
      state = raw ? Store.normalizeState(JSON.parse(raw)) : Store.createDefaultState();
      const lg = raw ? JSON.parse(raw).logs : null;
      if (lg) this.logs = { imports: lg.imports || [], dispatches: lg.dispatches || [] };
    } catch (_) {
      state = Store.createDefaultState();
    }
    // Merge log-derived import history for display
    state.importHistory = this.logs.imports;
    return state;
  }
  async save(state) {
    const copy = clone(state);
    copy.logs = this.logs;
    localStorage.setItem(DEMO_KEY, JSON.stringify(copy));
  }
  async logImport(entry) {
    this.logs.imports.unshift(Object.assign({ id: Store.makeId("imp"), importedAt: new Date().toISOString(), status: "ok", source: "web" }, entry));
    this.logs.imports = this.logs.imports.slice(0, 100);
  }
  async logDispatch(entry) {
    this.logs.dispatches.unshift(Object.assign({ id: Store.makeId("dsp"), ranAt: new Date().toISOString() }, entry));
    this.logs.dispatches = this.logs.dispatches.slice(0, 100);
  }
  async getLogs() {
    return { imports: this.logs.imports.slice(), dispatches: this.logs.dispatches.slice() };
  }
  async dispatch() {
    return { ok: false, demo: true, error: "Demo mode: nothing is sent. Connect Supabase and deploy the daily-dispatch function to send real emails." };
  }
  subscribe() { return () => {}; }
  async resetAll() {
    localStorage.removeItem(DEMO_KEY);
    this.logs = { imports: [], dispatches: [] };
  }
}

// ---------------------------------------------------------------- supabase
function chunk(arr, n) { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; }

export class SupabaseBackend {
  constructor(client) {
    this.kind = "supabase";
    this.db = client;
    this.snapshot = null; // last saved state, for diffing
  }

  async load() {
    const db = this.db;
    const res = await Promise.all([
      db.from("plants").select("*").order("sort_order"),
      db.from("tab_mappings").select("*"),
      db.from("roster_techs").select("*").order("sort_order"),
      db.from("roster_vehicles").select("*").order("sort_order"),
      db.from("class_rules").select("*"),
      db.from("app_settings").select("*").eq("id", "default").maybeSingle(),
      db.from("daily_schedules").select("*"),
      db.from("schedule_plant_rows").select("*"),
      db.from("schedule_orders").select("*"),
      db.from("import_logs").select("*").order("imported_at", { ascending: false }).limit(100)
    ]);
    const bad = res.find((r) => r.error);
    if (bad) throw new Error(bad.error.message);

    const [plants, maps, techs, vehs, rules, settings, days, rows, orders, imports] = res.map((r) => r.data);
    const state = Store.createDefaultState();
    state.plants = (plants || []).map((p) => ({ id: p.id, name: p.name, producer: p.producer || "", phone: p.phone || "", order: p.sort_order || 0 }));
    state.tabMappings = (maps || []).map((m) => ({ id: m.id, facility: m.facility || "", tabName: m.tab_name, plantId: m.plant_id }));
    state.roster.vehicles = (vehs || []).map((v) => ({ id: v.id, label: v.label, notes: v.notes || "", active: v.active !== false }));
    state.roster.techs = (techs || []).map((t) => ({
      id: t.id, name: t.name, defaultVehicleId: t.default_vehicle_id || "", email: t.email || "", phone: t.state_phone || "", active: t.active !== false
    }));
    state.classRules = {};
    (rules || []).forEach((r) => { state.classRules[r.concrete_class] = r.rule; });
    const s = settings || {};
    state.notifications = Store.normalizeNotificationSettings({
      distributionEmails: s.distribution_emails || [],
      recipientMode: s.recipient_mode || "all",
      sourceMailboxNote: s.source_mailbox_note || "",
      allowedForwarders: s.allowed_forwarders || [],
      dispatchEnabled: !!s.dispatch_enabled,
      dispatchTime: s.dispatch_time || "17:00",
      dispatchTimezone: s.dispatch_timezone || "America/New_York",
      emailEnabled: s.email_enabled !== false,
      smsEnabled: !!s.sms_enabled
    });
    state.schedules = {};
    (days || []).forEach((d) => {
      state.schedules[d.schedule_date] = { date: d.schedule_date, comments: d.comments || "", notes: Array.isArray(d.form_notes) ? d.form_notes : [], rows: {} };
    });
    const plantIds = new Set(state.plants.map((p) => p.id));
    (rows || []).forEach((r) => {
      if (!plantIds.has(r.plant_id)) return;
      const day = Store.ensureDay(state, r.schedule_date);
      day.rows[r.plant_id] = {
        leaveTime: r.leave_time || "",
        noStateWork: !!r.no_state_work,
        techIds: Array.isArray(r.tech_ids) ? r.tech_ids : [],
        vehicleId: r.vehicle_id || "",
        vehicleOverride: !!r.vehicle_override,
        importedOrders: [],
        manualOrders: [],
        hiddenOrderIds: Array.isArray(r.hidden_order_ids) ? r.hidden_order_ids : []
      };
    });
    (orders || []).forEach((o) => {
      if (!plantIds.has(o.plant_id)) return;
      const row = Store.ensurePlantRow(state, o.schedule_date, o.plant_id);
      const ord = {
        id: o.id, sourceKey: o.source_key || "", sourceFile: o.source_file || "", facility: o.facility || "", tabName: o.tab_name || "",
        contractor: o.contractor || "", yards: o.yards || "", concreteClass: o.concrete_class || "", releaseTime: o.release_time || "",
        releaseTimeMinutes: typeof o.release_time_minutes === "number" ? o.release_time_minutes : null,
        location: o.location || "", contractPermit: o.contract_permit || "", mixId: o.mix_id || "", importIndex: o.import_index || 0,
        isManual: o.kind === "manual"
      };
      if (o.kind === "manual") row.manualOrders.push(ord); else row.importedOrders.push(ord);
    });
    state.importHistory = (imports || []).map((l) => ({
      id: l.id, fileName: l.file_name, importedAt: l.imported_at, targetDate: l.target_date, orderCount: l.order_count,
      tabsImported: l.tabs_imported, source: l.source, sender: l.sender_email, status: l.status, message: l.message
    }));
    state.plants.sort((a, b) => a.order - b.order);
    this.snapshot = clone(state);
    return state;
  }

  // ---- diff helpers ----
  _changed(a, b) { return JSON.stringify(a) !== JSON.stringify(b); }

  async _syncTable(table, keyCol, prevRows, nextRows, toDb) {
    const db = this.db;
    const prev = new Map(prevRows.map((r) => [r[keyCol === "id" ? "id" : keyCol], r]));
    const next = new Map(nextRows.map((r) => [r[keyCol === "id" ? "id" : keyCol], r]));
    const upserts = [];
    nextRows.forEach((r) => {
      const k = r[keyCol];
      if (!prev.has(k) || this._changed(prev.get(k), r)) upserts.push(toDb(r));
    });
    const deletes = prevRows.filter((r) => !next.has(r[keyCol])).map((r) => r[keyCol]);
    for (const c of chunk(upserts, 200)) {
      const { error } = await db.from(table).upsert(c, { onConflict: keyCol });
      if (error) throw new Error(table + ": " + error.message);
    }
    return deletes;
  }

  async _deleteIds(table, col, ids) {
    for (const c of chunk(ids, 100)) {
      const { error } = await this.db.from(table).delete().in(col, c);
      if (error) throw new Error(table + " delete: " + error.message);
    }
  }

  _ordersOf(state) {
    const out = [];
    Object.keys(state.schedules).forEach((date) => {
      const day = state.schedules[date];
      Object.keys(day.rows || {}).forEach((pid) => {
        const row = day.rows[pid];
        (row.importedOrders || []).forEach((o) => out.push({ date, pid, kind: "imported", o }));
        (row.manualOrders || []).forEach((o) => out.push({ date, pid, kind: "manual", o }));
      });
    });
    return out;
  }

  _orderToDb(x) {
    const o = x.o;
    return {
      id: o.id, schedule_date: x.date, plant_id: x.pid, kind: x.kind,
      source_key: o.sourceKey || "", source_file: o.sourceFile || "", facility: o.facility || "", tab_name: o.tabName || "",
      contractor: o.contractor || "", yards: o.yards || "", concrete_class: o.concreteClass || "", release_time: o.releaseTime || "",
      release_time_minutes: typeof o.releaseTimeMinutes === "number" ? o.releaseTimeMinutes : null,
      location: o.location || "", contract_permit: o.contractPermit || "", mix_id: o.mixId || "", import_index: o.importIndex || 0
    };
  }

  /** Save only what changed since the last load/save, so simultaneous edits by different users rarely collide. */
  async save(state, opts = {}) {
    const db = this.db;
    const prev = this.snapshot || Store.createDefaultState();
    const next = clone(state);
    const replaceAll = !!opts.replaceAll;

    // Plants (upsert first so FKs resolve; delete last)
    const delPlants = await this._syncTable("plants", "id", replaceAll ? [] : prev.plants, next.plants,
      (p) => ({ id: p.id, name: p.name || "", producer: p.producer || "", phone: p.phone || "", sort_order: p.order || 0, updated_at: new Date().toISOString() }));

    // Vehicles before techs (tech default vehicle FK)
    const delVehs = await this._syncTable("roster_vehicles", "id", replaceAll ? [] : prev.roster.vehicles, next.roster.vehicles,
      (v, i) => ({ id: v.id, label: v.label || "", notes: v.notes || "", active: v.active !== false }));
    const vehIds = new Set(next.roster.vehicles.map((v) => v.id));
    const delTechs = await this._syncTable("roster_techs", "id", replaceAll ? [] : prev.roster.techs, next.roster.techs,
      (t) => ({ id: t.id, name: t.name || "", default_vehicle_id: t.defaultVehicleId && vehIds.has(t.defaultVehicleId) ? t.defaultVehicleId : null,
        email: t.email || "", state_phone: t.phone || "", active: t.active !== false }));

    const plantIdSet = new Set(next.plants.map((p) => p.id));
    const maps = next.tabMappings.filter((m) => plantIdSet.has(m.plantId));
    const delMaps = await this._syncTable("tab_mappings", "id", replaceAll ? [] : prev.tabMappings, maps,
      (m) => ({ id: m.id, facility: m.facility || "", tab_name: m.tabName || "", plant_id: m.plantId }));

    // Class rules (keyed by class name)
    const prevRules = replaceAll ? {} : prev.classRules;
    const ruleUpserts = Object.keys(next.classRules).filter((c) => prevRules[c] !== next.classRules[c]).map((c) => ({ concrete_class: c, rule: next.classRules[c] }));
    if (ruleUpserts.length) {
      const { error } = await db.from("class_rules").upsert(ruleUpserts, { onConflict: "concrete_class" });
      if (error) throw new Error("class_rules: " + error.message);
    }
    const ruleDeletes = Object.keys(prevRules).filter((c) => !(c in next.classRules));
    if (ruleDeletes.length) await this._deleteIds("class_rules", "concrete_class", ruleDeletes);

    // Settings
    if (replaceAll || this._changed(prev.notifications, next.notifications)) {
      const n = next.notifications;
      const { error } = await db.from("app_settings").upsert({
        id: "default",
        source_mailbox_note: n.sourceMailboxNote || "",
        allowed_forwarders: n.allowedForwarders || [],
        distribution_emails: n.distributionEmails || [],
        recipient_mode: n.recipientMode === "assigned" ? "assigned" : "all",
        dispatch_enabled: !!n.dispatchEnabled,
        dispatch_time: n.dispatchTime || "17:00",
        dispatch_timezone: n.dispatchTimezone || "America/New_York",
        email_enabled: n.emailEnabled !== false,
        sms_enabled: !!n.smsEnabled,
        updated_at: new Date().toISOString()
      }, { onConflict: "id" });
      if (error) throw new Error("app_settings: " + error.message);
    }

    // Days
    const dayRow = (d) => ({ schedule_date: d.date, comments: d.comments || "", form_notes: d.notes || [], updated_at: new Date().toISOString() });
    const dayUpserts = [];
    Object.keys(next.schedules).forEach((date) => {
      const d = next.schedules[date];
      const p = replaceAll ? null : prev.schedules[date];
      if (!p || p.comments !== d.comments || this._changed(p.notes, d.notes)) dayUpserts.push(dayRow(Object.assign({ date }, d)));
    });
    if (dayUpserts.length) {
      const { error } = await db.from("daily_schedules").upsert(dayUpserts, { onConflict: "schedule_date" });
      if (error) throw new Error("daily_schedules: " + error.message);
    }
    if (replaceAll) {
      const gone = Object.keys(prev.schedules).filter((d) => !next.schedules[d]);
      if (gone.length) await this._deleteIds("daily_schedules", "schedule_date", gone);
    }

    // Plant rows
    const rowKey = (date, pid) => date + "|" + pid;
    const collectRows = (st) => {
      const m = new Map();
      Object.keys(st.schedules).forEach((date) => {
        const rows = st.schedules[date].rows || {};
        Object.keys(rows).forEach((pid) => { if (plantIdSet.has(pid) && next.schedules[date]) m.set(rowKey(date, pid), { date, pid, r: rows[pid] }); });
      });
      return m;
    };
    const prevRows = replaceAll ? new Map() : collectRows(prev);
    const nextRows = collectRows(next);
    const rowUpserts = [];
    nextRows.forEach((x, k) => {
      const p = prevRows.get(k);
      if (!p || this._changed(p.r, x.r)) {
        const r = x.r;
        rowUpserts.push({
          schedule_date: x.date, plant_id: x.pid, leave_time: r.leaveTime || "", no_state_work: !!r.noStateWork,
          tech_ids: r.techIds || [], vehicle_id: r.vehicleId || "", vehicle_override: !!r.vehicleOverride,
          hidden_order_ids: r.hiddenOrderIds || [], updated_at: new Date().toISOString()
        });
      }
    });
    for (const c of chunk(rowUpserts, 200)) {
      const { error } = await db.from("schedule_plant_rows").upsert(c, { onConflict: "schedule_date,plant_id" });
      if (error) throw new Error("schedule_plant_rows: " + error.message);
    }

    // Orders
    const prevOrders = new Map((replaceAll ? [] : this._ordersOf(prev)).map((x) => [x.o.id, x]));
    const nextOrders = new Map(this._ordersOf(next).filter((x) => plantIdSet.has(x.pid)).map((x) => [x.o.id, x]));
    const orderUpserts = [];
    nextOrders.forEach((x, id) => { const p = prevOrders.get(id); if (!p || this._changed(p, x)) orderUpserts.push(this._orderToDb(x)); });
    const orderDeletes = Array.from(prevOrders.keys()).filter((id) => !nextOrders.has(id));
    for (const c of chunk(orderUpserts, 200)) {
      const { error } = await db.from("schedule_orders").upsert(c, { onConflict: "id" });
      if (error) throw new Error("schedule_orders: " + error.message);
    }
    if (orderDeletes.length) await this._deleteIds("schedule_orders", "id", orderDeletes);

    // Deletions of config rows last (cascades remove their schedule rows/orders)
    if (delMaps.length) await this._deleteIds("tab_mappings", "id", delMaps);
    if (delTechs.length) await this._deleteIds("roster_techs", "id", delTechs);
    if (delVehs.length) await this._deleteIds("roster_vehicles", "id", delVehs);
    if (delPlants.length) await this._deleteIds("plants", "id", delPlants);

    this.snapshot = next;
  }

  async logImport(entry) {
    await this.db.from("import_logs").insert({
      source: entry.source || "web", file_name: entry.fileName || "", target_date: entry.targetDate || null,
      order_count: entry.orderCount || 0, tabs_imported: entry.tabsImported || 0, status: entry.status || "ok", message: entry.message || ""
    });
  }

  async logDispatch(entry) {
    await this.db.from("dispatch_logs").insert(entry);
  }

  async getLogs() {
    const [a, b] = await Promise.all([
      this.db.from("import_logs").select("*").order("imported_at", { ascending: false }).limit(50),
      this.db.from("dispatch_logs").select("*").order("ran_at", { ascending: false }).limit(50)
    ]);
    return {
      imports: (a.data || []).map((l) => ({
        fileName: l.file_name, importedAt: l.imported_at, targetDate: l.target_date, orderCount: l.order_count,
        tabsImported: l.tabs_imported, source: l.source, sender: l.sender_email, status: l.status, message: l.message
      })),
      dispatches: (b.data || []).map((l) => ({
        ranAt: l.ran_at, trigger: l.trigger, scheduleDate: l.schedule_date, status: l.status, emailStatus: l.email_status,
        smsStatus: l.sms_status, recipients: l.recipients, error: l.error
      }))
    };
  }

  async dispatch(payload) {
    const { data, error } = await this.db.functions.invoke("daily-dispatch", { body: payload });
    if (error) {
      let msg = error.message || String(error);
      try { const ctx = await error.context.json(); if (ctx && (ctx.error || ctx.errors)) msg = ctx.error || ctx.errors.join(" | "); } catch (_) { /* ignore */ }
      return { ok: false, error: msg, data };
    }
    return data;
  }

  subscribe(onChange) {
    const tables = ["plants", "tab_mappings", "roster_techs", "roster_vehicles", "class_rules", "app_settings",
      "daily_schedules", "schedule_plant_rows", "schedule_orders", "import_logs", "dispatch_logs"];
    let ch = this.db.channel("concrete-schedule-live");
    tables.forEach((t) => { ch = ch.on("postgres_changes", { event: "*", schema: "public", table: t }, () => onChange(t)); });
    ch.subscribe();
    return () => { this.db.removeChannel(ch); };
  }

  async resetAll() {
    const db = this.db;
    await db.from("daily_schedules").delete().gte("schedule_date", "1900-01-01");
    await db.from("tab_mappings").delete().neq("id", "");
    await db.from("plants").delete().neq("id", "");
    await db.from("roster_techs").delete().neq("id", "");
    await db.from("roster_vehicles").delete().neq("id", "");
    await db.from("class_rules").delete().neq("concrete_class", "");
    const def = Store.createDefaultState();
    await db.from("plants").insert(def.plants.map((p) => ({ id: p.id, name: p.name, producer: p.producer, phone: "", sort_order: p.order })));
    await db.from("tab_mappings").insert(def.tabMappings.map((m) => ({ id: m.id, facility: m.facility, tab_name: m.tabName, plant_id: m.plantId })));
    const n = Store.defaultNotificationSettings();
    await db.from("app_settings").upsert({ id: "default", source_mailbox_note: "", allowed_forwarders: [], distribution_emails: [], recipient_mode: "all",
      dispatch_enabled: false, dispatch_time: n.dispatchTime, dispatch_timezone: n.dispatchTimezone, email_enabled: true, sms_enabled: false });
    this.snapshot = null;
  }
}
