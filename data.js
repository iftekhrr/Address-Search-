// Everything about fetching and cleaning NYC data lives here.
const GEO = "https://geosearch.planninglabs.nyc/v2";
const SODA = "https://data.cityofnewyork.us/resource";
const APP_TOKEN = ""; // optional: a free NYC Open Data app token raises rate limits
const LIMIT = 1000;   // newest records requested from each dataset

const TYPES = {
  violation: { label: "Violations", color: "#a3202c", about: "Problems cited by city inspectors" },
  complaint: { label: "311 complaints", color: "#b7791f", about: "Issues people reported" },
  permit:    { label: "Permits",    color: "#2f6f6a", about: "Construction and repair work" }
};

// Handles ISO dates, MM/DD/YYYY and YYYYMMDD (the city uses all three).
function parseDate(s) {
  if (!s) return null;
  let m, y, mo, d;
  if ((m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/))) [, y, mo, d] = m;
  else if ((m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/))) [, mo, d, y] = m;
  else return null;
  const date = new Date(+y, mo - 1, +d);
  const ok = date.getMonth() === mo - 1 && +y > 1850 && date <= new Date();
  return ok ? date : null;
}

const clean = (...parts) => parts.filter(Boolean).join(" · ").replace(/\s+/g, " ").trim();

// One entry per dataset. bin = building ID, bbl = tax lot ID.
const SOURCES = [
  { name: "DOB permits", type: "permit", id: "ipu4-2q9a",
    where: p => p.bin && `bin__='${p.bin}'`,
    map: r => ({ date: r.issuance_date || r.filing_date,
      title: clean("Permit " + (r.permit_type || ""), r.job_type && "job type " + r.job_type),
      info: clean(r.permit_status, r.work_type, r.permittee_s_business_name) }) },
  { name: "DOB NOW permits", type: "permit", id: "rbx6-tga4", order: "issued_date DESC",
    where: p => p.bin && `bin='${p.bin}'`,
    map: r => ({ date: r.issued_date || r.approved_date,
      title: clean(r.work_type || "Work", "permit"),
      info: clean(r.permit_status, r.job_description) }) },
  { name: "DOB violations", type: "violation", id: "3h2n-5cm9", order: "issue_date DESC",
    where: p => p.bin && `bin='${p.bin}'`,
    map: r => ({ date: r.issue_date,
      title: clean("DOB violation", (r.violation_type || "").replace(/\s{2,}/g, ", ")),
      info: clean(r.violation_category, r.description, r.disposition_comments) }) },
  { name: "HPD violations", type: "violation", id: "wvxf-dwi5", order: "inspectiondate DESC",
    where: p => p.bin && `bin='${p.bin}'`,
    map: r => ({ date: r.inspectiondate,
      title: clean("Housing violation", r.class && "class " + r.class),
      info: clean(r.currentstatus, r.apartment && "Apt " + r.apartment, r.novdescription) }) },
  ...["erm2-nwe9", "76ig-c548"].map((id, i) => ({
    name: i ? "311 (2010–2019)" : "311 (2020–now)", type: "complaint", id, order: "created_date DESC",
    where: p => p.bbl && `bbl='${p.bbl}'`,
    map: r => ({ date: r.created_date,
      title: clean(r.complaint_type, r.descriptor),
      info: clean(r.status, r.resolution_description) }) }))
];

async function getJSON(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

async function findAddresses(text, mode = "autocomplete") {
  const json = await getJSON(`${GEO}/${mode}?text=${encodeURIComponent(text)}&size=5`);
  return json.features.map(f => {
    const pad = f.properties.addendum?.pad || {};
    // BINs like 1000000 are placeholders for "unknown building".
    const bin = /^[1-5]000000$/.test(pad.bin) ? "" : pad.bin || "";
    return { label: f.properties.label, bin: bin.replace(/\D/g, ""), bbl: (pad.bbl || "").replace(/\D/g, "") };
  }).filter(p => p.bin || p.bbl);
}

async function loadHistory(place) {
  const results = await Promise.all(SOURCES.map(async src => {
    const where = src.where(place);
    if (!where) return { src, rows: [] };
    const q = new URLSearchParams({ $where: where, $limit: LIMIT });
    if (src.order) q.set("$order", src.order);
    if (APP_TOKEN) q.set("$$app_token", APP_TOKEN);
    try { return { src, rows: await getJSON(`${SODA}/${src.id}.json?${q}`) }; }
    catch (error) { console.warn(src.name, error); return { src, rows: [], failed: true }; }
  }));
  const events = results.flatMap(({ src, rows }) => rows.map(r => {
    const e = src.map(r);
    return { ...e, date: parseDate(e.date), type: src.type, source: src.name };
  })).filter(e => e.date).sort((a, b) => b.date - a.date);
  return {
    events,
    failed: results.filter(r => r.failed).map(r => r.src.name),
    capped: results.filter(r => r.rows.length === LIMIT).map(r => r.src.name)
  };
}
