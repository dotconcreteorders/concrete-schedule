// Minimal supabase-js-like query builder backed by PGlite, enough for the Edge Function code paths.
export function fakeClient(db, user = null) {
  const ident = (s) => '"' + String(s).replace(/"/g, '""') + '"';
  function from(table) {
    const q = { type: null, cols: "*", filters: [], payload: null, opts: {}, orderBy: null, limitN: null, single: null, returning: null };
    const b = {
      select(cols = "*") { if (!q.type) q.type = "select"; else q.returning = cols; q.cols = cols; return b; },
      insert(p) { q.type = "insert"; q.payload = p; return b; },
      upsert(p, o = {}) { q.type = "upsert"; q.payload = p; q.opts = o; return b; },
      update(p) { q.type = "update"; q.payload = p; return b; },
      delete() { q.type = "delete"; return b; },
      eq(c, v) { q.filters.push([c, "=", v]); return b; },
      neq(c, v) { q.filters.push([c, "<>", v]); return b; },
      is(c, v) { q.filters.push([c, "is", v]); return b; },
      in(c, arr) { q.filters.push([c, "in", arr]); return b; },
      gte(c, v) { q.filters.push([c, ">=", v]); return b; },
      order(c, o = {}) { q.orderBy = [c, o.ascending === false ? "desc" : "asc"]; return b; },
      limit(n) { q.limitN = n; return b; },
      maybeSingle() { q.single = "maybe"; return b; },
      single() { q.single = "one"; return b; },
      then(res, rej) { return run().then(res, rej); }
    };
    async function run() {
      try {
        const params = [];
        const P = (v) => { params.push(v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v); return "$" + params.length; };
        const where = () => {
          if (!q.filters.length) return "";
          return " where " + q.filters.map(([c, op, v]) => {
            if (op === "in") return ident(c) + " in (" + v.map((x) => P(x)).join(",") + ")";
            if (op === "is") return ident(c) + " is " + (v === null ? "null" : String(v));
            return ident(c) + " " + op + " " + P(v);
          }).join(" and ");
        };
        let sql;
        const t = "public." + ident(table);
        if (q.type === "select") {
          sql = "select * from " + t + where() + (q.orderBy ? " order by " + ident(q.orderBy[0]) + " " + q.orderBy[1] : "") + (q.limitN ? " limit " + q.limitN : "");
        } else if (q.type === "insert" || q.type === "upsert") {
          const rows = Array.isArray(q.payload) ? q.payload : [q.payload];
          const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
          sql = "insert into " + t + " (" + cols.map(ident).join(",") + ") values " +
            rows.map((r) => "(" + cols.map((c) => (c in r ? P(r[c]) : "default")).join(",") + ")").join(",");
          if (q.type === "upsert") {
            const conflict = q.opts.onConflict || "id";
            if (q.opts.ignoreDuplicates) sql += " on conflict (" + conflict + ") do nothing";
            else sql += " on conflict (" + conflict + ") do update set " + cols.filter((c) => !conflict.split(",").includes(c)).map((c) => ident(c) + "=excluded." + ident(c)).join(",");
          }
          if (q.returning) sql += " returning *";
        } else if (q.type === "update") {
          const cols = Object.keys(q.payload);
          sql = "update " + t + " set " + cols.map((c) => ident(c) + "=" + P(q.payload[c])).join(",") + where() + (q.returning ? " returning *" : "");
        } else if (q.type === "delete") {
          sql = "delete from " + t + where();
        }
        const r = await db.query(sql, params);
        let data = r.rows.map((row) => { const o = {}; for (const [k, v] of Object.entries(row)) o[k] = v instanceof Date ? (k === "schedule_date" || k === "target_date" ? v.toISOString().slice(0, 10) : v.toISOString()) : v; return o; });
        if (q.type !== "select" && !q.returning) data = null;
        if (q.single) data = data && data.length ? data[0] : null;
        return { data, error: null };
      } catch (e) {
        return { data: null, error: { message: e.message } };
      }
    }
    return b;
  }
  return { from, auth: { getUser: async (tok) => (user && tok === user.token ? { data: { user: { id: user.id } } } : { data: { user: null }, error: { message: "bad" } }) } };
}
