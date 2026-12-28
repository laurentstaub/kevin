import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { ROOT } from '../src/config.js';

const { values } = parseArgs({ options: {
  appliquer: { type: 'boolean', default: false },
  cis: { type: 'string' },
} });
if (values.cis !== undefined && !/^\d{8}(,\d{8})*$/.test(values.cis)) {
  throw new Error('Utiliser --cis suivi de codes à huit chiffres séparés par des virgules.');
}
const cible = values.cis ? ['--cis', values.cis] : [];
const mode = values.appliquer ? [] : ['--dry-run'];
const echecs = [];

function lancer(script, args) {
  console.log(`\n— ${script} ${args.join(' ')}`);
  const execution = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script + '.js'), ...args], {
    cwd: ROOT, stdio: 'inherit',
  });
  if (execution.error) throw execution.error;
  if (execution.signal) throw new Error(`${script} interrompu (${execution.signal})`);
  if (execution.status !== 0) echecs.push(script);
}

// Une collecte partiellement réussie doit quand même être découpée.
// Une cible explicite ne remplace jamais l'ensemble des informations ANSM.
if (!values.cis) lancer('actualiser-ansm', values.appliquer ? ['--appliquer'] : []);
lancer('collect-documents', [...mode, ...cible]);
if (values.appliquer) {
  lancer('build-sections', cible);
  lancer('build-pdf-sections', values.cis ? [...cible, '--renouveler'] : []);
}
if (!values.cis) lancer('check-donnees', []);
if (echecs.length) {
  console.error(`Contrôles ou traitements en échec : ${echecs.join(', ')}`);
  process.exitCode = 1;
}
