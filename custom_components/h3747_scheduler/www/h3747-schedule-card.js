
class H3747ScheduleCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._hass = null;
    this._config = {};
    this._selectedChannel = null;
    this._selectedDay = 0; // 0=Mon .. 6=Sun
    this._channels = {};
    this._schedules = {}; // { [cn]: Array<42 items> }
    this._draftDaySlots = null; // 6 items currently being edited
    this._dirty = false;
    this._statusMsg = "";
    this._subscribed = false;
    this._unsubs = [];
  }

  static getStubConfig() {
    return {
      title: "H3747 Weekly Schedule",
      base_topic: "h3747",
    };
  }

  setConfig(config) {
    this._config = {
      title: "H3747 Weekly Schedule",
      base_topic: "h3747",
      ...config,
    };
    this._render();
  }

  set hass(hass) {
    const firstSet = !this._hass;
    this._hass = hass;
    if (firstSet && hass && hass.connection && !this._subscribed) {
      this._subscribeMqtt();
    }
  }

  disconnectedCallback() {
    this._unsubs.forEach((unsub) => {
      if (typeof unsub === "function") unsub();
    });
    this._unsubs = [];
    this._subscribed = false;
  }

  getCardSize() {
    return 8;
  }

  async _subscribeMqtt() {
    this._subscribed = true;
    const base = this._config.base_topic || "h3747";

    try {
      // Subscribe to discovered channels metadata
      const unsubCh = await this._hass.connection.subscribeMessage(
        (msg) => {
          try {
            const parsed = JSON.parse(msg.payload);
            const normalized = {};
            Object.entries(parsed).forEach(([k, v]) => {
              const cn = Number(k);
              normalized[cn] = {
                cn,
                zt: Number(v.zt ?? 0),
                name: v.name || `Channel ${cn}`,
              };
            });
            this._channels = normalized;
            const cns = Object.keys(this._channels).map(Number).sort((a, b) => a - b);
            if (cns.length && (this._selectedChannel === null || !this._channels[this._selectedChannel])) {
              this._selectedChannel = cns[0];
              this._loadDraftFromStore();
            }
            this._render();
          } catch (e) {
            console.warn("H3747 Card: Failed to parse channels payload", e);
          }
        },
        {
          type: "mqtt/subscribe",
          topic: `${base}/channels`,
        }
      );
      this._unsubs.push(unsubCh);

      // Subscribe to all channel schedule topics (h3747/schedule/ch+)
      const unsubSched = await this._hass.connection.subscribeMessage(
        (msg) => {
          const match = msg.topic.match(/\/schedule\/ch(\d+)$/);
          if (!match) return;
          const cn = Number(match[1]);
          try {
            const raw = JSON.parse(msg.payload);
            const entry = Array.isArray(raw) ? raw[0] : raw;
            if (entry && Array.isArray(entry.D) && entry.D.length === 42) {
              this._schedules[cn] = entry.D.map((slot) => ({ ...slot }));
              if (!this._channels[cn]) {
                this._channels[cn] = { cn, zt: cn === 1 ? 0 : 1, name: `Channel ${cn}` };
              }
              if (this._selectedChannel === null) {
                this._selectedChannel = cn;
              }
              if (this._selectedChannel === cn && !this._dirty) {
                this._loadDraftFromStore();
              }
              this._setStatus(`Synced Channel ${cn} from H3747`);
              this._render();
            }
          } catch (e) {
            console.warn("H3747 Card: Failed to parse schedule payload", e);
          }
        },
        {
          type: "mqtt/subscribe",
          topic: `${base}/schedule/+`,
        }
      );
      this._unsubs.push(unsubSched);
    } catch (err) {
      console.error("H3747 Card MQTT subscription error:", err);
      this._setStatus("MQTT subscription error — check MQTT integration");
      this._render();
    }
  }

  _setStatus(text) {
    this._statusMsg = text;
  }

  _loadDraftFromStore() {
    const cn = this._selectedChannel;
    const sched = this._schedules[cn];
    if (!sched || sched.length !== 42) {
      this._draftDaySlots = null;
      this._dirty = false;
      return;
    }
    const start = this._selectedDay * 6;
    this._draftDaySlots = sched.slice(start, start + 6).map((s) => ({ ...s }));
    this._dirty = false;
  }

  _minsToTimeStr(mins) {
    const clamped = Math.max(0, Math.min(1439, Number(mins) || 0));
    const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
    const mm = String(clamped % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  _timeStrToMins(str) {
    const [hh, mm] = (str || "00:00").split(":").map(Number);
    if (Number.isNaN(hh) || Number.isNaN(mm)) return 0;
    return Math.max(0, Math.min(1439, hh * 60 + mm));
  }

  async _publishMqtt(topic, payload) {
    if (!this._hass) return;
    await this._hass.callService("mqtt", "publish", {
      topic,
      payload: typeof payload === "string" ? payload : JSON.stringify(payload),
      qos: 1,
      retain: false,
    });
  }

  async _onRefresh() {
    const cn = this._selectedChannel;
    if (cn === null) return;
    const base = this._config.base_topic || "h3747";
    this._dirty = false;
    this._setStatus("Requesting latest schedule from H3747...");
    this._render();
    await this._publishMqtt(`${base}/schedule/get`, String(cn));
  }

  _buildUpdatedFullSchedule() {
    const cn = this._selectedChannel;
    const current = this._schedules[cn];
    if (!current || current.length !== 42) return null;
    const full = current.map((s) => ({ ...s }));
    if (this._draftDaySlots && this._draftDaySlots.length === 6) {
      const start = this._selectedDay * 6;
      for (let i = 0; i < 6; i++) {
        full[start + i] = { ...this._draftDaySlots[i] };
      }
    }
    return full;
  }

  async _onSave() {
    const cn = this._selectedChannel;
    const full = this._buildUpdatedFullSchedule();
    if (!full) return;
    const base = this._config.base_topic || "h3747";
    this._dirty = false;
    this._setStatus("Saving schedule to H3747...");
    this._render();
    await this._publishMqtt(`${base}/schedule/set`, { channel: cn, D: full });
  }

  async _onCopyDays(mode) {
    const cn = this._selectedChannel;
    const full = this._buildUpdatedFullSchedule();
    if (!full) return;

    if (mode === "mon_to_weekdays") {
      const monSlots = full.slice(0, 6);
      for (let d = 1; d <= 4; d++) {
        for (let i = 0; i < 6; i++) {
          full[d * 6 + i] = { ...monSlots[i] };
        }
      }
      this._setStatus("Copying Mon → Tue–Fri to H3747...");
    } else if (mode === "sat_to_sun") {
      const satSlots = full.slice(30, 36);
      for (let i = 0; i < 6; i++) {
        full[36 + i] = { ...satSlots[i] };
      }
      this._setStatus("Copying Sat → Sun to H3747...");
    } else if (mode === "mon_to_all") {
      const monSlots = full.slice(0, 6);
      for (let d = 1; d <= 6; d++) {
        for (let i = 0; i < 6; i++) {
          full[d * 6 + i] = { ...monSlots[i] };
        }
      }
      this._setStatus("Copying Mon → All 7 Days to H3747...");
    }

    const base = this._config.base_topic || "h3747";
    this._dirty = false;
    this._render();
    await this._publishMqtt(`${base}/schedule/set`, { channel: cn, D: full });
  }

  _render() {
    const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const cns = Object.keys(this._channels).map(Number).sort((a, b) => a - b);
    const activeCh = this._channels[this._selectedChannel];
    const isHeating = activeCh ? activeCh.zt === 0 : true;
    const slots = this._draftDaySlots;

    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
        }
        ha-card {
          padding: 16px;
        }
        .header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 12px;
        }
        .title {
          font-size: 1.15rem;
          font-weight: 600;
          color: var(--primary-text-color);
        }
        .refresh-btn {
          background: var(--secondary-background-color);
          color: var(--primary-text-color);
          border: 1px solid var(--divider-color);
          border-radius: 8px;
          padding: 6px 12px;
          font-size: 0.85rem;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .refresh-btn:hover {
          background: var(--primary-color);
          color: var(--text-primary-color, #fff);
        }
        .tabs {
          display: flex;
          gap: 6px;
          margin-bottom: 12px;
          flex-wrap: wrap;
        }
        .tab-btn {
          flex: 1;
          min-width: 80px;
          padding: 8px 10px;
          border-radius: 8px;
          border: 1px solid var(--divider-color);
          background: var(--secondary-background-color);
          color: var(--primary-text-color);
          font-weight: 500;
          cursor: pointer;
          text-align: center;
        }
        .tab-btn.active {
          background: var(--primary-color);
          color: var(--text-primary-color, #fff);
          border-color: var(--primary-color);
        }
        .day-pills {
          display: grid;
          grid-template-columns: repeat(7, 1fr);
          gap: 4px;
          margin-bottom: 14px;
        }
        .day-pill {
          padding: 7px 2px;
          border-radius: 16px;
          border: 1px solid var(--divider-color);
          background: var(--card-background-color);
          color: var(--primary-text-color);
          font-size: 0.82rem;
          font-weight: 500;
          cursor: pointer;
          text-align: center;
        }
        .day-pill.active {
          background: var(--primary-color);
          color: var(--text-primary-color, #fff);
          border-color: var(--primary-color);
        }
        .slots {
          display: flex;
          flex-direction: column;
          gap: 8px;
          margin-bottom: 14px;
        }
        .slot-row {
          display: grid;
          grid-template-columns: 74px 1fr 1fr;
          align-items: center;
          gap: 10px;
          padding: 6px 10px;
          border-radius: 8px;
          background: var(--secondary-background-color);
        }
        .slot-label {
          font-size: 0.85rem;
          font-weight: 500;
          color: var(--secondary-text-color);
        }
        input[type="time"],
        input[type="number"],
        select {
          width: 100%;
          box-sizing: border-box;
          padding: 6px 8px;
          border-radius: 6px;
          border: 1px solid var(--divider-color);
          background: var(--card-background-color);
          color: var(--primary-text-color);
          font-size: 0.92rem;
        }
        .temp-wrap {
          display: flex;
          align-items: center;
          gap: 4px;
        }
        .unit {
          font-size: 0.85rem;
          color: var(--secondary-text-color);
        }
        .actions {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .save-btn {
          width: 100%;
          padding: 10px;
          border-radius: 8px;
          border: none;
          background: var(--primary-color);
          color: var(--text-primary-color, #fff);
          font-size: 0.95rem;
          font-weight: 600;
          cursor: pointer;
        }
        .save-btn.dirty {
          box-shadow: 0 0 0 2px var(--accent-color, #ff9800);
        }
        .copy-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 6px;
        }
        .copy-btn {
          padding: 7px 6px;
          border-radius: 8px;
          border: 1px solid var(--divider-color);
          background: var(--secondary-background-color);
          color: var(--primary-text-color);
          font-size: 0.78rem;
          font-weight: 500;
          cursor: pointer;
          text-align: center;
        }
        .copy-btn:hover {
          border-color: var(--primary-color);
        }
        .status-bar {
          margin-top: 10px;
          font-size: 0.78rem;
          color: var(--secondary-text-color);
          text-align: center;
          min-height: 1.1em;
        }
        .empty {
          padding: 20px;
          text-align: center;
          color: var(--secondary-text-color);
          font-size: 0.9rem;
        }
      </style>

      <ha-card>
        <div class="header">
          <div class="title">${this._config.title}</div>
          <button class="refresh-btn" id="btn-refresh" title="Load latest schedule from H3747">
            ↻ Refresh
          </button>
        </div>

        ${
          cns.length > 0
            ? `<div class="tabs">
                ${cns
                  .map(
                    (cn) => `
                  <button class="tab-btn ${cn === this._selectedChannel ? "active" : ""}" data-cn="${cn}">
                    ${this._channels[cn].name}
                  </button>`
                  )
                  .join("")}
              </div>`
            : ""
        }

        <div class="day-pills">
          ${days
            .map(
              (d, idx) => `
            <button class="day-pill ${idx === this._selectedDay ? "active" : ""}" data-day="${idx}">
              ${d}
            </button>`
            )
            .join("")}
        </div>

        ${
          slots
            ? `
          <div class="slots">
            ${slots
              .map((slot, idx) => {
                const timeVal = this._minsToTimeStr(slot.T);
                const valHtml = isHeating
                  ? `<div class="temp-wrap">
                      <input type="number" step="0.5" min="5" max="30" data-idx="${idx}" class="slot-val" value="${(
                      Number(slot.V) / 10
                    ).toFixed(1)}" />
                      <span class="unit">°C</span>
                    </div>`
                  : `<select data-idx="${idx}" class="slot-val">
                      <option value="1" ${Number(slot.V) === 1 ? "selected" : ""}>ON</option>
                      <option value="0" ${Number(slot.V) !== 1 ? "selected" : ""}>OFF</option>
                    </select>`;

                return `
                  <div class="slot-row">
                    <div class="slot-label">Period ${idx + 1}</div>
                    <input type="time" data-idx="${idx}" class="slot-time" value="${timeVal}" />
                    ${valHtml}
                  </div>`;
              })
              .join("")}
          </div>

          <div class="actions">
            <button class="save-btn ${this._dirty ? "dirty" : ""}" id="btn-save">
              ${this._dirty ? "Save Changes to H3747 ●" : "Save to H3747"}
            </button>
            <div class="copy-grid">
              <button class="copy-btn" id="btn-copy-weekdays">Copy Mon → Tue–Fri</button>
              <button class="copy-btn" id="btn-copy-weekend">Copy Sat → Sun</button>
              <button class="copy-btn" id="btn-copy-all">Copy Mon → All 7 Days</button>
            </div>
          </div>
        `
            : `<div class="empty">Waiting for H3747 schedule data… Click <b>Refresh</b> to fetch from device.</div>`
        }

        <div class="status-bar">${this._statusMsg}</div>
      </ha-card>
    `;

    // Bind events
    const refreshBtn = this.shadowRoot.getElementById("btn-refresh");
    if (refreshBtn) refreshBtn.addEventListener("click", () => this._onRefresh());

    this.shadowRoot.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._selectedChannel = Number(btn.dataset.cn);
        this._loadDraftFromStore();
        this._setStatus("");
        this._render();
      });
    });

    this.shadowRoot.querySelectorAll(".day-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._selectedDay = Number(btn.dataset.day);
        this._loadDraftFromStore();
        this._setStatus("");
        this._render();
      });
    });

    this.shadowRoot.querySelectorAll(".slot-time").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        const idx = Number(e.target.dataset.idx);
        if (this._draftDaySlots && this._draftDaySlots[idx]) {
          this._draftDaySlots[idx].T = this._timeStrToMins(e.target.value);
          this._dirty = true;
          this._render();
        }
      });
    });

    this.shadowRoot.querySelectorAll(".slot-val").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        const idx = Number(e.target.dataset.idx);
        if (this._draftDaySlots && this._draftDaySlots[idx]) {
          if (isHeating) {
            const temp = Math.max(5, Math.min(30, Math.round(parseFloat(e.target.value) * 2) / 2));
            this._draftDaySlots[idx].V = Math.round(temp * 10);
          } else {
            this._draftDaySlots[idx].V = Number(e.target.value);
          }
          this._dirty = true;
          this._render();
        }
      });
    });

    const saveBtn = this.shadowRoot.getElementById("btn-save");
    if (saveBtn) saveBtn.addEventListener("click", () => this._onSave());

    const copyWeekdays = this.shadowRoot.getElementById("btn-copy-weekdays");
    if (copyWeekdays) copyWeekdays.addEventListener("click", () => this._onCopyDays("mon_to_weekdays"));

    const copyWeekend = this.shadowRoot.getElementById("btn-copy-weekend");
    if (copyWeekend) copyWeekend.addEventListener("click", () => this._onCopyDays("sat_to_sun"));

    const copyAll = this.shadowRoot.getElementById("btn-copy-all");
    if (copyAll) copyAll.addEventListener("click", () => this._onCopyDays("mon_to_all"));
  }
}

customElements.define("h3747-schedule-card", H3747ScheduleCard);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "h3747-schedule-card",
  name: "H3747 Weekly Schedule Card",
  description: "View and edit Secure H3747 schedules over MQTT directly on the device.",
  preview: true,
});
