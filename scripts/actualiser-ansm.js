import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { ROOT } from '../src/config.js';
import { createPool } from '../src/db.js';
import { lireInfosAnsm, synchroniserInfos } from '../src/infos-ansm.js';

const { values } = parseArgs({ options: {
  appliquer: { type: 'boolean', default: false },
  fichier: { type: 'string' },
} });
const url = 'https://base-donnees-publique.medicaments.gouv.fr/download/CIS_InfoImportantes.txt';
async function telecharger() {
  const reponse = await fetch(url, { signal: AbortSignal.timeout(60000), redirect: 'error' });
  if (!reponse.ok) throw new Error(`BDPM HTTP ${reponse.status}`);
  return reponse.arrayBuffer();
}

const pool = createPool({ statement_timeout: 30000 });
try {
  const octets = Buffer.from(values.fichier ? await readFile(values.fichier) : await telecharger());
  const lignes = lireInfosAnsm(octets);
  if (values.appliquer) {
    const dossier = path.join(process.env.MEDIPILE_CACHE || path.join(ROOT, '.cache'), 'ansm');
    const empreinte = createHash('sha256').update(octets).digest('hex');
    const archive = path.join(dossier, `CIS_InfoImportantes-${empreinte}.txt`);
    await mkdir(dossier, { recursive: true });
    await writeFile(archive, octets);
    console.log(`Source intégrale : ${archive}`);
  }
  const bilan = await synchroniserInfos(pool, lignes, values.appliquer);
  console.log(`BDPM · ${lignes.length} lignes dont ${bilan.ignores} hors catalogue local`);
  console.log(`${bilan.avant} lignes au ${bilan.ancienne} → ${bilan.apres} au ${bilan.recente} · ${bilan.ajouts} nouvelles ou modifiées`);
  if (!bilan.changement) console.log('Table déjà à jour.');
  else if (values.appliquer) console.log('Mise à jour validée, version précédente dans dbpm.cis_infos_importantes__prev.');
  else console.log('Simulation sans écriture permanente. Pour appliquer, ajouter --appliquer.');
} catch (err) {
  console.error(`Import ANSM interrompu : ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
