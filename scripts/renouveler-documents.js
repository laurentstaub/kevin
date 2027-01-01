import { rotation, cachePdf, redirectionPdf } from '../src/rotation-documents.js';
import { repliEma } from '../src/amgevita.js';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createPool } from '../src/db.js';
import { safeDocumentUrl } from '../src/sanitize.js';
import { extrairePaire, decouperHtml, decouperPdf, empreinte } from '../src/renouvellement.js';
import { candidats, aChanger, publier, restaurer, signalerEchec } from '../src/publication-documents.js';

const { values } = parseArgs({ options: {
  appliquer: { type: 'boolean' }, local: { type: 'boolean' }, restaurer: { type: 'boolean' },
  cis: { type: 'string' }, limite: { type: 'string', default: '1100' },
} });
const codes = values.cis?.split(',');
const limite = Number(values.limite);
if (codes?.some(code => !/^\d{8}$/.test(code)) || !Number.isInteger(limite) || limite < 1
  || (values.restaurer && (!values.appliquer || !codes))) throw new Error('Options de renouvellement invalides');

const bases = [];
if (!values.local) {
  const adresse = app => execFileSync('heroku', ['config:get', 'DATABASE_URL', '-a', app],
    { encoding: 'utf8', timeout: 30000 }).trim();
  const url = adresse('medipile');
  if (!/^postgres(ql)?:\/\//.test(url) || url !== adresse('dispomed')) throw new Error('Base partagée non confirmée');
  bases.push(createPool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 2, statement_timeout: 30000 }));
}
bases.push(createPool({ connectionString: 'postgres://localhost:5432/incidents_json', ssl: false, max: 2, statement_timeout: 30000 }));

async function lire(url, pdf = false) {
  const signal = AbortSignal.timeout(pdf ? 90000 : 30000);
  let res = await fetch(url, { signal, redirect: pdf ? 'manual' : 'error' });
  if (pdf && [301, 302, 307, 308].includes(res.status)) {
    await res.body?.cancel();
    const cible = redirectionPdf(url, res.headers.get('location'));
    res = await fetch(cible, { signal, redirect: 'error' });
  }
  if (!res.ok) throw new Error('HTTP ' + res.status);
  if (!pdf) return res.text();
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.subarray(0, 4).equals(Buffer.from('%PDF'))) throw new Error('PDF absent');
  return buffer;
}

async function recevoir({ cis, nom, source }) {
  const url = 'https://base-donnees-publique.medicaments.gouv.fr/medicament/' + cis + '/extrait';
  const page = await lire(url);
  if (source === 'bdpm_html') return { url, paire: decouperHtml(extrairePaire(page, nom)) };
  if (source !== 'bdpm_pdf') throw new Error('Source inconnue');
  const lien = [...page.matchAll(/https?:\/\/[^\s"'<>]+?\.pdf/gi)].map(item => safeDocumentUrl(item[0]))
    .find(item => item?.startsWith('https://')) ?? safeDocumentUrl(repliEma(cis, page));
  if (!lien) throw new Error('Lien PDF absent');
  const { texte, hash } = await pdfDuLot.lire(lien);
  return { url: lien, paire: decouperPdf(texte, nom, hash) };
}

const pdfDuLot = cachePdf(lien => lire(lien, true), pdf => {
  const texte = execFileSync('pdftotext', ['-layout','-nodiag','-enc','UTF-8','-','-'],
    { input: pdf, encoding: 'utf8', timeout: 60000, maxBuffer: 32000000 });
  return { texte, hash: empreinte(pdf) };
});

async function differences(db, cis, paire) {
  const { rows } = await db.query(`SELECT document_type,numero,texte FROM docs.rcp_sections
    WHERE code_cis=$1 AND document_type IN ('rcp','notice') ORDER BY position`, [cis]);
  for (const [type, doc] of Object.entries(paire)) {
    const avant = new Map(rows.filter(row => row.document_type === type).map(row => [row.numero,row.texte]));
    const apres = new Map(doc.sections.map(row => [row.numero,row.texte]));
    const ecarts = [...new Set([...avant.keys(), ...apres.keys()])].filter(num => avant.get(num) !== apres.get(num));
    console.log(cis, type, doc.revision ?? 'PDF', ecarts.map(num =>
      (!avant.has(num) ? '+' : !apres.has(num) ? '-' : '~') + num).join(' ') || 'texte identique');
  }
}

async function traiter() {
  const listes = [];
  for (const db of bases) {
    if (values.appliquer) await db.query(await readFile(new URL('../sql/suivi-documents.sql', import.meta.url), 'utf8'));
    const rows = await candidats(db, codes);
    listes.push(new Map(rows.map(row => [row.cis,row])));
  }
  const { total, lot } = rotation(listes, codes, limite);
  const pdf = lot.filter(item => item.cibles[0]?.source === 'bdpm_pdf').length;
  console.log(values.appliquer ? 'Publication' : 'Simulation', total, 'à traiter, lot de', lot.length, 'dont', pdf, 'PDF');
  const fin = Date.now() + 50 * 60000;
  let echecs = 0, verifies = 0, remplaces = 0;
  for (const { cis, cibles } of lot) {
    if (Date.now() >= fin) break;
    try {
      const cible = cibles[0];
      if (cibles.some(row => !row || row.nom !== cible.nom || row.source !== cible.source)) {
        throw new Error('Dossier absent ou divergent');
      }
      if (values.restaurer) {
        for (const [index, db] of bases.entries()) await restaurer(db, cibles[index]);
        console.log(cis, 'restauré');
        continue;
      }
      await pause(cible.source === 'bdpm_pdf' ? 1000 : 500);
      const { paire, url } = await recevoir(cible);
      if (!values.appliquer) await differences(bases[0], cis, paire);
      else {
        for (const [index, db] of bases.entries()) await publier(db, cibles[index], paire, url);
      }
      if (cibles.some(row => aChanger(row, paire))) remplaces++;
      verifies++;
      if (codes || verifies % 25 === 0) console.log(cis, verifies, 'vérifiés,', remplaces, 'changés');
    } catch (err) {
      echecs++;
      console.error(cis, err.message);
      if (values.restaurer) throw err;
      if (values.appliquer) {
        for (const db of bases) await signalerEchec(db, cis, err.message);
      }
      if (/^HTTP (429|503)/.test(err.message) || err.code || echecs >= 10 && echecs > verifies) {
        throw new Error('Lot interrompu, contrôle requis', { cause: err });
      }
    }
  }
  console.log({ verifies, remplaces, echecs, enAttente: total - verifies, pdf: pdfDuLot.stats });
  if (echecs) process.exitCode = 1;
}

const verrous = [];
try {
  for (const db of bases) {
    const client = await db.connect();
    verrous.push(client);
    const { rows: [etat] } = await client.query("SELECT pg_try_advisory_lock(hashtext('medipile.renouvellement')) AS libre");
    if (!etat.libre) throw new Error('Renouvellement déjà en cours');
  }
  await traiter();
} finally {
  for (const client of verrous) client.release(true);
  for (const db of bases) await db.end();
}
