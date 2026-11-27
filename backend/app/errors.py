"""Error types shared across services (audit 4.3).

They only mark a failure for classification; messages stay as they were and
every class keeps its former base, so existing ``except RuntimeError`` and
``except ValueError`` handlers behave as before.
"""


class ConfigurationError(RuntimeError):
    """A required setting is missing or invalid; retrying cannot help."""


class ConfigurationValueError(ConfigurationError, ValueError):
    """Configuration error at a site that raised ValueError before."""
