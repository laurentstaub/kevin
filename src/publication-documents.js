// Ce module n'ouvre aucune connexion réseau vers les sources documentaires.
// Le téléchargement et le découpage sont terminés avant la transaction.
const TYPES = "('rcp','notice')";
const PORTEURS = "('rcp','notice','rcp_notice')";

export async function candidats(db, codes) {
  const { rows: [schema] } = await db.query("SELECT to_regclass('docs.suivi_documents') AS suivi");
  const { rows } = await db.query(`
    SELECT m.code_cis AS cis, m.denomination_medicament AS nom, p.source, p.parsed_at,
      p.source_hash AS rcp, n.source_hash AS notice,
      p.parser_version AS version, n.parser_version AS version_notice,
      ${schema.suivi ? 's.verifie_le, s.tentative, s.erreur, s.empreintes' : 'NULL AS verifie_le, NULL AS tentative, NULL AS erreur'}
    FROM dbpm.cis_bdpm m
    JOIN docs.document_parse p ON p.code_cis=m.code_cis AND p.document_type='rcp'
    LEFT JOIN docs.document_parse n ON n.code_cis=m.code_cis AND n.document_type='notice'
    ${schema.suivi ? 'LEFT JOIN docs.suivi_documents s ON s.code_cis=m.code_cis' : ''}
    WHERE m.etat_commercialisation='Commercialisée'
    AND ($1::text[] IS NULL OR m.code_cis=ANY($1))
    AND p.statut IN ('ok','partiel')
    ORDER BY m.code_cis`, [codes]);
  return rows;
}

export async function signalerEchec(db, cis, motif) {
  await db.query(`INSERT INTO docs.suivi_documents(code_cis, erreur) VALUES ($1,$2)
    ON CONFLICT(code_cis) DO UPDATE SET tentative=now(), erreur=excluded.erreur`, [cis, motif.slice(0, 300)]);
}

const empreintes = paire => ({ rcp: paire.rcp.hash, notice: paire.notice.hash });
const memes = (a, b) => a.rcp === b.rcp && a.notice === b.notice;

async function transaction(db, cible, action) {
  const client = await db.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await client.query("SET LOCAL lock_timeout='3s'");
    const { rows } = await client.query(`SELECT p.document_type, p.source_hash, p.source
      FROM docs.document_parse p JOIN dbpm.cis_bdpm m USING(code_cis)
      WHERE p.code_cis=$1 AND m.denomination_medicament=$2 AND p.document_type IN ${TYPES}
      FOR UPDATE OF p`, [cible.cis, cible.nom]);
    const courant = Object.fromEntries(rows.map(row => [row.document_type, row.source_hash]));
    if (!courant.rcp || !memes(courant, { ...cible, notice: cible.notice ?? undefined })
      || rows.some(row => row.source !== cible.source)) throw new Error('Dossier modifié ou sources mixtes');
    const bruts = await client.query(`SELECT document_type FROM dbpm.cis_documents
      WHERE code_cis=$1 AND document_type IN ${PORTEURS} FOR UPDATE`, [cible.cis]);
    const pdf = cible.source === 'bdpm_pdf';
    if (!bruts.rowCount || bruts.rows.some(row => (row.document_type === 'rcp_notice') !== pdf)) {
      throw new Error('Document brut absent ou sources mixtes');
    }
    await action(client, courant);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export function aChanger(cible, paire) {
  return !memes(cible, empreintes(paire)) || cible.version !== paire.rcp.version
    || cible.version_notice !== paire.notice.version;
}

// Omlyclo et Remsima : un ancien découpage avait absorbé les autres
// présentations dans la rubrique 10. À PDF identique, mesurer le RCP
// retrouvé, seulement si le titre complet introduit un autre plan.
export function longueurRcpInclus(ancien, titre) {
  if (!titre || !ancien) return null;
  const debut = '1. DÉ NOMINATION DU MÉ DICAMENT ';
  const index = ancien.indexOf(debut + titre + ' 2. COMPOSITION QUALITATIVE ET QUANTITATIVE');
  if (index < 0) return null;
  const fin = ancien.indexOf(debut, index + debut.length);
  const bloc = ancien.slice(index, fin < 0 ? undefined : fin);
  return bloc.includes('4.2') && bloc.includes('6.1') && bloc.includes('10. ') ? bloc.length : null;
}

export async function publier(db, cible, paire, url) {
  const { cis, source } = cible;
  const hashes = JSON.stringify(empreintes(paire));
  const revisions = JSON.stringify({ rcp: paire.rcp.revision, notice: paire.notice.revision });
  await transaction(db, cible, async client => {
    const { rows: [ancien] } = await client.query(`SELECT revisions FROM docs.suivi_documents
      WHERE code_cis=$1`, [cis]);
    for (const [type, doc] of Object.entries(paire)) {
      const date = ancien?.revisions?.[type];
      if (date && (!doc.revision || doc.revision < date)) throw new Error('Recul de la date ANSM');
    }
    if (aChanger(cible, paire)) {
      await client.query(`INSERT INTO docs.repli_documents(code_cis, remplace_par, bruts, analyses, rubriques, suivi)
        SELECT $1,$2,
          (SELECT jsonb_agg(to_jsonb(d)) FROM dbpm.cis_documents d WHERE code_cis=$1 AND document_type IN ${PORTEURS}),
          (SELECT jsonb_agg(to_jsonb(p)) FROM docs.document_parse p WHERE code_cis=$1 AND document_type IN ${TYPES}),
          (SELECT jsonb_agg(to_jsonb(r)-'vecteur') FROM docs.rcp_sections r WHERE code_cis=$1 AND document_type IN ${TYPES}),
          (SELECT to_jsonb(s) FROM docs.suivi_documents s WHERE code_cis=$1)
        ON CONFLICT(code_cis) DO UPDATE SET sauvegarde_le=now(), remplace_par=excluded.remplace_par,
          bruts=excluded.bruts, analyses=excluded.analyses, rubriques=excluded.rubriques, suivi=excluded.suivi`, [cis, hashes]);
      const bruts = source === 'bdpm_pdf' ? [['rcp_notice', { html: '' }]] : Object.entries(paire);
      for (const [type, doc] of bruts) {
        await client.query(`INSERT INTO dbpm.cis_documents(code_cis, document_type, html_content, file_path, last_updated)
          VALUES ($1,$2,$3,$4,now()) ON CONFLICT(code_cis, document_type) DO UPDATE
          SET html_content=excluded.html_content, file_path=excluded.file_path, last_updated=now()
          WHERE cis_documents.html_content IS DISTINCT FROM excluded.html_content
             OR cis_documents.file_path IS DISTINCT FROM excluded.file_path OR $2='rcp_notice'`, [cis, type, doc.html, url]);
      }
      for (const [type, doc] of Object.entries(paire)) {
        const lignes = JSON.stringify(doc.sections);
        const { rows: [taille] } = await client.query(`SELECT sum(char_length(
          regexp_replace(texte, '^Redirection vers le haut de page( |$)', ''))) AS avant
          FROM docs.rcp_sections WHERE code_cis=$1 AND document_type=$2`, [cis, type]);
        const apres = doc.sections.reduce((total, ligne) => total + ligne.texte.length, 0);
        let reference = Number(taille.avant);
        if (apres < reference * 0.7 && source === 'bdpm_pdf' && type === 'rcp' && cible.rcp === doc.hash) {
          const { rows } = await client.query(`SELECT texte FROM docs.rcp_sections
            WHERE code_cis=$1 AND document_type='rcp' AND numero='10'`, [cis]);
          const titre = doc.sections.find(item => item.numero === '1')?.texte;
          reference = longueurRcpInclus(rows[0]?.texte, titre) ?? reference;
        }
        if (apres < reference * 0.7) throw new Error(type + ' · texte raccourci de plus de 30 %');
        // Une rubrique critique non vide ne doit pas disparaître silencieusement.
        // Ignorer le seul lien de retour BDPM. Si un chapitre est devenu
        // un titre vide, exiger son texte intégral dans la subdivision créée.
        const pertes = await client.query(`SELECT numero FROM docs.rcp_sections r
          WHERE code_cis=$1 AND document_type=$2 AND btrim(texte) NOT IN ('','Redirection vers le haut de page')
          AND numero ~ '^[1-9][0-9]?([.][0-9]+)?$'
          AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($3) AS n(numero text,texte text)
            WHERE (n.numero=r.numero AND btrim(n.texte)<>'')
               OR (n.numero LIKE r.numero || '.%' AND btrim(n.texte)<>''
                 AND btrim(r.texte)=n.numero || ' ' || btrim(n.texte)))`, [cis, type, lignes]);
        if (pertes.rowCount) throw new Error(type + ' · perte de rubrique ' + pertes.rows.map(row => row.numero).join(', '));
        await client.query('DELETE FROM docs.rcp_sections WHERE code_cis=$1 AND document_type=$2', [cis, type]);
        const ajout = await client.query(`INSERT INTO docs.rcp_sections
          (code_cis,document_type,position,numero,libelle,profondeur,canonical,html,texte,source)
          SELECT $1,$2,position,numero,libelle,profondeur,canonical,html,texte,$4
          FROM jsonb_populate_recordset(NULL::docs.rcp_sections,$3)`, [cis, type, lignes, source]);
        if (!ajout.rowCount || ajout.rowCount !== doc.sections.length) throw new Error('Index incomplet');
        await client.query(`INSERT INTO docs.document_parse
          (code_cis,document_type,source_hash,parser_version,section_count,statut,manquantes,source)
          VALUES ($1,$2,$3,$4,$5,'ok','{}',$6) ON CONFLICT(code_cis,document_type)
          DO UPDATE SET source_hash=excluded.source_hash, parser_version=excluded.parser_version,
          section_count=excluded.section_count, statut='ok', manquantes='{}', parsed_at=now(), source=excluded.source`,
        [cis, type, doc.hash, doc.version, ajout.rowCount, source]);
      }
    }
    await client.query(`INSERT INTO docs.suivi_documents(code_cis,verifie_le,empreintes,revisions)
      VALUES ($1,now(),$2,$3) ON CONFLICT(code_cis) DO UPDATE
      SET tentative=now(),verifie_le=now(),empreintes=excluded.empreintes,revisions=excluded.revisions,erreur=NULL`,
    [cis, hashes, revisions]);
  });
}

export async function restaurer(db, cible) {
  await transaction(db, cible, async (client, courant) => {
    const param = [cible.cis];
    const { rows: [archive] } = await client.query(
      'SELECT remplace_par FROM docs.repli_documents WHERE code_cis=$1 FOR UPDATE', param);
    if (!archive || !memes(archive.remplace_par, courant)) throw new Error('Retour arrière indisponible ou version différente');
    // La sauvegarde reste en base, y compris les horodatages à la microseconde.
    for (const [table, cle, colonnes, types] of [
      ['dbpm.cis_documents', 'bruts', 'id,code_cis,document_type,html_content,file_path,last_updated', PORTEURS],
      ['docs.document_parse', 'analyses', 'code_cis,document_type,source_hash,parser_version,section_count,statut,manquantes,source,parsed_at', TYPES],
      ['docs.rcp_sections', 'rubriques', 'code_cis,document_type,position,numero,libelle,profondeur,canonical,html,texte,source', TYPES],
    ]) {
      await client.query(`DELETE FROM ${table} WHERE code_cis=$1 AND document_type IN ${types}`, param);
      await client.query(`INSERT INTO ${table} (${colonnes})
        SELECT ${colonnes} FROM jsonb_populate_recordset(NULL::${table},
          (SELECT ${cle} FROM docs.repli_documents WHERE code_cis=$1))`, param);
    }
    await client.query('DELETE FROM docs.suivi_documents WHERE code_cis=$1', param);
    await client.query(`INSERT INTO docs.suivi_documents
      SELECT (jsonb_populate_record(NULL::docs.suivi_documents,suivi)).*
      FROM docs.repli_documents WHERE code_cis=$1 AND suivi IS NOT NULL`, param);
    await client.query('DELETE FROM docs.repli_documents WHERE code_cis=$1', param);
    await signalerEchec(client, cible.cis, 'Retour manuel');
  });
}
