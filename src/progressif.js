import { createGzip, constants } from 'node:zlib';

// res.send compresse un corps complet. Ici il faut vider le tampon gzip
// dès la fin des produits, en gardant un seul flux pour la page entière.
export async function envoyerParParties(req, res, debut, suite) {
  res.type('html');
  res.vary('Accept-Encoding');
  const gzip = req.get('accept-encoding') && req.acceptsEncodings('gzip', 'identity') === 'gzip';
  const sortie = gzip ? createGzip({ flush: constants.Z_SYNC_FLUSH }) : res;
  if (gzip) {
    res.set('Content-Encoding', 'gzip');
    sortie.on('error', () => res.destroy());
    res.once('close', () => sortie.destroy());
    sortie.pipe(res);
  }
  sortie.write(debut);
  const fin = await suite();
  if (!res.destroyed) sortie.end(fin);
}
