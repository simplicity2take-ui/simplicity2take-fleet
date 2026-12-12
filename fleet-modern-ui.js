/* Visual enhancement only. No APIs, credentials, application state or business rules. */
(() => {
  "use strict";
  const FLEET_NAV_ICON = Object.freeze({
  dashboard: `<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>`,
  vehicles: `<path d="M5 17h14a2 2 0 0 0 2-2v-3l-2-2-2-5H7l-2 5-2 2v3a2 2 0 0 0 2 2Z"/><path d="M5 17v2m14-2v2M5 10h14M7 14h2m6 0h2"/>`,
  drivers: `<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2M16 5a3 3 0 0 1 0 6m2 3a4 4 0 0 1 3 4v2"/>`,
  activity: `<path d="M3 12h4l3-7 4 14 3-7h4"/><path d="M3 3v18h18"/>`,
  documents: `<path d="M6 3h8l4 4v14H6zM14 3v5h5M9 12h6m-6 4h6"/>`,
  applications: `<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 5V3h8v2M8 11h8m-8 4h6"/>`,
  alerts: `<path d="M18 8a6 6 0 0 0-12 0c0 7-3 8-3 8h18s-3-1-3-8m-8 11a2 2 0 0 0 4 0"/>`,
  settings: `<circle cx="12" cy="12" r="3"/><path d="M10 3h4l.6 2.4 2 .8L19 5l2 3.5-1.8 1.7v2.6l1.8 1.7-2 3.5-2.4-1.2-2 .8L14 21h-4l-.6-2.4-2-.8L5 19l-2-3.5 1.8-1.7v-2.6L3 9l2-4 2.4 1.2 2-.8Z"/>`,
  shift: `<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>`,
  account: `<circle cx="12" cy="8" r="3.5"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>`
});
  const HERO = `<section class="fleet-overview-intro" aria-label="Visão geral da frota">
      <div>
        <p class="eyebrow">Operação diária</p>
        <h2>Visão geral da frota</h2>
        <p>Consulta os indicadores operacionais e o estado documental.</p>
      </div>
      <div class="fleet-overview-note">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 12h4l3-6 4 12 3-6h4"/></svg>
        <span><strong>Gestão integrada</strong><small>Empresa · Viaturas · Motoristas</small></span>
      </div>
    </section>`;
  const nav = document.getElementById("sideNav");
  const content = document.getElementById("content");
  if (!nav || !content) return;
  function enhanceNavigation() {
    for (const button of nav.querySelectorAll(".nav-item[data-view]")) {
      const current = button.classList.contains("active");
      if (current) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
      const icon = button.querySelector(".nav-icon");
      const path = FLEET_NAV_ICON[button.dataset.view];
      if (!icon || !path || icon.querySelector("svg")) continue;
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = `<svg viewBox="0 0 24 24" focusable="false">${path}</svg>`;
    }
  }
  function enhanceDashboard() {
    const active = nav.querySelector(".nav-item.active");
    if (!active || active.dataset.view !== "dashboard") return;
    const strip = content.querySelector(":scope > .status-strip");
    if (!strip || strip.classList.contains("fleet-overview-metrics")) return;
    strip.classList.add("fleet-overview-metrics");
    strip.insertAdjacentHTML("beforebegin", HERO);
  }
  // Root administrator portal already owns normalized matrícula search and
  // navigation. Reuse those event handlers; do not query or duplicate records.
  const headerAction = document.getElementById("headerAction");
  const search = document.getElementById("globalSearch");
  function enhanceHeader() {
    if (!search) return;
    const admin = !!nav.querySelector('[data-view="dashboard"]');
    const view = nav.querySelector(".nav-item.active")?.dataset.view;
    const supportsVehicleSearch = !!headerAction;
    const inVehicles = admin && view === "vehicles" && supportsVehicleSearch;
    search.hidden = !inVehicles;
    if (search.parentElement) search.parentElement.hidden = !inVehicles;
    if (!headerAction) return; // Pilot route has no existing search handler.
    search.placeholder = "Pesquisar matrícula";
    search.setAttribute("aria-label", "Pesquisar matrícula");
    let quick = document.getElementById("fleetQuickPlate");
    if (!quick) {
      quick = document.createElement("button");
      quick.id = "fleetQuickPlate";
      quick.type = "button";
      quick.className = "secondary-button fleet-quick-plate";
      quick.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4 4"/></svg><span>Pesquisar matrícula</span>';
      quick.addEventListener("click", () => {
        const vehicleNav = nav.querySelector('[data-view="vehicles"]');
        if (!nav.querySelector('[data-view="dashboard"]') || !vehicleNav) return;
        vehicleNav.click();
        // renderApp updates the existing search synchronously.
        search.focus();
        search.select();
      });
      headerAction.before(quick);
    }
    quick.hidden = !admin || inVehicles;
    // Password remains available in Configurações; driver actions stay intact.
    headerAction.hidden = admin && !inVehicles && view !== "settings";
  }
  function enhanceVehicleTable() {
    const active = nav.querySelector(".nav-item.active");
    if (!nav.querySelector('[data-view="dashboard"]') || active?.dataset.view !== "vehicles") return;
    const expected = ["Matrícula","Marca / Modelo","Ano","VIN","Estado","Motoristas","Documentos","Ações"];
    for (const wrap of content.querySelectorAll(".table-wrap")) {
      const table = wrap.querySelector("table");
      if (!table || wrap.classList.contains("fleet-vehicle-list")) continue;
      const headings = [...table.querySelectorAll("thead th")];
      if (headings.length !== expected.length || headings.some((h,i) => h.textContent.trim() !== expected[i])) continue;
      wrap.classList.add("fleet-vehicle-list");
      // Keep actual table semantics even when the narrow layout uses CSS grid.
      table.setAttribute("role", "table");
      table.querySelectorAll("thead,tbody").forEach(el => el.setAttribute("role","rowgroup"));
      table.querySelectorAll("tr").forEach(el => el.setAttribute("role","row"));
      headings.forEach(el => { el.setAttribute("role","columnheader"); el.setAttribute("scope","col"); });
      for (const row of table.querySelectorAll("tbody tr")) {
        const cells = [...row.querySelectorAll(":scope > td")];
        cells.forEach(cell => cell.setAttribute("role","cell"));
        if (cells.length !== expected.length) continue; // Empty-state colspan.
        cells.forEach((cell,i) => { cell.dataset.fleetLabel = expected[i]; });
      }
    }
  }
  function enhance() { enhanceNavigation(); enhanceDashboard(); enhanceHeader(); enhanceVehicleTable(); }
  // Both portals replace only their own navigation and content during rendering.
  // Observe their direct child changes, not the whole document.
  const observer = new MutationObserver(enhance);
  observer.observe(nav, { childList: true });
  observer.observe(content, { childList: true });
  enhance();
})();
