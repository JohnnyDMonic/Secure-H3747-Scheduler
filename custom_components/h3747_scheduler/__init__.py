from __future__ import annotations
from pathlib import Path
import voluptuous as vol

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import config_validation as cv

from .const import DOMAIN, CONF_BASE_TOPIC, DEFAULT_BASE_TOPIC, CARD_URL
from .coordinator import H3747ScheduleManager

PLATFORMS = ["sensor"]


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    www_dir = Path(__file__).parent / "www"
    await hass.http.async_register_static_paths(
        [StaticPathConfig(CARD_URL, str(www_dir / "h3747-schedule-card.js"), False)]
    )
    add_extra_js_url(hass, CARD_URL)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    base_topic = entry.data.get(CONF_BASE_TOPIC, DEFAULT_BASE_TOPIC)
    manager = H3747ScheduleManager(hass, base_topic)
    await manager.async_start()

    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = manager
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    async def _srv_refresh(call: ServiceCall) -> None:
        await manager.async_refresh_channel(int(call.data["channel"]))

    async def _srv_save_day(call: ServiceCall) -> None:
        await manager.async_save_day(
            int(call.data["channel"]),
            int(call.data["day_index"]),
            call.data["slots"],
        )

    async def _srv_copy_days(call: ServiceCall) -> None:
        await manager.async_copy_days(
            int(call.data["channel"]),
            int(call.data["source_day"]),
            [int(d) for d in call.data["target_days"]],
            call.data.get("source_override"),
        )

    hass.services.async_register(
        DOMAIN,
        "refresh_channel",
        _srv_refresh,
        schema=vol.Schema({vol.Required("channel"): cv.positive_int}),
    )
    hass.services.async_register(
        DOMAIN,
        "save_day",
        _srv_save_day,
        schema=vol.Schema(
            {
                vol.Required("channel"): cv.positive_int,
                vol.Required("day_index"): vol.All(int, vol.Range(min=0, max=6)),
                vol.Required("slots"): list,
            }
        ),
    )
    hass.services.async_register(
        DOMAIN,
        "copy_days",
        _srv_copy_days,
        schema=vol.Schema(
            {
                vol.Required("channel"): cv.positive_int,
                vol.Required("source_day"): vol.All(int, vol.Range(min=0, max=6)),
                vol.Required("target_days"): [vol.All(int, vol.Range(min=0, max=6))],
                vol.Optional("source_override"): list,
            }
        ),
    )

    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    manager: H3747ScheduleManager = hass.data[DOMAIN].pop(entry.entry_id)
    await manager.async_stop()
    for srv in ("refresh_channel", "save_day", "copy_days"):
        hass.services.async_remove(DOMAIN, srv)
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)

