from __future__ import annotations
import copy
import json
import logging
from typing import Any

from homeassistant.components import mqtt
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_send

from .const import DOMAIN, TOTAL_SLOTS, SLOTS_PER_DAY

_LOGGER = logging.getLogger(__name__)
SIGNAL_UPDATE = f"{DOMAIN}_update"


class H3747ScheduleManager:
    """Keeps H3747 channels and 42-slot schedules synced with MQTT (H3747 = source of truth)."""

    def __init__(self, hass: HomeAssistant, base_topic: str) -> None:
        self.hass = hass
        self.base_topic = base_topic
        self.channels: dict[int, dict[str, Any]] = {}
        self.schedules: dict[int, list[dict[str, Any]]] = {}
        self._unsubs: list[Any] = []
        self.available: bool = False

    async def async_start(self) -> None:
        @callback
        def _on_channels(msg: mqtt.ReceiveMessage) -> None:
            try:
                raw = json.loads(msg.payload)
                parsed: dict[int, dict[str, Any]] = {}
                for k, v in raw.items():
                    cn = int(k)
                    parsed[cn] = {
                        "cn": cn,
                        "zt": int(v.get("zt", 0)),
                        "name": str(v.get("name", f"Channel {cn}")),
                    }
                self.channels = dict(sorted(parsed.items()))
                async_dispatcher_send(self.hass, SIGNAL_UPDATE)
            except Exception as err:
                _LOGGER.error("Failed parsing H3747 channels payload: %s", err)

        @callback
        def _on_schedule(msg: mqtt.ReceiveMessage) -> None:
            last_part = msg.topic.rsplit("/", 1)[-1]
            if not last_part.startswith("ch") or not last_part[2:].isdigit():
                return

            try:
                cn = int(last_part[2:])
                payload = json.loads(msg.payload)
                if isinstance(payload, list) and payload:
                    entry = payload[0]
                    slots = entry.get("D", [])
                elif isinstance(payload, dict):
                    slots = payload.get("D", [])
                else:
                    return

                if len(slots) == TOTAL_SLOTS:
                    self.schedules[cn] = slots
                    if cn not in self.channels:
                        # Infer channel type from first active slot if channels topic hasn't arrived yet
                        first_t = next(
                            (s.get("T", 0) for s in slots if s.get("T", 65535) != 65535),
                            0,
                        )
                        zt = 0 if first_t > 1 else 1
                        self.channels[cn] = {
                            "cn": cn,
                            "zt": zt,
                            "name": f"Channel {cn}",
                        }
                    async_dispatcher_send(self.hass, SIGNAL_UPDATE)
            except Exception as err:
                _LOGGER.error("Failed parsing schedule from %s: %s", msg.topic, err)

        self._unsubs.append(
            await mqtt.async_subscribe(
                self.hass, f"{self.base_topic}/channels", _on_channels, qos=1
            )
        )
        self._unsubs.append(
            await mqtt.async_subscribe(
                self.hass, f"{self.base_topic}/schedule/+", _on_schedule, qos=1
            )
        )
        
        @callback
        def _on_availability(msg: mqtt.ReceiveMessage) -> None:
            payload = str(msg.payload).strip().lower()
            is_online = payload == "online"
            if self.available != is_online:
                self.available = is_online
                async_dispatcher_send(self.hass, SIGNAL_UPDATE)

        self._unsubs.append(
            await mqtt.async_subscribe(
                self.hass, f"{self.base_topic}/availability", _on_availability, qos=1
            )
        )


    async def async_stop(self) -> None:
        for unsub in self._unsubs:
            unsub()
        self._unsubs.clear()

    async def async_refresh_channel(self, channel: int) -> None:
        await mqtt.async_publish(
            self.hass, f"{self.base_topic}/schedule/get", str(channel), qos=1
        )

    async def async_save_day(
        self, channel: int, day_index: int, day_slots: list[dict[str, Any]]
    ) -> None:
        if channel not in self.schedules or len(self.schedules[channel]) != TOTAL_SLOTS:
            raise ValueError(f"No existing schedule loaded for channel {channel}")
        if len(day_slots) != SLOTS_PER_DAY:
            raise ValueError(f"Expected {SLOTS_PER_DAY} slots for day update")

        updated = copy.deepcopy(self.schedules[channel])
        start = day_index * SLOTS_PER_DAY
        for i in range(SLOTS_PER_DAY):
            updated[start + i] = {
                "O": int(day_slots[i]["O"]),
                "T": int(day_slots[i]["T"]),
            }

        payload = json.dumps({"channel": channel, "D": updated})
        await mqtt.async_publish(
            self.hass, f"{self.base_topic}/schedule/set", payload, qos=1
        )

    async def async_copy_days(
        self,
        channel: int,
        source_day: int,
        target_days: list[int],
        source_override: list[dict[str, Any]] | None = None,
    ) -> None:
        if channel not in self.schedules or len(self.schedules[channel]) != TOTAL_SLOTS:
            raise ValueError(f"No existing schedule loaded for channel {channel}")

        updated = copy.deepcopy(self.schedules[channel])
        src_start = source_day * SLOTS_PER_DAY

        if source_override and len(source_override) == SLOTS_PER_DAY:
            src_block = [
                {"O": int(s["O"]), "T": int(s["T"])} for s in source_override
            ]
            for i in range(SLOTS_PER_DAY):
                updated[src_start + i] = copy.deepcopy(src_block[i])
        else:
            src_block = copy.deepcopy(updated[src_start : src_start + SLOTS_PER_DAY])

        for tgt_day in target_days:
            tgt_start = tgt_day * SLOTS_PER_DAY
            for i in range(SLOTS_PER_DAY):
                updated[tgt_start + i] = copy.deepcopy(src_block[i])

        payload = json.dumps({"channel": channel, "D": updated})
        await mqtt.async_publish(
            self.hass, f"{self.base_topic}/schedule/set", payload, qos=1
        )
