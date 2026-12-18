// Shared schedule-merge logic for the inbound-email Edge Function.
// Mirrors applyParsedWorkbook() in the web app (web/src/lib/model.js):
// re-importing the same (facility, tab, date) replaces only that source's imported
// orders and DMF-16 notes, and keeps leave time, personnel, vehicle, manual orders,
// hidden flags and comments.
// @ts-nocheck

export function normKey(s) {
  return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function makeId(prefix) {
  return (prefix || "id") + "_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

function orderSignature(o) {
  return [normKey(o.source_key), normKey(o.contractor), normKey(o.yards), normKey(o.concrete_class), normKey(o.release_time), normKey(o.mix_id)].join("|");
}

function findMapping(mappings, plants, facility, tabName) {
  const fKey = normKey(facility);
  const tKey = normKey(tabName);
  const plantIds = new Set(plants.map((p) => p.id));
  for (const m of mappings) {
    if (normKey(m.facility) === fKey && normKey(m.tab_name) === tKey && plantIds.has(m.plant_id)) return m;
  }
  if (!fKey) {
    for (const m of mappings) {
      if (normKey(m.tab_name) === tKey && plantIds.has(m.plant_id)) return m;
    }
  }
  return null;
}

/**
 * Apply one parsed workbook to the database.
 * Returns { targetDates: string[], tabsImported, ordersImported, autoCreated: string[] }
 */
export async function applyWorkbookToDb(db, parsed, fileName, opts = {}) {
  const { data: plants, error: pErr } = await db.from("plants").select("*").order("sort_order");
  if (pErr) throw new Error("Could not load plants: " + pErr.message);
  const { data: mappings, error: mErr } = await db.from("tab_mappings").select("*");
  if (mErr) throw new Error("Could not load tab mappings: " + mErr.message);

  const result = { targetDates: [], tabsImported: 0, ordersImported: 0, autoCreated: [], skippedEmpty: 0 };
  const datesTouched = new Set();

  for (const tab of parsed.tabs) {
    if (tab.isEmpty) { result.skippedEmpty++; continue; }
    const targetDate = opts.forceDate || tab.date || parsed.detectedDate;
    if (!targetDate) continue;

    let plantId = null;
    const mapping = findMapping(mappings, plants, tab.facility, tab.tabName);
    if (mapping) {
      plantId = mapping.plant_id;
    } else {
      // Auto-create a plant + mapping so nothing from a forwarded email is ever lost.
      const baseName = tab.facility ? tab.facility.replace(/\s*concrete\s*$/i, "").trim() || tab.facility : "";
      const plantName = baseName ? baseName + " - " + tab.tabName : tab.tabName;
      const existingByName = plants.find((p) => normKey(p.name) === normKey(plantName));
      if (existingByName) {
        plantId = existingByName.id;
      } else {
        plantId = makeId("plant");
        const maxOrder = plants.reduce((m, p) => Math.max(m, p.sort_order || 0), -1);
        const newPlant = { id: plantId, name: plantName, producer: tab.facility || "", phone: "", sort_order: maxOrder + 1 };
        const { error } = await db.from("plants").insert(newPlant);
        if (error) throw new Error("Could not create plant " + plantName + ": " + error.message);
        plants.push(newPlant);
        result.autoCreated.push(plantName);
      }
      const newMap = { id: makeId("map"), facility: tab.facility || "", tab_name: tab.tabName, plant_id: plantId };
      const { error: mapErr } = await db.from("tab_mappings").insert(newMap);
      if (mapErr && !String(mapErr.message).includes("duplicate")) throw new Error("Could not save tab mapping: " + mapErr.message);
      mappings.push(newMap);
    }

    // Ensure day + plant row exist without touching manual fields.
    const { error: dayErr } = await db.from("daily_schedules").upsert({ schedule_date: targetDate }, { onConflict: "schedule_date", ignoreDuplicates: true });
    if (dayErr) throw new Error("Could not create schedule day: " + dayErr.message);
    const { data: rowData, error: rowErr } = await db.from("schedule_plant_rows").select("*").eq("schedule_date", targetDate).eq("plant_id", plantId).maybeSingle();
    if (rowErr) throw new Error("Could not load plant row: " + rowErr.message);
    let row = rowData;
    if (!row) {
      const { error } = await db.from("schedule_plant_rows").upsert(
        { schedule_date: targetDate, plant_id: plantId },
        { onConflict: "schedule_date,plant_id", ignoreDuplicates: true }
      );
      if (error) throw new Error("Could not create plant row: " + error.message);
      row = { hidden_order_ids: [] };
    }

    const sourceKey = normKey(tab.facility) + "::" + normKey(tab.tabName);
    const { data: existing, error: exErr } = await db.from("schedule_orders").select("*")
      .eq("schedule_date", targetDate).eq("plant_id", plantId).eq("kind", "imported").eq("source_key", sourceKey);
    if (exErr) throw new Error("Could not load existing orders: " + exErr.message);

    const hidden = new Set(Array.isArray(row.hidden_order_ids) ? row.hidden_order_ids : []);
    const prevHiddenSigs = new Set((existing || []).filter((o) => hidden.has(o.id)).map(orderSignature));
    const removedIds = new Set((existing || []).map((o) => o.id));
    if (removedIds.size) {
      const { error } = await db.from("schedule_orders").delete().in("id", Array.from(removedIds));
      if (error) throw new Error("Could not replace old orders: " + error.message);
    }
    const newHidden = Array.from(hidden).filter((id) => !removedIds.has(id));

    const inserts = tab.orders.map((o, idx) => {
      const ord = {
        id: makeId("ord"),
        schedule_date: targetDate,
        plant_id: plantId,
        kind: "imported",
        source_key: sourceKey,
        source_file: fileName,
        facility: tab.facility || "",
        tab_name: tab.tabName,
        contractor: o.contractor || "",
        yards: o.yards || "",
        concrete_class: o.concreteClass || "",
        release_time: o.releaseTime || "",
        release_time_minutes: typeof o.releaseTimeMinutes === "number" ? o.releaseTimeMinutes : null,
        location: o.location || "",
        contract_permit: o.contractPermit || "",
        mix_id: o.mixId || "",
        import_index: idx
      };
      if (prevHiddenSigs.has(orderSignature(ord))) newHidden.push(ord.id);
      return ord;
    });
    if (inserts.length) {
      const { error } = await db.from("schedule_orders").insert(inserts);
      if (error) throw new Error("Could not save orders: " + error.message);
    }
    result.ordersImported += inserts.length;

    if (JSON.stringify(newHidden) !== JSON.stringify(Array.from(hidden))) {
      await db.from("schedule_plant_rows").update({ hidden_order_ids: newHidden }).eq("schedule_date", targetDate).eq("plant_id", plantId);
    }

    // Auto-discover classes
    const classes = Array.from(new Set(tab.orders.map((o) => String(o.concreteClass || "").trim()).filter(Boolean)));
    if (classes.length) {
      await db.from("class_rules").upsert(classes.map((c) => ({ concrete_class: c, rule: "show" })), { onConflict: "concrete_class", ignoreDuplicates: true });
    }

    // Replace DMF-16 notes for this source
    const { data: day } = await db.from("daily_schedules").select("form_notes").eq("schedule_date", targetDate).maybeSingle();
    let notes = Array.isArray(day && day.form_notes) ? day.form_notes : [];
    notes = notes.filter((n) => n.sourceKey !== sourceKey);
    if (tab.notes && tab.notes.trim()) {
      notes.push({
        id: makeId("note"),
        sourceKey,
        facility: tab.facility || "",
        tabName: tab.tabName,
        plantId,
        text: tab.notes.trim(),
        sourceFile: fileName,
        importedAt: new Date().toISOString()
      });
    }
    await db.from("daily_schedules").update({ form_notes: notes }).eq("schedule_date", targetDate);

    result.tabsImported++;
    datesTouched.add(targetDate);
  }
  result.targetDates = Array.from(datesTouched).sort();
  return result;
}
