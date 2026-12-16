"""Release baseline and pinned inputs for br145."""

from tswfix.model import Target

from .patch import AUDIO, patch
from .replay import run

TARGET = Target(
    mod="br145",
    version="3",
    dlc="BR145Expert",
    plugin="CRG_DB_BR145_Expert",
    paths={AUDIO: "Content/Audio/Components/" + AUDIO},
    core={
        "RailVehicles/SafetyDevices/PZB/PZB_Service_V3":
            "c74cae8f104474d8c292d55dd3141d1af89d79cf2ff0908e3102af2110fd33c0",
    },
    inputs={
        AUDIO: ("12bd0efaaffad76717578a4ea6abab59a3374fb9dd9a09f2cfb0571aba98b59a",
                "c6e28221694dc0aa2d64df51e98508b98fb49c551816524695903bf535a26c3d"),
    },
    seed_text="BR145Expert_ZBF_v3",
    filename="!TSWMod_BR145Expert_ZBF_v3.pak",
    sha256="2ce78a62e0a5de81db9b57275772ebde960f41c5891d7a961e2bec01a9b24ac5",
    patch=patch,
    replay=run,
)
