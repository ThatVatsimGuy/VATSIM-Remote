import fs from 'node:fs';
import path from 'node:path';
export const root = path.resolve(import.meta.dirname, '..');
export const configFile = path.join(root, 'config.json');
export const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
export const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
export const saveConfig = (c) => fs.writeFileSync(configFile, JSON.stringify(c, null, 2) + '\n');
