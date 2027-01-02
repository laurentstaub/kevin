// Exécution manuelle uniquement. https://www.lecrat.fr/mentions-legales/
// Seuls les titres et les liens publics servent à construire les renvois.
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { createPool } from '../src/db.js';
import { indexerCrat } from '../src/index-crat.js';

async function catalogue() {
  const titres = [];
  for (let page = 1; ; page++) {
    const url = 'https://www.lecrat.fr/wp-json/wp/v2/search?per_page=100&_fields=title,url&orderby=id&page=' + page;
    const reponse = await fetch(url, { signal: AbortSignal.timeout(20000) });
    const total = Number(reponse.headers.get('x-wp-totalpages'));
    if (!reponse.ok || !total || total > 40) throw Error('Index CRAT indisponible ou pagination inattendue');
    titres.push(...await reponse.json());
    if (page >= total) return titres;
    await pause(2000);
  }
}

const titres = process.argv[2] ? JSON.parse(await readFile(process.argv[2], 'utf8')) : await catalogue();
const pool = createPool();
try {
  const { rows } = await pool.query(`
    SELECT DISTINCT code_substance, denomination_substance
    FROM dbpm.cis_compo_bdpm WHERE nature_composant IN ('SA', 'FT')`);
  const liens = indexerCrat(titres, rows);
  const pilote = liens.find(lien => lien.codes.includes('52476'));
  if (!pilote?.allaitement || !pilote.grossesse || liens.length < 400) throw Error('Couverture CRAT à vérifier');
  const sortie = liens.map(lien => '  ' + JSON.stringify(lien)).join(',\n');
  await writeFile(new URL('../data/crat/liens.json', import.meta.url), '[\n' + sortie + '\n]\n');
  console.log(liens.length, 'intitulés,', liens.flatMap(lien => lien.codes).length, 'codes BDPM');
} finally {
  await pool.end();
}
