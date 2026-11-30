// Writes apps/server/config.example.jsonc from the schema in src/config.ts (docs/config-editor.md). Run it after
// changing a setting: `npm run config-example` from the root (or `node src/cli/config-example.ts` in apps/server). A
// test fails while the file is out of date.

import fs from 'node:fs';

import { writeConfigExample } from '../utility/config-editor.ts';

const file = new URL('../../config.example.jsonc', import.meta.url);
fs.writeFileSync(file, writeConfigExample());
console.log(`Wrote ${file.pathname}`);
