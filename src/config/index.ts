// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
export { CONFIG_DIR_NAME, CONFIG_FILE_NAME, type ConfigEnv, type ConfigRoot, resolveConfigRoot } from './paths.ts';
export { type Config, type ConfigInput, ConfigSchema, safetyKeys, urlProblem } from './schema.ts';
export {
  type ConfigFs,
  type ConfigIssue,
  type ConfigLoad,
  type ConfigParse,
  type FileRead,
  type LoadConfigOptions,
  MAX_CONFIG_BYTES,
  MAX_YAML_DEPTH,
  loadConfig,
  nodeConfigFs,
  parseConfigText,
} from './load.ts';
