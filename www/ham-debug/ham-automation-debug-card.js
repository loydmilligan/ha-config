/* ham-automation-debug-card: why did (or didn't) an automation run?
 *
 * Pick an automation and see the entities in its triggers, conditions and actions with
 * their live state, plus when it last ran and a link to HA's trace.
 *
 * Single file, no build, no external requests. Read-only: it reads hass.states,
 * automation/config, search/related and the entity registry. It never calls a service.
 *
 * Config:  type: custom:ham-automation-debug-card
 */
(() => {
  const KEY = "ham-automation-debug";

  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const ago = (iso) => {
    if (!iso) return "never";
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return `${Math.floor(s)} s ago`;
    if (s < 3600) return `${Math.floor(s / 60)} m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
  };

  // Every entity mentioned anywhere under `node`: plain IDs, registry IDs and templates.
  const entitiesIn = (node, states, byRegistryId, out = new Set()) => {
    if (typeof node === "string") {
      if (byRegistryId.has(node)) out.add(byRegistryId.get(node));
      for (const m of node.match(/\b[a-z_]+\.[a-z0-9_]+\b/g) || []) if (states[m]) out.add(m);
    } else if (node && typeof node === "object") {
      for (const v of Object.values(node)) entitiesIn(v, states, byRegistryId, out);
    }
    return out;
  };

  // Conditions can sit inside actions (if / choose / repeat): report those as conditions too.
  const nestedConditions = (node, out = []) => {
    if (Array.isArray(node)) node.forEach((v) => nestedConditions(v, out));
    else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        if (["if", "conditions", "while", "until"].includes(k) || (k === "condition" && typeof v === "string")) {
          out.push(k === "condition" ? node : v);
        } else nestedConditions(v, out);
      }
    }
    return out;
  };

  class HamAutomationDebugCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._id = "";
      this._groups = null;
      this._error = "";
    }

    setConfig() {}

    getCardSize() {
      return 10;
    }

    set hass(hass) {
      const first = !this._hass;
      this._hass = hass;
      if (first) {
        this._build();
        let saved = "";
        try {
          saved = localStorage.getItem(KEY) || "";
        } catch (e) {
          /* private mode */
        }
        this._pick(hass.states[saved] ? saved : "");
        // Keep the "x ago" figures moving when nothing else changes.
        this._tick = setInterval(() => this._render(), 5000);
        return;
      }
      this._render();
    }

    disconnectedCallback() {
      clearInterval(this._tick);
      this._tick = null;
    }

    connectedCallback() {
      if (this._hass && !this._tick) this._tick = setInterval(() => this._render(), 5000);
    }

    _automations() {
      return Object.values(this._hass.states).filter((s) => s.entity_id.startsWith("automation."));
    }

    _name(s) {
      return s.attributes.friendly_name || s.entity_id;
    }

    _build() {
      this.shadowRoot.innerHTML = `
        <style>
          .card { display:block; padding:12px; color:var(--primary-text-color); background:var(--card-background-color); }
          select { font:inherit; font-size:16px; width:100%; color:inherit; background:var(--card-background-color);
            border:1px solid var(--divider-color); border-radius:8px; padding:8px; }
          .summary { display:flex; flex-wrap:wrap; gap:8px 16px; align-items:center; margin-top:10px; }
          .summary a { color:var(--primary-color); cursor:pointer; text-decoration:underline; }
          h3 { margin:16px 0 4px; font-size:14px; text-transform:uppercase; color:var(--secondary-text-color); }
          .row { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,130px) 80px; gap:8px; width:100%;
            text-align:left; font:inherit; color:inherit; background:none; border:0; border-top:1px solid var(--divider-color);
            padding:8px 2px; cursor:pointer; align-items:center; }
          .row:hover { background:var(--secondary-background-color); }
          .row span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
          .sub { display:block; font-size:12px; color:var(--secondary-text-color); overflow:hidden; text-overflow:ellipsis; }
          .bad { color:var(--error-color); }
          .none { color:var(--secondary-text-color); padding:4px 2px; }
        </style>
        <ha-card class="card">
          <select id="pick" aria-label="Automation"></select>
          <div id="body"></div>
        </ha-card>`;
      const pick = this.shadowRoot.getElementById("pick");
      pick.addEventListener("change", () => this._pick(pick.value));
      pick.addEventListener("focus", () => this._fill());
      this.shadowRoot.getElementById("body").addEventListener("click", (e) => {
        const row = e.target.closest("[data-id]");
        if (row) {
          this.dispatchEvent(
            new CustomEvent("hass-more-info", { detail: { entityId: row.dataset.id }, bubbles: true, composed: true })
          );
          return;
        }
        const link = e.target.closest("[data-path]");
        if (link) {
          history.pushState(null, "", link.dataset.path);
          window.dispatchEvent(new CustomEvent("location-changed"));
        }
      });
    }

    // Most recently run first, so the one you just watched misbehave is at the top.
    _fill() {
      const list = this._automations().sort(
        (a, b) =>
          String(b.attributes.last_triggered || "").localeCompare(String(a.attributes.last_triggered || "")) ||
          this._name(a).localeCompare(this._name(b))
      );
      const pick = this.shadowRoot.getElementById("pick");
      pick.innerHTML =
        `<option value="">Choose an automation (most recently run first)</option>` +
        list
          .map(
            (s) =>
              `<option value="${esc(s.entity_id)}">${esc(this._name(s))}${s.state === "off" ? " (off)" : ""} · ${esc(
                ago(s.attributes.last_triggered)
              )}</option>`
          )
          .join("");
      pick.value = this._id;
    }

    async _pick(id) {
      this._id = id;
      this._groups = null;
      this._error = "";
      this._fill();
      try {
        localStorage.setItem(KEY, id);
      } catch (e) {
        /* private mode */
      }
      this._render();
      if (!id) return;
      try {
        const [res, related, registry] = await Promise.all([
          this._hass.callWS({ type: "automation/config", entity_id: id }),
          this._hass.callWS({ type: "search/related", item_type: "automation", item_id: id }),
          this._hass.callWS({ type: "config/entity_registry/list" }),
        ]);
        if (this._id !== id) return; // a newer pick won
        const cfg = res.config || {};
        const byRegistryId = new Map(registry.map((e) => [e.id, e.entity_id]));
        const find = (node) => entitiesIn(node, this._hass.states, byRegistryId);
        const actions = cfg.actions || cfg.action || [];
        const triggers = find(cfg.triggers || cfg.trigger);
        const conditions = find([cfg.conditions || cfg.condition || [], nestedConditions(actions)]);
        const acted = find(actions);
        for (const e of conditions) acted.delete(e);
        const seen = new Set([...triggers, ...conditions, ...acted, id]);
        this._groups = [
          ["Triggers", triggers],
          ["Conditions", conditions],
          ["Actions", acted],
          ["Also related", new Set((related.entity || []).filter((e) => !seen.has(e)))],
        ];
      } catch (err) {
        if (this._id !== id) return;
        this._error = `Could not load that automation: ${err.message || err.code || err}`;
      }
      this._render();
    }

    _row(entityId) {
      const s = this._hass.states[entityId];
      if (!s) {
        return `<button class="row" data-id="${esc(entityId)}"><span class="sub">${esc(entityId)}</span><span class="bad">missing</span><span></span></button>`;
      }
      const state = this._hass.formatEntityState ? this._hass.formatEntityState(s) : s.state;
      const bad = ["unavailable", "unknown"].includes(s.state) ? "bad" : "";
      return `<button class="row" data-id="${esc(entityId)}">
        <span>${esc(this._name(s))}<span class="sub">${esc(entityId)}</span></span>
        <span class="${bad}">${esc(state)}</span>
        <span>${esc(ago(s.last_changed))}</span>
      </button>`;
    }

    _render() {
      const body = this.shadowRoot.getElementById("body");
      if (!body) return;
      let html = "";
      const s = this._hass.states[this._id];
      if (s) {
        const aid = s.attributes.id;
        html += `<div class="summary">
          <strong>${s.state === "on" ? "Enabled" : "<span class='bad'>Turned off</span>"}</strong>
          <span>Last ran: ${esc(ago(s.attributes.last_triggered))}</span>
          ${s.attributes.current ? "<span>Running now</span>" : ""}
          ${aid ? `<a data-path="/config/automation/trace/${esc(encodeURIComponent(aid))}">Open trace</a>
          <a data-path="/config/automation/edit/${esc(encodeURIComponent(aid))}">Open editor</a>` : ""}
        </div>`;
        if (s.attributes.restored) html += `<p class="bad">This automation is no longer in the config. It is a leftover entry.</p>`;
        else if (this._error) html += `<p class="bad">${esc(this._error)}</p>`;
        else if (!this._groups) html += `<p class="none">Loading…</p>`;
        else {
          for (const [title, set] of this._groups) {
            if (title === "Also related" && !set.size) continue;
            html += `<h3>${title}</h3>`;
            html += set.size ? [...set].sort().map((e) => this._row(e)).join("") : `<div class="none">No entities (time, event or sun based).</div>`;
          }
        }
      }
      // Only touch the DOM when something changed, so a tap is not lost to a redraw.
      if (html !== this._html) {
        this._html = html;
        body.innerHTML = html;
      }
    }
  }

  if (!customElements.get("ham-automation-debug-card"))
    customElements.define("ham-automation-debug-card", HamAutomationDebugCard);
})();
