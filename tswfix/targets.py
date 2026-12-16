"""Explicit build order and CLI names for all mods."""

from mods.br145.target import TARGET as BR145
from mods.mu.target import TARGET as MU

TARGETS = {target.mod: target for target in (MU, BR145)}
