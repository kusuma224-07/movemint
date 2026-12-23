// =====================================================
// MoveMint script.js  (Phase 2: working workout tracker)
//   PART 1: Data layer     (the only code that touches localStorage)
//   PART 2: Helpers        (dates, formatting, safety)
//   PART 3: Features       (checklist, sessions, challenge, chart, history)
//   PART 4: Start-up
// =====================================================

const CHALLENGE_DAYS = 15;
const MET = 5; // rough effort level of moderate exercise, used ONLY for calorie estimates
const $ = (id) => document.getElementById(id);

// ---------- PART 1: DATA LAYER ----------
// The rest of the app only calls `Data.something()`, never localStorage directly.
// When we move to Flask + SQLite, we only rewrite the functions in this part
// (for example getSessions() will call fetch("/api/sessions")).
// Remember: localStorage lives in ONE browser on ONE device. It does NOT sync between devices.

const Store = {
  read(key, fallback) {
    try {
      const raw = localStorage.getItem("movemint:" + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  },
  write(key, value) {
    try { localStorage.setItem("movemint:" + key, JSON.stringify(value)); }
    catch (e) { $("storage-warning").hidden = false; }
  }
};

const Data = {
  getExercises:     () => Store.read("exercises", []),
  saveExercises:    (v) => Store.write("exercises", v),
  getChecklistDay:  () => Store.read("checklistDay", null),
  saveChecklistDay: (v) => Store.write("checklistDay", v),
  getChallenge:     () => Store.read("challenge", { startDate: null, completedDays: [] }),
  saveChallenge:    (v) => Store.write("challenge", v),
  getSessions:      () => Store.read("sessions", []),
  saveSessions:     (v) => Store.write("sessions", v),
  getActive:        () => Store.read("activeSession", null),
  saveActive:       (v) => Store.write("activeSession", v),
  getWeight:        () => Store.read("weightKg", null),
  saveWeight:       (v) => Store.write("weightKg", v)
};

// ---------- PART 2: HELPERS ----------

const pad = (n) => String(n).padStart(2, "0");
const asArray = (x) => (Array.isArray(x) ? x : []);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// Dates are stored as "YYYY-MM-DD" in YOUR local time (not UTC), so "today" is always correct.
function dateKey(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
const todayKey = () => dateKey(new Date());
function parseKey(key) { const [y, m, d] = key.split("-").map(Number); return new Date(y, m - 1, d); }
function daysBetween(fromKey, toKey) {
  const a = parseKey(fromKey), b = parseKey(toKey);
  const utc = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((utc(b) - utc(a)) / 86400000);
}

const formatDate = (key) => parseKey(key).toLocaleDateString("en-US",
  { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const formatTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function formatDur(sec) {
  const m = Math.floor(sec / 60), s = sec % 60;
  if (m === 0) return `${s} sec`;
  return s ? `${m} min ${s} sec` : `${m} min`;
}

// Anything the user types is escaped before going into the page (prevents broken or unsafe HTML)
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function setMsg(id, text, ok = false) {
  $(id).textContent = text;
  $(id).className = "form-msg" + (ok ? " ok" : "");
}

// Informational estimate only: MET x body weight (kg) x hours. Returns null if no weight is saved.
function estKcal(seconds) {
  return weightKg ? Math.round(MET * weightKg * (seconds / 3600)) : null;
}

// ---------- LOAD SAVED DATA ----------
let exercises = asArray(Data.getExercises()).filter((e) => e && e.id && e.name && e.minutes > 0);
let sessions = asArray(Data.getSessions()).filter((s) => s && typeof s.durationSec === "number" && typeof s.date === "string");
let challenge = loadChallenge();
let activeSession = Data.getActive();
if (!activeSession || typeof activeSession.startedAt !== "number") activeSession = null;
let weightKg = Data.getWeight();
let editingId = null;       // id of the exercise being edited, or null
let showAllHistory = false;
let timerId = null;

function loadChallenge() {
  const c = Data.getChallenge() || {};
  return {
    startDate: typeof c.startDate === "string" ? c.startDate : null,
    completedDays: asArray(c.completedDays).filter((d) => d >= 1 && d <= CHALLENGE_DAYS)
  };
}

// The checklist is DAILY: ticks reset on a new day, but your exercise list stays.
function resetChecklistIfNewDay() {
  if (Data.getChecklistDay() !== todayKey()) {
    exercises.forEach((e) => { e.completed = false; });
    Data.saveExercises(exercises);
    Data.saveChecklistDay(todayKey());
  }
}

// ---------- PART 3A: DAILY CHECKLIST ----------

function validateExercise(name, minutesText) {
  if (!name) return "Please enter an exercise name.";
  if (name.length > 40) return "Exercise names can be up to 40 characters.";
  const minutes = Number(minutesText);
  if (minutesText === "" || !Number.isInteger(minutes) || minutes < 1 || minutes > 180) {
    return "Duration must be a whole number from 1 to 180 minutes.";
  }
  return "";
}

function renderChecklist() {
  $("checklist").innerHTML = exercises.map((ex) => `
    <li>
      <label>
        <input type="checkbox" data-id="${ex.id}" ${ex.completed ? "checked" : ""}>
        <span class="name">${escapeHtml(ex.name)}</span>
        <span class="detail">${ex.minutes} min</span>
      </label>
      <button class="icon-btn" type="button" data-action="edit" data-id="${ex.id}" aria-label="Edit ${escapeHtml(ex.name)}">✏️</button>
      <button class="icon-btn" type="button" data-action="delete" data-id="${ex.id}" aria-label="Delete ${escapeHtml(ex.name)}">🗑️</button>
    </li>`).join("");
  $("checklist-empty").hidden = exercises.length > 0;
  renderChecklistStats();
}

// Counts and minutes are calculated from the list every time, never typed in by hand.
function renderChecklistStats() {
  const done = exercises.filter((e) => e.completed);
  const doneMinutes = done.reduce((sum, e) => sum + e.minutes, 0);
  $("check-count").textContent = `${done.length} / ${exercises.length}`;
  $("check-bar").style.width = exercises.length ? `${(done.length / exercises.length) * 100}%` : "0%";
  $("check-minutes").textContent = exercises.length ? `Completed exercise minutes: ${doneMinutes}` : "";
  $("stat-done").textContent = done.length;
  $("stat-checkmin").textContent = doneMinutes;
}

function stopEditing() {
  editingId = null;
  $("exercise-form").reset();
  $("ex-submit").textContent = "Add";
  $("ex-cancel").hidden = true;
}

$("exercise-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("ex-name").value.trim();
  const minutesText = $("ex-min").value.trim();
  const error = validateExercise(name, minutesText);
  if (error) return setMsg("ex-msg", error);

  if (editingId) {
    const ex = exercises.find((x) => x.id === editingId);
    if (ex) { ex.name = name; ex.minutes = Number(minutesText); }
  } else {
    exercises.push({ id: newId(), name, minutes: Number(minutesText), completed: false });
  }
  Data.saveExercises(exercises);
  stopEditing();
  setMsg("ex-msg", "");
  renderChecklist();
});

$("ex-cancel").addEventListener("click", () => { stopEditing(); setMsg("ex-msg", ""); });

// One listener handles every checkbox and button in the list
$("checklist").addEventListener("change", (e) => {
  const ex = exercises.find((x) => x.id === e.target.dataset.id);
  if (!ex) return;
  ex.completed = e.target.checked;
  Data.saveExercises(exercises);
  renderChecklistStats();
});

$("checklist").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const ex = exercises.find((x) => x.id === btn.dataset.id);
  if (!ex) return;

  if (btn.dataset.action === "edit") {
    editingId = ex.id;
    $("ex-name").value = ex.name;
    $("ex-min").value = ex.minutes;
    $("ex-submit").textContent = "Save changes";
    $("ex-cancel").hidden = false;
    $("ex-name").focus();
  } else if (confirm(`Delete "${ex.name}" from your checklist?`)) {
    exercises = exercises.filter((x) => x.id !== ex.id);
    Data.saveExercises(exercises);
    if (editingId === ex.id) stopEditing();
    renderChecklist();
  }
});

// ---------- PART 3B: WORKOUT SESSIONS ----------

function tickTimer() {
  const sec = Math.floor((Date.now() - activeSession.startedAt) / 1000);
  $("timer").textContent = `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`;
}
function stopTimer() { clearInterval(timerId); timerId = null; }

function renderSession() {
  const active = activeSession !== null;
  $("session-status").textContent = active ? "Workout in progress" : "Ready when you are";
  $("timer").hidden = !active;
  $("session-btn").textContent = active ? "Finish workout" : "Start workout";
  $("discard-btn").hidden = !active;

  stopTimer();
  if (active) { tickTimer(); timerId = setInterval(tickTimer, 1000); }

  const todaySec = sessions.filter((s) => s.date === todayKey()).reduce((t, s) => t + s.durationSec, 0);
  $("stat-tracked").textContent = Math.round(todaySec / 60);
}

$("session-btn").addEventListener("click", () => {
  if (!activeSession) {
    activeSession = { startedAt: Date.now() };       // survives a refresh
    Data.saveActive(activeSession);
  } else {
    const endedAt = Date.now();
    sessions.push({
      id: newId(),
      date: dateKey(new Date(activeSession.startedAt)),
      startedAt: activeSession.startedAt,
      endedAt,
      durationSec: Math.max(1, Math.round((endedAt - activeSession.startedAt) / 1000)),
      // Snapshot of what you ticked, so history stays correct even if you edit the checklist later
      exercises: exercises.filter((e) => e.completed).map((e) => ({ name: e.name, minutes: e.minutes }))
    });
    Data.saveSessions(sessions);
    activeSession = null;
    Data.saveActive(null);
  }
  renderAll();
});

$("discard-btn").addEventListener("click", () => {
  if (!confirm("Discard this workout? Nothing will be saved.")) return;
  activeSession = null;
  Data.saveActive(null);
  renderAll();
});

// ---------- PART 3C: 15-DAY CHALLENGE ----------

const todayHasSession = () => sessions.some((s) => s.date === todayKey());

// Works out where you are from the start date. Day 1 is the start date itself.
function challengeStatus() {
  if (!challenge.startDate) return { state: "not-started" };
  const diff = daysBetween(challenge.startDate, todayKey());
  if (diff < 0) return { state: "upcoming", daysUntil: -diff };
  if (diff >= CHALLENGE_DAYS) return { state: "ended" };
  return { state: "active", day: diff + 1 };
}

function renderChallenge() {
  const st = challengeStatus();
  const done = challenge.completedDays;
  const pct = Math.round((done.length / CHALLENGE_DAYS) * 100);
  const started = st.state !== "not-started";

  // Label
  let label = "Not started", hint = "Choose a start date. Day 1 is that date.";
  if (st.state === "upcoming") {
    label = st.daysUntil === 1 ? "Starts tomorrow" : `Starts in ${st.daysUntil} days`;
    hint = `Day 1 is ${formatDate(challenge.startDate)}.`;
  } else if (st.state === "active") {
    label = `Day ${st.day} of ${CHALLENGE_DAYS}`;
    if (done.includes(st.day)) hint = `Day ${st.day} is complete. See you tomorrow!`;
    else if (todayHasSession()) hint = `You finished a workout today. Mark Day ${st.day} complete.`;
    else hint = `Finish a workout session today to unlock Day ${st.day}.`;
  } else if (st.state === "ended") {
    label = "Challenge ended";
    hint = "The 15 days are over. Reset to start a new challenge.";
  }
  $("challenge-label").textContent = label;
  $("challenge-hint").textContent = hint;

  // Exactly 15 circles
  let html = "";
  for (let d = 1; d <= CHALLENGE_DAYS; d++) {
    let cls = "day";
    const isDone = done.includes(d);
    if (isDone) cls += " done";
    if (st.state === "active" && d === st.day) cls += " today";
    if (!isDone && ((st.state === "active" && d < st.day) || st.state === "ended")) cls += " missed";
    html += `<div class="${cls}">${d}</div>`;
  }
  $("days").innerHTML = html;

  $("ch-done").textContent = done.length;
  $("ch-left").textContent = CHALLENGE_DAYS - done.length;
  $("ch-pct").textContent = `${pct}%`;
  $("challenge-bar").style.width = `${pct}%`;

  // Buttons and form
  $("start-form").hidden = started;
  if (!started && !$("start-date").value) $("start-date").value = todayKey();
  $("reset-btn").hidden = !started;
  $("complete-btn").hidden = st.state !== "active";
  if (st.state === "active") {
    const isDone = done.includes(st.day);
    $("complete-btn").textContent = isDone ? `Day ${st.day} complete ✓` : `Mark Day ${st.day} complete`;
    $("complete-btn").disabled = isDone || !todayHasSession();
  }
}

$("start-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const value = $("start-date").value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return setMsg("start-msg", "Please pick a start date.");
  if (Math.abs(daysBetween(todayKey(), value)) > 365) return setMsg("start-msg", "Pick a date within a year of today.");
  challenge = { startDate: value, completedDays: [] };
  Data.saveChallenge(challenge);
  setMsg("start-msg", "");
  renderChallenge();
});

// A day can only be completed today, and only after a saved workout session today
$("complete-btn").addEventListener("click", () => {
  const st = challengeStatus();
  if (st.state !== "active" || !todayHasSession() || challenge.completedDays.includes(st.day)) return;
  challenge.completedDays.push(st.day);
  Data.saveChallenge(challenge);
  renderChallenge();
});

$("reset-btn").addEventListener("click", () => {
  if (!confirm("Reset the 15-day challenge? This clears the start date and all completed days. Your saved workout sessions are kept.")) return;
  challenge = { startDate: null, completedDays: [] };
  Data.saveChallenge(challenge);
  renderChallenge();
});

// ---------- PART 3D: WEEKLY CHART ----------

function renderChart() {
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const now = new Date();
  const mondayOffset = (now.getDay() + 6) % 7;       // Sunday=0 becomes Monday=0

  const week = names.map((name, i) => {
    const key = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset + i));
    const sec = sessions.filter((s) => s.date === key).reduce((t, s) => t + s.durationSec, 0);
    return { name, minutes: Math.round(sec / 60), isToday: i === mondayOffset };
  });

  const max = Math.max(...week.map((d) => d.minutes));
  const total = week.reduce((t, d) => t + d.minutes, 0);

  $("chart").innerHTML = week.map((d) => `
    <div class="bar-col ${d.isToday ? "today" : ""}">
      <span class="val">${d.minutes}</span>
      <div class="col" style="height:${max ? (d.minutes / max) * 70 : 0}%"></div>
      <span class="lbl">${d.name}</span>
    </div>`).join("");
  $("week-total").textContent = `${total} min this week`;
  $("chart-empty").hidden = total > 0;
}

// ---------- PART 3E: HISTORY AND TOTALS ----------

function renderHistory() {
  const sorted = [...sessions].sort((a, b) => b.startedAt - a.startedAt);
  const list = showAllHistory ? sorted : sorted.slice(0, 5);

  $("history-empty").hidden = sorted.length > 0;
  $("history-toggle").hidden = sorted.length <= 5;
  $("history-toggle").textContent = showAllHistory ? "Show recent" : `See all (${sorted.length})`;

  // <details> lets you click a session to open its full details, no extra JavaScript needed
  $("history").innerHTML = list.map((s) => {
    const items = asArray(s.exercises);
    const kcal = estKcal(s.durationSec);
    return `
    <li><details>
      <summary>
        <div class="icon">💪</div>
        <div class="info"><strong>${formatDate(s.date)}</strong>
          <span>${formatDur(s.durationSec)} · ${items.length} exercise${items.length === 1 ? "" : "s"} ticked</span></div>
        <span class="when">${formatTime(s.startedAt)}</span>
      </summary>
      <div class="session-detail">
        <p>Started ${formatTime(s.startedAt)}, finished ${formatTime(s.endedAt)}. Duration: ${formatDur(s.durationSec)}.</p>
        <p>${kcal === null ? "Add your body weight to see a calorie estimate." : `About ${kcal} kcal (estimate only).`}</p>
        ${items.length
          ? `<ul>${items.map((x) => `<li>${escapeHtml(x.name)} · ${x.minutes} min</li>`).join("")}</ul>`
          : "<p>No exercises were ticked in this session.</p>"}
      </div>
    </details></li>`;
  }).join("");
}

$("history-toggle").addEventListener("click", () => { showAllHistory = !showAllHistory; renderHistory(); });

function renderTotals() {
  const totalSec = sessions.reduce((t, s) => t + s.durationSec, 0);
  const kcal = estKcal(totalSec);
  $("total-min").textContent = Math.round(totalSec / 60);
  $("total-sessions").textContent = sessions.length;
  $("total-kcal").textContent = kcal === null ? "–" : `~${kcal}`;
}

$("weight-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("weight").value.trim();
  if (text === "") {                                  // empty = remove the weight
    weightKg = null;
  } else {
    const w = Number(text);
    if (!Number.isFinite(w) || w < 30 || w > 300) return setMsg("weight-msg", "Enter a weight between 30 and 300 kg, or leave it empty.");
    weightKg = w;
  }
  Data.saveWeight(weightKg);
  setMsg("weight-msg", weightKg ? "Saved. Calories are rough estimates, not targets." : "Weight removed.", true);
  renderTotals();
  renderHistory();
});

// ---------- PART 4: START-UP ----------

function renderAll() {
  renderChecklist();
  renderSession();
  renderChallenge();
  renderChart();
  renderHistory();
  renderTotals();
}

// Warn if the browser cannot store data at all
try { localStorage.setItem("movemint:test", "1"); localStorage.removeItem("movemint:test"); }
catch (e) { $("storage-warning").hidden = false; }

$("today-date").textContent = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
if (weightKg) $("weight").value = weightKg;
resetChecklistIfNewDay();
renderAll();
