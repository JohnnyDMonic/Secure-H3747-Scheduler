from __future__ import annotations
from homeassistant.components.sensor import SensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .coordinator import H3747ScheduleManager, SIGNAL_UPDATE


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    manager: H3747ScheduleManager = hass.data[DOMAIN][entry.entry_id]
    async_add_entities([H3747ScheduleHubSensor(manager)])


class H3747ScheduleHubSensor(SensorEntity):
    """Exposes discovered channels and hardware-synced schedules to the Lovelace card."""

    _attr_name = "H3747 Schedule State"
    _attr_unique_id = "h3747_schedule_hub_state"
    _attr_icon = "mdi:calendar-clock"

    def __init__(self, manager: H3747ScheduleManager) -> None:
        self._manager = manager

    @property
    def native_value(self) -> str:
        return f"{len(self._manager.channels)} channels synced"

    @property
    def extra_state_attributes(self) -> dict:
        return {
            "channels": {str(k): v for k, v in self._manager.channels.items()},
            "schedules": {str(k): v for k, v in self._manager.schedules.items()},
        }

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(
            async_dispatcher_connect(
                self.hass, SIGNAL_UPDATE, self._handle_update
            )
        )

    @property
    def available(self) -> bool:
        """Return True if the H3747 MQTT bridge is online."""
        return self._manager.available

    @callback
    def _handle_update(self) -> None:
        self.async_write_ha_state()
