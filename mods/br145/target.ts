import type { Target } from "../../tswfix/model";
import { AUDIO, patch } from "./patch";
import { replay } from "./replay";

export const BR145: Target = {
  mod: "br145",
  version: "3",
  dlc: "BR145Expert",
  plugin: "CRG_DB_BR145_Expert",
  core: {
    "RailVehicles/SafetyDevices/PZB/PZB_Service_V3":
      "c74cae8f104474d8c292d55dd3141d1af89d79cf2ff0908e3102af2110fd33c0",
  },
  inputs: [{
    key: AUDIO,
    path: "Content/Audio/Components/" + AUDIO,
    header: "12bd0efaaffad76717578a4ea6abab59a3374fb9dd9a09f2cfb0571aba98b59a",
    body: "c6e28221694dc0aa2d64df51e98508b98fb49c551816524695903bf535a26c3d",
  }],
  seedText: "BR145Expert_ZBF_v3",
  filename: "!TSWMod_BR145Expert_ZBF.pak",
  sha256: "2ce78a62e0a5de81db9b57275772ebde960f41c5891d7a961e2bec01a9b24ac5",
  patch,
  replay,
};
