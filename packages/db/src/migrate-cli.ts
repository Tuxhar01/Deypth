import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrateCommand } from './migrate-command';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

runMigrateCommand(path.join(__dirname, 'migrations')).then((code) => process.exit(code));
