import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

const SECRET_NAME = /(KEY|TOKEN|SECRET)$/;

/** @typedef {{ path: string; bytes: Buffer }} BuiltFile */

/**
 * Names of secret-looking variables whose value appears anywhere in the built files.
 * @param {Record<string, string | undefined>} env
 * @param {BuiltFile[]} files
 * @returns {string[]}
 */
export function embeddedSecretNames(env, files) {
  return Object.entries(env)
    .filter(([name, value]) => SECRET_NAME.test(name) && value)
    .filter(([, value]) => files.some((file) => file.bytes.includes(value ?? "")))
    .map(([name]) => name)
    .sort();
}

/**
 * The env files Vite loads for a mode, later files overriding earlier ones.
 * @param {string} dir
 * @param {string} mode
 * @returns {Record<string, string | undefined>}
 */
export function readEnvFiles(dir, mode) {
  const files = [".env", ".env.local", `.env.${mode}`, `.env.${mode}.local`]
    .map((name) => path.join(dir, name))
    .filter((file) => existsSync(file));
  return Object.assign({}, ...files.map((file) => parseEnv(readFileSync(file, "utf8"))));
}

/**
 * @param {string} dir
 * @returns {BuiltFile[]}
 */
export function readBuiltFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      return { path: path.relative(dir, file), bytes: readFileSync(file) };
    });
}
