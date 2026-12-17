/* ham-finder-card: search every entity by name, ID, room, type or automation.
 *
 * Single file, no build, no external requests. Read-only: it reads hass.states, the
 * entity/device/area registries and search/related. It never calls a service.
 * Tapping a row fires hass-more-info (HA's normal entity popup).
 *
 * Config:  type: custom:ham-finder-card
 *          limit: 50        # most rows shown at once
 */
(() => {
  const CONTROL_DOMAINS = ["light", "fan", "climate", "switch", "media_player"];
  const ENERGY_CLASSES = ["power", "energy", "current", "voltage", "monetary"];
  const PRESENCE_CLASSES = ["motion", "door", "occupancy", "presence", "window", "opening"];

  const VIEWS = {
    all: { label: "All", test: () => true },
    energy: { label: "Energy", test: (r) => r.domain === "sensor" && ENERGY_CLASSES.includes(r.dc) },
    controls: { label: "Controls", test: (r) => CONTROL_DOMAINS.includes(r.domain) },
    presence: { label: "Presence", test: (r) => r.domain === "binary_sensor" && PRESENCE_CLASSES.includes(r.dc) },
    automations: { label: "Automations", test: (r) => r.domain === "automation" },
  };

  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const ago = (iso) => {
    if (!iso) return "never";
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
  };

  class HamFinderCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._f = { q: "", view: "all", area: "", domain: "", auto: "", hidden: true };
      this._reg = new Map();
      this._areas = new Map();
      this._autoRefs = null;
      this._limit = 50;
    }

    setConfig(config) {
      this._limit = Number(config.limit) > 0 ? Number(config.limit) : 50;
    }

    getCardSize() {
      return 12;
    }

    set hass(hass) {
      const first = !this._hass;
      this._hass = hass;
      if (first) {
        this._build();
        this._loadRegistries();
        return;
      }
      // States change constantly: redraw at most once a second.
      if (!this._timer) {
        this._timer = setTimeout(() => {
          this._timer = null;
          this._render();
        }, 1000);
      }
    }

    async _loadRegistries() {
      this._loadedAt = Date.now();
      try {
        const [entities, devices, areas] = await Promise.all([
          this._hass.callWS({ type: "config/entity_registry/list" }),
          this._hass.callWS({ type: "config/device_registry/list" }),
          this._hass.callWS({ type: "config/area_registry/list" }),
        ]);
        const deviceArea = new Map(devices.map((d) => [d.id, d.area_id]));
        this._areas = new Map(areas.map((a) => [a.area_id, a.name]));
        this._reg = new Map(
          entities.map((e) => [e.entity_id, { hidden: !!e.hidden_by, area: e.area_id || deviceArea.get(e.device_id) || "" }])
        );
        this._error = "";
      } catch (err) {
        this._error = `Rooms and hidden flags could not be loaded: ${err.message || err.code || err}`;
      }
      this._fillOptions();
      this._render();
    }

    connectedCallback() {
      // Coming back to the page picks up renames, new entities and newly hidden ones.
      if (this._hass && Date.now() - this._loadedAt > 30000) this._loadRegistries();
    }

    _rows() {
      return Object.values(this._hass.states).map((s) => {
        const id = s.entity_id;
        const reg = this._reg.get(id) || { hidden: false, area: "" };
        const domain = id.split(".")[0];
        return {
          id,
          domain,
          s,
          dc: s.attributes.device_class || "",
          name: s.attributes.friendly_name || id,
          area: reg.area,
          areaName: this._areas.get(reg.area) || "",
          hidden: reg.hidden,
        };
      });
    }

    _matches(r) {
      const f = this._f;
      if (!VIEWS[f.view].test(r)) return false;
      if (!f.hidden && r.hidden) return false;
      if (f.area && (f.area === "-" ? r.area : r.area !== f.area)) return false;
      if (f.domain && r.domain !== f.domain) return false;
      if (f.auto && !(this._autoRefs && this._autoRefs.has(r.id))) return false;
      const hay = `${r.name} ${r.id} ${r.areaName}`.toLowerCase();
      return f.q.toLowerCase().split(/\s+/).every((t) => hay.includes(t));
    }

    _build() {
      this.shadowRoot.innerHTML = `
        <style>
          ha-card, .card { display:block; padding:12px; color:var(--primary-text-color); background:var(--card-background-color); }
          input[type=search], select { font:inherit; color:inherit; background:var(--card-background-color);
            border:1px solid var(--divider-color); border-radius:8px; padding:8px; min-width:0; }
          input[type=search] { width:100%; box-sizing:border-box; font-size:16px; }
          .bar { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; align-items:center; }
          .bar select { flex:1 1 140px; }
          button.view { font:inherit; color:inherit; background:none; border:1px solid var(--divider-color);
            border-radius:16px; padding:6px 12px; cursor:pointer; }
          button.view[aria-pressed=true] { background:var(--primary-color); border-color:var(--primary-color); color:var(--text-primary-color,#fff); }
          label { display:flex; gap:6px; align-items:center; white-space:nowrap; }
          .row { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,110px) minmax(0,120px) 80px; gap:8px; width:100%;
            text-align:left; font:inherit; color:inherit; background:none; border:0; border-top:1px solid var(--divider-color);
            padding:8px 2px; cursor:pointer; align-items:center; }
          .row:hover { background:var(--secondary-background-color); }
          .row span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
          .sub { display:block; font-size:12px; color:var(--secondary-text-color); overflow:hidden; text-overflow:ellipsis; }
          .tag { font-size:11px; border:1px solid var(--divider-color); border-radius:6px; padding:0 4px; margin-left:6px; }
          .head { cursor:default; font-weight:600; border-top:0; margin-top:8px; }
          .head:hover { background:none; }
          .foot { padding:10px 2px 0; color:var(--secondary-text-color); border-top:1px solid var(--divider-color); }
          .error { color:var(--error-color); margin-top:8px; }
          @media (max-width:600px) {
            .row { grid-template-columns:minmax(0,1fr) minmax(0,90px); }
            .row .room, .row .when { display:none; }
          }
        </style>
        <ha-card class="card">
          <input type="search" id="q" placeholder="Search name or entity ID" autocomplete="off">
          <div class="bar" id="views">${Object.entries(VIEWS)
            .map(([k, v]) => `<button class="view" data-view="${k}" aria-pressed="${k === this._f.view}">${v.label}</button>`)
            .join("")}</div>
          <div class="bar">
            <select id="area" aria-label="Room"></select>
            <select id="domain" aria-label="Type"></select>
            <select id="auto" aria-label="Used by automation"></select>
            <label><input type="checkbox" id="hidden" checked> Include hidden</label>
          </div>
          <div id="error" class="error"></div>
          <div class="row head"><span>Name</span><span class="room">Room</span><span>Now</span><span class="when">Changed</span></div>
          <div id="rows"></div>
          <div class="foot" id="foot">Loading…</div>
        </ha-card>`;
      const $ = (id) => this.shadowRoot.getElementById(id);
      $("q").addEventListener("input", (e) => {
        this._f.q = e.target.value.trim();
        this._render();
      });
      $("views").addEventListener("click", (e) => {
        const view = e.target.dataset.view;
        if (!view) return;
        this._f.view = view;
        for (const b of $("views").children) b.setAttribute("aria-pressed", b.dataset.view === view);
        this._render();
      });
      for (const key of ["area", "domain"]) {
        $(key).addEventListener("change", (e) => {
          this._f[key] = e.target.value;
          this._render();
        });
      }
      $("hidden").addEventListener("change", (e) => {
        this._f.hidden = e.target.checked;
        this._render();
      });
      $("auto").addEventListener("change", (e) => this._pickAutomation(e.target.value));
      $("rows").addEventListener("click", (e) => {
        const row = e.target.closest("[data-id]");
        if (!row) return;
        this.dispatchEvent(
          new CustomEvent("hass-more-info", { detail: { entityId: row.dataset.id }, bubbles: true, composed: true })
        );
      });
    }

    async _pickAutomation(id) {
      this._f.auto = id;
      this._autoRefs = null;
      this._error = "";
      if (id) {
        this._render();
        try {
          const res = await this._hass.callWS({ type: "search/related", item_type: "automation", item_id: id });
          if (this._f.auto !== id) return; // a newer pick won
          this._autoRefs = new Set(res.entity || []);
        } catch (err) {
          this._error = `Could not look up that automation: ${err.message || err.code || err}`;
          this._autoRefs = new Set();
        }
      }
      this._render();
    }

    _fillOptions() {
      const rows = this._rows();
      const fill = (id, first, items, current) => {
        const el = this.shadowRoot.getElementById(id);
        el.innerHTML = [["", first], ...items]
          .map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`)
          .join("");
        el.value = current;
      };
      const byLabel = (a, b) => a[1].localeCompare(b[1]);
      fill("area", "Any room", [...[...this._areas].sort(byLabel), ["-", "No room"]], this._f.area);
      fill("domain", "Any type", [...new Set(rows.map((r) => r.domain))].sort().map((d) => [d, d]), this._f.domain);
      fill(
        "auto",
        "Used by any automation",
        rows.filter((r) => r.domain === "automation").map((r) => [r.id, r.name]).sort(byLabel),
        this._f.auto
      );
    }

    _render() {
      const rowsEl = this.shadowRoot.getElementById("rows");
      if (!rowsEl) return;
      this.shadowRoot.getElementById("error").textContent = this._error || "";
      const foot = this.shadowRoot.getElementById("foot");
      if (this._f.auto && !this._autoRefs) {
        rowsEl.innerHTML = "";
        foot.textContent = "Looking up that automation…";
        return;
      }
      const found = this._rows()
        .filter((r) => this._matches(r))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      const html = found
        .slice(0, this._limit)
        .map((r) => {
          const state = this._hass.formatEntityState ? this._hass.formatEntityState(r.s) : r.s.state;
          const when = r.domain === "automation" ? r.s.attributes.last_triggered : r.s.last_changed;
          return `<button class="row" data-id="${esc(r.id)}">
            <span>${esc(r.name)}${r.hidden ? '<span class="tag">hidden</span>' : ""}<span class="sub">${esc(r.id)}</span></span>
            <span class="room">${esc(r.areaName || "—")}</span>
            <span>${esc(state)}</span>
            <span class="when">${esc(ago(when))}</span>
          </button>`;
        })
        .join("");
      // Only touch the DOM when something changed, so a tap is not lost to a redraw.
      if (html !== this._html) {
        this._html = html;
        rowsEl.innerHTML = html;
      } else if (!rowsEl.innerHTML && html) {
        rowsEl.innerHTML = html;
      }
      foot.textContent = !found.length
        ? "Nothing matches."
        : found.length > this._limit
          ? `Showing ${this._limit} of ${found.length}. Narrow the search to see more.`
          : `Showing ${found.length}.`;
    }
  }

  if (!customElements.get("ham-finder-card")) customElements.define("ham-finder-card", HamFinderCard);
})();
