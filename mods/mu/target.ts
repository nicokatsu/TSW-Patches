import type { Target } from "../../tswfix/model";
import { DRIVER, RVM, patch } from "./patch";
import { replay } from "./replay";

export const MU: Target = {
  mod: "mu",
  version: "3.1",
  dlc: "FreightlinerBRClass70",
  plugin: "AABS_Class70",
  core: {
    "Cables/UK_E006_27WayPins": "3f65417b6b4dbe4498c2c54fb1b9a40fae3157b6c78da988aa94dbd1434f684c",
    "Cables/UK_E006_27Way": "c34355ac7ff97bf985daa76d0ab0c11bf7819baacd9155440c815886af839ba2",
  },
  inputs: [
    {
      key: RVM,
      path: "Content/Simulation/" + RVM,
      header: "457d7ee214044dfb81154effafa4b0c95faafa59473a90bd21541a4fde2b2a23",
      body: "3cdbd876314ae02f0bf1243498091db59440e1bb834aba946c1d4e5ff8ae4420",
    },
    {
      key: DRIVER,
      path: "Content/Simulation/Blueprints/" + DRIVER,
      header: "09d652b6f2eda00506cb38477f39eb081b25f036e566e4c648376806a8684a85",
      body: "436ec9df0515042bb958ba1859789969eff51527752584e1d4742c4089b0c952",
    },
  ],
  seedText: "Class70_Class66_MU_v3",
  filename: "!TSWMod_Class70_Class66_MU.pak",
  sha256: "eb2d99dcf0e626eb1fb37f41afcc3912ddc346d13f4358f55fb3582f3f5aa1e8",
  supportsReceivers: true,
  patch,
  replay,
};
