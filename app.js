const $ = id => document.getElementById(id);
const fmt = d3.timeFormat("%b %-d, %Y");
const active = new Set(Object.keys(TYPES));
let events = [], suggestions = [], highlighted = -1, request = 0, typing = 0, timer;

/* ---------- search ---------- */
function closeSuggestions() {
  typing++; clearTimeout(timer);
  suggestions = []; highlighted = -1;
  $("suggestions").hidden = true;
  $("address").setAttribute("aria-expanded", "false");
}

function drawSuggestions() {
  d3.select("#suggestions").property("hidden", !suggestions.length)
    .selectAll("li").data(suggestions).join("li")
    .attr("role", "option").attr("aria-selected", (_, i) => i === highlighted)
    .text(d => d.label).on("click", (_, d) => show(d));
  $("address").setAttribute("aria-expanded", suggestions.length > 0);
}

$("address").addEventListener("input", e => {
  closeSuggestions();
  const text = e.target.value.trim(), mine = typing;
  if (text.length < 4) return;
  timer = setTimeout(async () => {
    try {
      const found = await findAddresses(text);
      if (mine === typing) { suggestions = found; drawSuggestions(); }
    } catch (error) { console.warn(error); }
  }, 250);
});

$("address").addEventListener("keydown", e => {
  if (e.key === "Escape") return closeSuggestions();
  if (!suggestions.length || !["ArrowDown", "ArrowUp"].includes(e.key)) return;
  e.preventDefault();
  const step = e.key === "ArrowDown" ? 1 : -1;
  highlighted = highlighted < 0 ? (step > 0 ? 0 : suggestions.length - 1)
    : (highlighted + step + suggestions.length) % suggestions.length;
  drawSuggestions();
});

$("search").addEventListener("submit", e => {
  e.preventDefault();
  if (suggestions[highlighted]) return show(suggestions[highlighted]);
  search($("address").value.trim());
});

async function search(text) {
  if (!text) return;
  closeSuggestions();
  const mine = ++request;
  $("results").hidden = true;
  $("status").textContent = "Looking up address…";
  try {
    const found = await findAddresses(text, "search");
    if (mine !== request) return;
    if (!found.length) $("status").textContent = "No NYC address found. Try adding the borough.";
    else if (found.length === 1) show(found[0]);
    else {
      $("status").textContent = "Pick the matching address from the list.";
      suggestions = found; drawSuggestions();
    }
  } catch (error) {
    if (mine === request) $("status").textContent = "Address lookup failed. Please try again.";
  }
}

async function show(place) {
  closeSuggestions();
  const mine = ++request;
  $("address").value = place.label;
  $("results").hidden = true;
  $("tooltip").hidden = true;
  $("status").textContent = "Gathering records from NYC Open Data…";
  const data = await loadHistory(place);
  if (mine !== request) return;
  events = data.events.map((e, i) => ({ ...e, id: i }));
  const notes = [];
  if (data.failed.length) notes.push(`Could not load: ${data.failed.join(", ")}.`);
  if (data.capped.length) notes.push(`Only the first ${LIMIT} records loaded for: ${data.capped.join(", ")}.`);
  if (!events.length) notes.unshift(data.failed.length ? "No records to show." : "No records found for this address.");
  $("status").textContent = notes.join(" ");
  history.replaceState(null, "", "?address=" + encodeURIComponent(place.label));
  if (!events.length) return;
  $("place").textContent = place.label;
  $("detail").hidden = true;
  $("results").hidden = false;
  render();
}

/* ---------- filters ---------- */
function drawFilters() {
  const groups = d3.group(events, d => d.type);
  d3.select("#filters").selectAll("button").data(Object.keys(TYPES)).join("button")
    .attr("type", "button").attr("aria-pressed", t => active.has(t))
    .style("--type", t => TYPES[t].color)
    .html(t => {
      const list = groups.get(t) || []; // newest first
      return `<span>${TYPES[t].label}</span><strong>${list.length}</strong>
        <small>${TYPES[t].about}</small>
        <small>${list.length ? "Latest: " + fmt(list[0].date) : "None found"}</small>`;
    })
    .on("click", (_, t) => {
      active.has(t) ? active.delete(t) : active.add(t);
      $("detail").hidden = true;
      render();
    });
}

/* ---------- charts ---------- */
const fullDomain = () => {
  const [a, b] = d3.extent(events, d => d.date);
  return [d3.timeMonth.offset(a, -3), d3.timeMonth.offset(b, 3)];
};

function render() {
  drawFilters();
  drawTimeline();
  drawList();
}

const visible = () => events.filter(e => active.has(e.type));

function drawTimeline() {
  const box = d3.select("#timeline"); box.selectAll("*").remove();
  const types = Object.keys(TYPES).filter(t => active.has(t));
  if (!types.length) { box.append("p").style("padding", "0 16px").text("Turn on at least one event type."); return; }
  const width = $("timeline").clientWidth, lane = 78, left = 120, right = 16;
  const height = types.length * lane + 32;
  const x = d3.scaleTime(fullDomain(), [left, width - right]);
  const y = d3.scaleBand(types, [0, types.length * lane]);
  const svg = box.append("svg").attr("viewBox", `0 0 ${width} ${height}`)
    .attr("role", "img").attr("aria-label", "Timeline of events. The same events are listed in the table below.");
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${height - 32})`)
    .call(d3.axisBottom(x).ticks(Math.max(3, width / 100)));
  const rows = svg.selectAll(".r").data(types).join("g").attr("transform", t => `translate(0,${y(t)})`);
  rows.append("line").attr("class", "lane").attr("x1", 0).attr("x2", width).attr("y1", lane).attr("y2", lane);
  rows.append("text").attr("class", "lane-label").attr("x", 10).attr("y", lane / 2 + 4).text(t => TYPES[t].label);
  // A fixed spread within each lane keeps same-day events from hiding each other.
  svg.append("g").selectAll("circle").data(visible()).join("circle")
    .attr("class", "dot").attr("r", 5).attr("fill", d => TYPES[d.type].color)
    .attr("cx", d => x(d.date))
    .attr("cy", d => y(d.type) + 12 + ((d.id * 0.618034) % 1) * (lane - 24))
    .on("pointerenter pointermove", (ev, d) => tip(ev, d))
    .on("pointerleave", () => $("tooltip").hidden = true)
    .on("click", function (_, d) {
      svg.selectAll(".dot").classed("picked", false);
      d3.select(this).classed("picked", true);
      detail(d);
    });
}

/* ---------- details ---------- */
// City text is inserted with .text() so it is never treated as HTML.
function fill(el, d, short) {
  const s = d3.select(el); s.selectAll("*").remove();
  s.append("strong").text(d.title);
  s.append("div").text(`${fmt(d.date)} · ${d.source}`);
  const info = short && d.info.length > 160 ? d.info.slice(0, 160) + "…" : d.info;
  s.append("div").text(info);
}

function tip(ev, d) {
  const t = $("tooltip"); fill(t, d, true); t.hidden = false;
  t.style.left = Math.max(8, Math.min(ev.clientX + 14, innerWidth - t.offsetWidth - 8)) + "px";
  t.style.top = Math.max(8, Math.min(ev.clientY + 14, innerHeight - t.offsetHeight - 8)) + "px";
}

function detail(d) {
  const el = $("detail"); fill(el, d, false);
  el.style.borderLeftColor = TYPES[d.type].color; el.hidden = false;
}

function drawList() {
  const list = visible(), shown = list.slice(0, 300);
  $("listTitle").textContent = list.length > shown.length
    ? `Events (newest ${shown.length} of ${list.length})` : `Events (${list.length})`;
  const tr = d3.select("#rows").html("").selectAll("tr").data(shown).join("tr");
  tr.append("td").text(d => fmt(d.date));
  tr.append("td").text(d => TYPES[d.type].label);
  tr.append("td").text(d => d.title + (d.info ? " · " + d.info : ""));
}

let lastWidth = innerWidth;
addEventListener("resize", () => {
  if (innerWidth !== lastWidth && !$("results").hidden) render();
  lastWidth = innerWidth;
});

// Shared links such as ?address=120+Broadway load automatically.
const shared = new URLSearchParams(location.search).get("address");
if (shared) {
  $("address").value = shared;
  findAddresses(shared, "search").then(f => f.length ? show(f.find(p => p.label === shared) || f[0]) : search(shared))
    .catch(() => search(shared));
}
