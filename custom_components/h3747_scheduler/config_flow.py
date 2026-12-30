from __future__ import annotations
import voluptuous as vol
from homeassistant import config_entries
from .const import DOMAIN, CONF_BASE_TOPIC, DEFAULT_BASE_TOPIC


class H3747SchedulerConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")

        if user_input is not None:
            return self.async_create_entry(
                title="Secure H3747 Scheduler",
                data={CONF_BASE_TOPIC: user_input[CONF_BASE_TOPIC].strip("/")},
            )

        schema = vol.Schema(
            {vol.Required(CONF_BASE_TOPIC, default=DEFAULT_BASE_TOPIC): str}
        )
        return self.async_show_form(step_id="user", data_schema=schema)
