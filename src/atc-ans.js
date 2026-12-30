// Les codes CIS restent du ressort de Medic’AM et des RCP. Ici, seule la
// terminologie française de l'ANS peut compléter une classe déjà identifiée.
const URL_ATC = 'https://smt.esante.gouv.fr/fhir/CodeSystem/terminologie-atc?_format=json';
const LONGUEURS = [0, 1, 3, 4, 5, 7];

export async function telechargerAtc() {
  const reponse = await fetch(URL_ATC, {
    headers: { Accept: 'application/fhir+json' }, redirect: 'error', signal: AbortSignal.timeout(60000),
  });
  if (!reponse.ok) throw new Error('ATC ANS HTTP ' + reponse.status);
  return reponse.text();
}

export function lireAtc(source) {
  const { resourceType, url, status, content, version, meta, count, concept } = source;
  if (resourceType !== 'CodeSystem' || url !== 'https://smt.esante.gouv.fr/terminologie-atc'
    || content !== 'complete' || status !== 'active' || !/^\d{4}-\d{2}$/.test(version)
    || !/^\d+$/.test(meta?.versionId) || !Array.isArray(concept) || count !== concept.length || count < 7000) {
    throw new Error('Terminologie ATC ANS incomplète ou format inconnu');
  }
  const classes = new Map();
  const vus = new Set();
  for (const { code, display, property = [] } of concept) {
    if (vus.has(code)) throw new Error('Code ATC en double : ' + code);
    vus.add(code);
    const valeurs = (cle) => property.filter(item => item.code === cle);
    const statut = valeurs('status');
    const niveau = valeurs('type');
    const parents = valeurs('parent');
    if (statut.length !== 1 || statut[0].valueString !== 'active'
      || niveau.length !== 1 || parents.length !== 1 || !display?.trim() || display === code
      || display.length > 200 || !/^[ABCDGHJLMNPRSV](?:\d{2}(?:[A-Z](?:[A-Z](?:\d{2})?)?)?)?$/.test(code)) continue;
    const rang = LONGUEURS.indexOf(code.length);
    const parent = code.slice(0, LONGUEURS[rang - 1]) || null;
    if (niveau[0].valueString !== String(rang) || parents[0].valueCode !== (parent ?? 'ATC')) continue;
    classes.set(code, { niveau: rang, parent, libelle: display });
  }
  // Vérifier aussi la langue du champ display avant toute écriture.
  if (classes.size < 6800 || classes.get('N')?.libelle.toLowerCase() !== 'système nerveux'
    || classes.get('N01BB01')?.libelle.toLowerCase() !== 'bupivacaïne') {
    throw new Error('Couverture ou langue ATC ANS inattendue');
  }
  return { version, revision: Number(meta.versionId), classes };
}

export async function derniereEditionAtc(db) {
  const { rows: [table] } = await db.query("SELECT to_regclass('ref.atc_ans') AS journal");
  if (!table.journal) return null;
  const { rows } = await db.query('SELECT version, revision FROM ref.atc_ans ORDER BY id DESC LIMIT 1');
  return rows[0] ?? null;
}

// Transaction ouverte par l'appelant. Conserver les anciens libellés, même
// s'ils diffèrent de l'édition courante, et ne jamais réaffecter un CIS ici.
export async function completerAtc(db, edition, appliquer, attendus) {
  const { version, revision, classes } = edition;
  const avant = await derniereEditionAtc(db);
  if (avant && (avant.version > version || avant.revision > revision)) {
    throw new Error('Recul de la version ATC ANS');
  }
  const nouvelle = avant?.version !== version || avant?.revision !== revision;
  const { rows } = await db.query(`
    SELECT atc_code AS code, atc_level AS niveau, parent_atc_code AS parent, atc_label AS ancien
    FROM ref.atc_classification
    WHERE atc_label = atc_code OR nullif(btrim(atc_label), '') IS NULL
    ORDER BY atc_code`);
  const corrections = [];
  const absents = [];
  for (const { code, niveau, parent, ancien } of rows) {
    const entree = classes.get(code);
    if (!entree || entree.niveau !== niveau || entree.parent !== parent) absents.push(code);
    else corrections.push({ code, ancien, libelle: entree.libelle });
  }
  if (attendus !== undefined && corrections.length !== attendus) throw new Error('Nombre de corrections ATC inattendu');
  if (appliquer && (nouvelle || corrections.length)) {
    if (corrections.length) {
      const resultat = await db.query(`
        UPDATE ref.atc_classification AS cible SET atc_label = ligne.libelle
        FROM jsonb_to_recordset($1) AS ligne(code text, ancien text, libelle text)
        WHERE cible.atc_code = ligne.code AND cible.atc_label IS NOT DISTINCT FROM ligne.ancien`,
      [JSON.stringify(corrections)]);
      if (resultat.rowCount !== corrections.length) throw new Error('Correction ATC incomplète');
    }
    await db.query(`CREATE TABLE IF NOT EXISTS ref.atc_ans (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      importe_le timestamptz NOT NULL DEFAULT now(),
      version text NOT NULL, revision integer NOT NULL, corrections jsonb NOT NULL)`);
    await db.query('INSERT INTO ref.atc_ans(version, revision, corrections) VALUES ($1, $2, $3)',
      [version, revision, JSON.stringify(corrections)]);
  }
  return { nouvelle, nombre: corrections.length, absents };
}
