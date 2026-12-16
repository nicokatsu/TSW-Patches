import { crc32 } from "node:zlib";
import type { Asset } from "./asset";

export const CORE = "TS2Prototype-WindowsNoEditor.pak";
export const STOCK_PREFIX = "TS2Prototype/Plugins/DLC/";

export interface Input {
  key: string;
  path: string;
  header: string;
  body: string;
}

export type Names = ReadonlyMap<string, Buffer>;
export type Assets = ReadonlyMap<string, Asset>;

export interface Target {
  mod: string;
  version: string;
  dlc: string;
  plugin: string;
  core: Readonly<Record<string, string>>;
  inputs: readonly Input[];
  seedText: string;
  filename: string;
  sha256: string;
  supportsReceivers?: boolean;
  patch: (key: string, asset: Asset, names: Names) => Asset;
  replay: (content: string, assets: Assets, requireReceivers: boolean) => void;
}

export const seed = (target: Target) => crc32(Buffer.from(target.seedText, "ascii"));
export const registry = (target: Target) => target.plugin + "/AssetRegistry.bin";
