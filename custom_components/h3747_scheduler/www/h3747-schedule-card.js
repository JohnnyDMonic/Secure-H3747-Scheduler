const UNUSED_VAL = 65535;

class H3747ScheduleCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._hass = null;
    this._config = {};
    this._selectedChannel = null;
    this._selectedDay = 0; // 0 = Mon .. 6 = Sun
    this._channels = {};
    this._schedules = {}; // { [cn]: Array<42 items of {O, T}> }
    this._draftDaySlots = null; // 6 items currently being edited
    this._dirty = false;
    this._statusMsg = "";
    this._lastStateUpdated = null;
    this._unavailable = false;
  }

  static getStubConfig() {
    return {
      title: "H3747 Weekly Schedule",
      entity: "sensor.h3747_schedule_state",
    };
  }

  setConfig(config) {
    this._config = {
      title: "H3747 Weekly Schedule",
      entity: "sensor.h3747_schedule_state",
      ...config,
    };
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._syncFromEntity();
  }

  getCardSize() {
    return 8;
  }

  _getEntityState() {
    if (!this._hass || !this._hass.states) return null;
    const configuredId = this._config.entity || "sensor.h3747_schedule_state";
    if (this._hass.states[configuredId]) {
      return this._hass.states[configuredId];
    }
    const fallbackKey = Object.keys(this._hass.states).find((id) =>
      id.startsWith("sensor.h3747_schedule_state")
    );
    return fallbackKey ? this._hass.states[fallbackKey] : null;
  }

  _isDeviceUnavailable(stateObj) {
    if (!stateObj || stateObj.state === "unavailable" || stateObj.state === "unknown") {
      return true;
    }
    if (this._config.availability_entity && this._hass && this._hass.states) {
      const availObj = this._hass.states[this._config.availability_entity];
      if (!availObj || availObj.state === "unavailable" || availObj.state === "unknown" || availObj.state === "off") {
        return true;
      }
    }
    return false;
  }

  _syncFromEntity() {
    const stateObj = this._getEntityState();
    const isUnavail = this._isDeviceUnavailable(stateObj);

    if (isUnavail) {
      if (!this._unavailable) {
        this._unavailable = true;
        this._render();
      }
      return;
    }

    const wasUnavailable = this._unavailable;
    this._unavailable = false;

    if (!wasUnavailable && stateObj.last_updated === this._lastStateUpdated) {
      return;
    }
    this._lastStateUpdated = stateObj.last_updated;

    const attrs = stateObj.attributes || {};
    const rawChannels = attrs.channels || {};
    const normalizedChannels = {};

    Object.entries(rawChannels).forEach(([k, v]) => {
      const cn = Number(k);
      normalizedChannels[cn] = {
        cn,
        zt: Number(v.zt ?? 0),
        name: v.name || `Channel ${cn}`,
      };
    });

    const rawSchedules = attrs.schedules || {};
    const normalizedSchedules = {};

    Object.entries(rawSchedules).forEach(([k, v]) => {
      const cn = Number(k);
      const arr = Array.isArray(v) ? v : v && Array.isArray(v.D) ? v.D : null;
      if (arr && arr.length === 42) {
        normalizedSchedules[cn] = arr.map((slot) => ({
          O: Number(slot.O ?? UNUSED_VAL),
          T: Number(slot.T ?? UNUSED_VAL),
        }));
        if (!normalizedChannels[cn]) {
          normalizedChannels[cn] = {
            cn,
            zt: cn === 1 ? 0 : 1,
            name: `Channel ${cn}`,
          };
        }
      }
    });

    this._channels = normalizedChannels;
    this._schedules = normalizedSchedules;

    const cns = Object.keys(this._channels)
      .map(Number)
      .sort((a, b) => a - b);

    if (cns.length > 0 && (this._selectedChannel === null || !this._channels[this._selectedChannel])) {
      this._selectedChannel = cns[0];
    }

    if (!this._dirty) {
      this._loadDraftFromStore();
    }

    this._render();
  }

  _setStatus(text) {
    this._statusMsg = text;
  }

  _isSlotDisabled(slot) {
    return !slot || Number(slot.O) === UNUSED_VAL || Number(slot.T) === UNUSED_VAL;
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
    this._draftDaySlots = sched.slice(start, start + 6).map((s) => ({
      O: Number(s.O),
      T: Number(s.T),
    }));
    this._dirty = false;
  }

  _minsToTimeStr(mins) {
    const num = Number(mins);
    if (Number.isNaN(num) || num === UNUSED_VAL) return "08:00";
    const clamped = Math.max(0, Math.min(1439, num));
    const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
    const mm = String(clamped % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  _timeStrToMins(str) {
    const [hh, mm] = (str || "00:00").split(":").map(Number);
    if (Number.isNaN(hh) || Number.isNaN(mm)) return 0;
    return Math.max(0, Math.min(1439, hh * 60 + mm));
  }

  async _callSchedulerService(service, data) {
    if (!this._hass) return false;
    try {
      await this._hass.callService("h3747_scheduler", service, data);
      return true;
    } catch (err) {
      console.error(`H3747 Card: Error calling h3747_scheduler.${service}:`, err);
      this._setStatus(`Error: ${err.message || "Service call failed"}`);
      this._render();
      return false;
    }
  }

  async _onRefresh() {
    const cn = this._selectedChannel;
    if (cn === null) return;
    this._dirty = false;
    this._lastStateUpdated = null;
    this._setStatus("Refreshing schedule from H3747...");
    this._render();
    const ok = await this._callSchedulerService("refresh_channel", { channel: cn });
    if (ok) {
      setTimeout(() => {
        this._syncFromEntity();
        this._setStatus("Schedule synced with H3747");
        this._render();
      }, 1500);
    }
  }

  async _onSave() {
    const cn = this._selectedChannel;
    if (cn === null || !this._draftDaySlots || this._draftDaySlots.length !== 6) return;
    const slotsCopy = this._draftDaySlots.map((s) => ({
      O: Number(s.O),
      T: Number(s.T),
    }));
    this._dirty = false;
    this._setStatus("Saving schedule to H3747...");
    this._render();
    const ok = await this._callSchedulerService("save_day", {
      channel: cn,
      day_index: this._selectedDay,
      slots: slotsCopy,
    });
    if (ok) {
      setTimeout(() => {
        this._setStatus("Saved to H3747");
        this._render();
      }, 1500);
    }
  }

  async _onCopyDays(mode) {
    const cn = this._selectedChannel;
    if (cn === null) return;

    let sourceDay = 0;
    let targetDays = [];
    let label = "";

    if (mode === "mon_to_weekdays") {
      sourceDay = 0;
      targetDays = [1, 2, 3, 4];
      label = "Copying Mon → Tue–Fri to H3747...";
    } else if (mode === "sat_to_sun") {
      sourceDay = 5;
      targetDays = [6];
      label = "Copying Sat → Sun to H3747...";
    } else if (mode === "mon_to_all") {
      sourceDay = 0;
      targetDays = [1, 2, 3, 4, 5, 6];
      label = "Copying Mon → All 7 Days to H3747...";
    } else {
      return;
    }

    const payload = {
      channel: cn,
      source_day: sourceDay,
      target_days: targetDays,
    };

    if (this._selectedDay === sourceDay && this._draftDaySlots && this._draftDaySlots.length === 6) {
      payload.source_override = this._draftDaySlots.map((s) => ({
        O: Number(s.O),
        T: Number(s.T),
      }));
    }

    this._dirty = false;
    this._setStatus(label);
    this._render();
    const ok = await this._callSchedulerService("copy_days", payload);
    if (ok) {
      setTimeout(() => {
        this._setStatus("Copied schedule to H3747");
        this._render();
      }, 1500);
    }
  }

  _renderUnavailable() {
    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
        }
        ha-card {
          padding: 16px;
          position: relative;
          overflow: hidden;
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
        .skel {
          background: var(--secondary-background-color, rgba(255, 255, 255, 0.08));
          border-radius: 8px;
          pointer-events: none;
        }
        .skel-refresh {
          width: 78px;
          height: 30px;
        }
        .skel-tabs {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 6px;
          margin-bottom: 12px;
        }
        .skel-tab {
          height: 34px;
        }
        .skel-pills {
          display: grid;
          grid-template-columns: repeat(7, 1fr);
          gap: 4px;
          margin-bottom: 14px;
        }
        .skel-pill {
          height: 29px;
          border-radius: 16px;
        }
        .skel-slots {
          display: flex;
          flex-direction: column;
          gap: 8px;
          margin-bottom: 14px;
        }
        .skel-row {
          height: 42px;
        }
        .skel-save {
          height: 38px;
          margin-bottom: 8px;
        }
        .skel-copies {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 6px;
        }
        .skel-copy {
          height: 32px;
        }
        .unavailable-overlay {
          position: absolute;
          inset: 44px 0 0 0;
          display: flex;
          align-items: center;
          justify-content: center;
          pointer-events: none;
        }
        .unavailable-label {
          font-size: 1.05rem;
          font-weight: 500;
          color: var(--secondary-text-color);
          letter-spacing: 0.01em;
        }
      </style>

      <ha-card>
        <div class="header">
          <div class="title">${this._config.title || "H3747 Weekly Schedule"}</div>
          <div class="skel skel-refresh"></div>
        </div>

        <div class="skel-tabs">
          <div class="skel skel-tab"></div>
          <div class="skel skel-tab"></div>
          <div class="skel skel-tab"></div>
        </div>

        <div class="skel-pills">
          <div class="skel skel-pill"></div>
          <div class="skel skel-pill"></div>
          <div class="skel skel-pill"></div>
          <div class="skel skel-pill"></div>
          <div class="skel skel-pill"></div>
          <div class="skel skel-pill"></div>
          <div class="skel skel-pill"></div>
        </div>

        <div class="skel-slots">
          <div class="skel skel-row"></div>
          <div class="skel skel-row"></div>
          <div class="skel skel-row"></div>
          <div class="skel skel-row"></div>
          <div class="skel skel-row"></div>
          <div class="skel skel-row"></div>
        </div>

        <div class="skel skel-save"></div>

        <div class="skel-copies">
          <div class="skel skel-copy"></div>
          <div class="skel skel-copy"></div>
          <div class="skel skel-copy"></div>
        </div>

        <div class="unavailable-overlay">
          <span class="unavailable-label">Unavailable</span>
        </div>
      </ha-card>
    `;
  }

  _render() {
    if (this._unavailable) {
      this._renderUnavailable();
      return;
    }

    const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const cns = Object.keys(this._channels)
      .map(Number)
      .sort((a, b) => a - b);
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
          grid-template-columns: 24px 66px 1fr 1fr;
          align-items: center;
          gap: 8px;
          padding: 6px 10px;
          border-radius: 8px;
          background: var(--secondary-background-color);
        }
        .slot-row.disabled {
          opacity: 0.55;
        }
        .slot-label {
          font-size: 0.85rem;
          font-weight: 500;
          color: var(--secondary-text-color);
        }
        .unused-text {
          grid-column: span 2;
          font-size: 0.85rem;
          color: var(--secondary-text-color);
          font-style: italic;
          padding: 6px 8px;
        }
        input[type="checkbox"] {
          width: 16px;
          height: 16px;
          cursor: pointer;
          accent-color: var(--primary-color);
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
                const disabled = this._isSlotDisabled(slot);
                const timeVal = this._minsToTimeStr(slot.O);
                const valHtml = isHeating
                  ? `<div class="temp-wrap">
                      <input type="number" step="0.5" min="5" max="30" data-idx="${idx}" class="slot-val" value="${(
                      Number(slot.T) / 10
                    ).toFixed(1)}" />
                      <span class="unit">°C</span>
                    </div>`
                  : `<select data-idx="${idx}" class="slot-val">
                      <option value="1" ${Number(slot.T) === 1 ? "selected" : ""}>ON</option>
                      <option value="0" ${Number(slot.T) !== 1 ? "selected" : ""}>OFF</option>
                    </select>`;

                return `
                  <div class="slot-row ${disabled ? "disabled" : ""}">
                    <input type="checkbox" data-idx="${idx}" class="slot-enable" ${
                  !disabled ? "checked" : ""
                } title="Enable or disable this period" />
                    <div class="slot-label">Period ${idx + 1}</div>
                    ${
                      disabled
                        ? ""
                        : `<input type="time" data-idx="${idx}" class="slot-time" value="${timeVal}" />
                           ${valHtml}`
                    }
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

    this.shadowRoot.querySelectorAll(".slot-enable").forEach((chk) => {
      chk.addEventListener("change", (e) => {
        const idx = Number(e.target.dataset.idx);
        if (!this._draftDaySlots || !this._draftDaySlots[idx]) return;
        if (e.target.checked) {
          this._draftDaySlots[idx] = {
            O: 720,
            T: isHeating ? 180 : 1,
          };
        } else {
          this._draftDaySlots[idx] = { O: UNUSED_VAL, T: UNUSED_VAL };
        }
        this._dirty = true;
        this._render();
      });
    });

    this.shadowRoot.querySelectorAll(".slot-time").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        const idx = Number(e.target.dataset.idx);
        if (this._draftDaySlots && this._draftDaySlots[idx]) {
          this._draftDaySlots[idx].O = this._timeStrToMins(e.target.value);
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
            this._draftDaySlots[idx].T = Math.round(temp * 10);
          } else {
            this._draftDaySlots[idx].T = Number(e.target.value);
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
