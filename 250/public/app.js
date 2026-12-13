const $ = (selector) => document.querySelector(selector);
const money = (cents) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format((cents || 0) / 100);
const timeLabel = (value) => value
  ? new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(value))
  : "—";
const dateTimeLabel = (value) => value
  ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value))
  : "—";
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);
let dashboard = null;
let spots = [];
let currentFilter = "all";
let toastTimer;

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
}

function elapsedLabel(value) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function renderDashboard() {
  if (!dashboard) return;
  const { occupancy, active, recent } = dashboard;
  const rate = occupancy.total ? Math.round((occupancy.occupied / occupancy.total) * 100) : 0;
  $("#total-spots").textContent = occupancy.total;
  $("#occupied-spots").textContent = occupancy.occupied;
  $("#available-spots").textContent = occupancy.available;
  $("#revenue-today").textContent = money(dashboard.revenueTodayCents);
  $("#occupancy-label").textContent = `${rate}% occupancy rate`;
  $("#capacity-label").textContent = `${occupancy.available} available`;
  $("#capacity-progress").style.width = `${rate}%`;
  $("#legend-occupied").textContent = occupancy.occupied;
  $("#legend-available").textContent = occupancy.available;
  $("#legend-maintenance").textContent = occupancy.maintenance;
  $("#active-count").textContent = active.length;

  const previewSpots = spots.slice(0, 24);
  $("#dashboard-spots").innerHTML = previewSpots.map((spot) =>
    `<div class="mini-spot ${escapeHtml(spot.status)}" title="${escapeHtml(spot.number)} · ${escapeHtml(spot.status)}">${escapeHtml(spot.number)}</div>`,
  ).join("");

  $("#active-list").innerHTML = active.length
    ? active.slice(0, 6).map((vehicle) => `
      <div class="active-row">
        <div class="vehicle-avatar">${vehicle.vehicleType === "motorcycle" ? "♧" : vehicle.vehicleType === "van" ? "▰" : "▱"}</div>
        <div class="active-info"><strong>${escapeHtml(vehicle.plate)}</strong><span>${escapeHtml(vehicle.driverName)} · ${escapeHtml(vehicle.vehicleType)}</span></div>
        <div class="active-right"><span class="spot-tag">${escapeHtml(vehicle.spotNumber)}</span><span class="elapsed">${elapsedLabel(vehicle.checkedInAt)}</span><button class="checkout-button" data-checkout="${vehicle.id}">Check out</button></div>
      </div>`).join("")
    : '<div class="empty-state">No vehicles parked right now.</div>';

  $("#recent-table").innerHTML = recent.length
    ? recent.map(renderSessionRow).join("")
    : '<tr><td colspan="6" class="empty-state">Parking activity will appear here.</td></tr>';
}

function renderSessionRow(session) {
  const active = !session.checkedOutAt;
  return `<tr>
    <td><span class="table-vehicle"><span class="table-car">${session.vehicleType === "motorcycle" ? "♧" : session.vehicleType === "van" ? "▰" : "▱"}</span>${escapeHtml(session.plate)}</span></td>
    <td>${escapeHtml(session.driverName)}</td>
    <td>${escapeHtml(session.spotNumber)}</td>
    <td>${timeLabel(session.checkedInAt)}</td>
    <td><span class="badge ${active ? "badge-active" : "badge-closed"}">${active ? "Parked" : "Departed"}</span></td>
    <td class="fee-cell">${active ? "—" : money(session.feeCents)}</td>
  </tr>`;
}

function renderManagedSpots() {
  const search = $("#spot-search").value.trim().toLowerCase();
  const visible = spots.filter((spot) =>
    (currentFilter === "all" || spot.status === currentFilter) &&
    `${spot.number} ${spot.size} ${spot.activePlate || ""}`.toLowerCase().includes(search),
  );
  $("#managed-spots").innerHTML = visible.length
    ? visible.map((spot) => `
      <article class="managed-spot">
        <div class="managed-spot-top">
          <div class="managed-icon">${spot.status === "occupied" ? "▰" : "▱"}</div>
          <select class="spot-status-select status-${escapeHtml(spot.status)}" data-spot-status="${spot.id}" aria-label="Status for spot ${escapeHtml(spot.number)}" ${spot.status === "occupied" ? "disabled" : ""}>
            ${spot.status === "occupied"
              ? '<option value="occupied" selected>Occupied</option>'
              : `<option value="available" ${spot.status === "available" ? "selected" : ""}>Available</option><option value="maintenance" ${spot.status === "maintenance" ? "selected" : ""}>Maintenance</option>`}
          </select>
        </div>
        <h3>${escapeHtml(spot.number)}</h3>
        <p>${escapeHtml(spot.size)} spot${spot.activePlate ? ` · ${escapeHtml(spot.activePlate)}` : ""}</p>
      </article>`).join("")
    : '<div class="empty-state">No spots match this filter.</div>';

  for (const status of ["all", "available", "occupied", "maintenance"]) {
    const count = status === "all" ? spots.length : spots.filter((spot) => spot.status === status).length;
    $(`#filter-${status}-count`).textContent = count;
  }
}

function renderHistory(sessions) {
  $("#history-count").textContent = `${sessions.length} record${sessions.length === 1 ? "" : "s"}`;
  $("#history-table").innerHTML = sessions.length
    ? sessions.map((session) => {
      const active = !session.checkedOutAt;
      return `<tr>
        <td><span class="table-vehicle"><span class="table-car">${session.vehicleType === "motorcycle" ? "♧" : session.vehicleType === "van" ? "▰" : "▱"}</span>${escapeHtml(session.plate)}</span></td>
        <td>${escapeHtml(session.driverName)}</td>
        <td>${escapeHtml(session.spotNumber)}</td>
        <td>${dateTimeLabel(session.checkedInAt)}</td>
        <td>${dateTimeLabel(session.checkedOutAt)}</td>
        <td><span class="badge ${active ? "badge-active" : "badge-closed"}">${active ? "Parked" : "Departed"}</span></td>
        <td class="fee-cell">${active ? "—" : money(session.feeCents)}</td>
      </tr>`;
    }).join("")
    : '<tr><td colspan="7" class="empty-state">No parking records yet.</td></tr>';
}

async function refresh() {
  [dashboard, spots] = await Promise.all([
    api("/api/dashboard"),
    api("/api/spots"),
  ]);
  renderDashboard();
  renderManagedSpots();
}

async function loadHistory() {
  renderHistory(await api("/api/sessions"));
}

function setView(name) {
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === `${name}-view`));
  document.querySelectorAll(".nav-link").forEach((button) => button.classList.toggle("active", button.dataset.view === name));
  $("#breadcrumb-current").textContent = name === "dashboard" ? "Overview" : name === "spots" ? "Parking spots" : "Activity";
  if (name === "activity") loadHistory().catch((error) => showToast(error.message));
}

function openModal(id) {
  const modal = $(`#${id}`);
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
  const input = modal.querySelector("input");
  if (input) setTimeout(() => input.focus(), 0);
}

function closeModal(modal) {
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
}

function updateSpotOptions() {
  const type = $("#vehicle-type").value;
  const compatible = spots.filter((spot) => {
    if (spot.status !== "available") return false;
    return type === "motorcycle" || (type === "car" && ["Standard", "Large"].includes(spot.size)) || (type === "van" && spot.size === "Large");
  });
  $("#spot-choice").innerHTML = `<option value="">Auto-assign best available</option>${compatible.map((spot) =>
    `<option value="${spot.id}">${escapeHtml(spot.number)} · ${escapeHtml(spot.size)}</option>`,
  ).join("")}`;
}

document.querySelectorAll(".nav-link").forEach((button) => button.addEventListener("click", () => setView(button.dataset.view)));
document.querySelectorAll("[data-navigate]").forEach((button) => button.addEventListener("click", () => setView(button.dataset.navigate)));
$("#open-checkin").addEventListener("click", () => {
  $("#checkin-error").textContent = "";
  updateSpotOptions();
  openModal("checkin-modal");
});
$("#activity-checkin").addEventListener("click", () => {
  setView("dashboard");
  $("#checkin-error").textContent = "";
  updateSpotOptions();
  openModal("checkin-modal");
});
$("#open-add-spot").addEventListener("click", () => {
  $("#spot-error").textContent = "";
  openModal("spot-modal");
});
$("#vehicle-type").addEventListener("change", updateSpotOptions);
$("#spot-search").addEventListener("input", renderManagedSpots);
document.querySelectorAll(".filter-chip").forEach((button) => button.addEventListener("click", () => {
  currentFilter = button.dataset.filter;
  document.querySelectorAll(".filter-chip").forEach((chip) => chip.classList.toggle("selected", chip === button));
  renderManagedSpots();
}));
document.querySelectorAll("[data-close-modal]").forEach((button) => button.addEventListener("click", () => closeModal(button.closest(".modal-backdrop"))));
document.querySelectorAll(".modal-backdrop").forEach((backdrop) => backdrop.addEventListener("click", (event) => {
  if (event.target === backdrop) closeModal(backdrop);
}));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") document.querySelectorAll(".modal-backdrop.open").forEach(closeModal);
});

$("#checkin-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const payload = Object.fromEntries(form.entries());
  if (payload.spotId) payload.spotId = Number(payload.spotId);
  $("#checkin-error").textContent = "";
  try {
    const result = await api("/api/check-in", { method: "POST", body: JSON.stringify(payload) });
    closeModal($("#checkin-modal"));
    formElement.reset();
    showToast(`${result.plate} checked in at spot ${result.spotNumber}.`);
    await refresh();
  } catch (error) {
    $("#checkin-error").textContent = error.message;
  }
});

$("#spot-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const payload = Object.fromEntries(new FormData(formElement).entries());
  $("#spot-error").textContent = "";
  try {
    await api("/api/spots", { method: "POST", body: JSON.stringify(payload) });
    closeModal($("#spot-modal"));
    formElement.reset();
    currentFilter = "all";
    document.querySelectorAll(".filter-chip").forEach((chip) => chip.classList.toggle("selected", chip.dataset.filter === "all"));
    await refresh();
    showToast("Parking spot added.");
  } catch (error) {
    $("#spot-error").textContent = error.message;
  }
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-checkout]");
  if (!button) return;
  button.disabled = true;
  try {
    const result = await api("/api/check-out", {
      method: "POST",
      body: JSON.stringify({ sessionId: Number(button.dataset.checkout) }),
    });
    showToast(`Vehicle checked out · ${result.hours} hour${result.hours === 1 ? "" : "s"} · ${money(result.feeCents)}.`);
    await refresh();
    if ($("#activity-view").classList.contains("active")) await loadHistory();
  } catch (error) {
    button.disabled = false;
    showToast(error.message);
  }
});

document.addEventListener("change", async (event) => {
  const select = event.target.closest("[data-spot-status]");
  if (!select) return;
  try {
    await api(`/api/spots/${select.dataset.spotStatus}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: select.value }),
    });
    await refresh();
    showToast(`Spot status updated to ${select.value}.`);
  } catch (error) {
    showToast(error.message);
    await refresh();
  }
});

$("#today-label").textContent = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" }).format(new Date());
refresh().catch((error) => {
  document.querySelector(".page-content").innerHTML = `<section class="panel" style="padding:24px"><h2>Couldn't load the parking system</h2><p>${escapeHtml(error.message)}</p></section>`;
});
setInterval(() => refresh().catch((error) => console.error("Could not refresh parking data:", error)), 30_000);
