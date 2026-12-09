// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The ZerythOS contributors
export {
  CONFIG_DIR_NAME,
  CONFIG_FILE_NAME,
  type ConfigEnv,
  type ConfigRoot,
  RUNTIME_FALLBACK_NAME,
  type RuntimeRoot,
  type RuntimeSource,
  resolveConfigRoot,
  resolveDataRoot,
  resolveRuntimeRoot,
} from './paths.ts';
export {
  CONFIG_ISSUE_CODES,
  CONFIG_ISSUE_MESSAGES,
  type Config,
  type ConfigInput,
  type ConfigIssueCode,
  ConfigSchema,
  safetyKeys,
  urlProblem,
} from './schema.ts';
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
  namedIssueCode,
  nodeConfigFs,
  parseConfigText,
} from './load.ts';
