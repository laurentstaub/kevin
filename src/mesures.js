import { AsyncLocalStorage } from 'node:async_hooks';

// Une requête peut lancer plusieurs lectures simultanées. Ne conserver ni
// paramètres, ni URL, ni valeurs SQL dans le contexte ou la ligne de mesure.
export function instrumenter(app, pool) {
  const contexte = new AsyncLocalStorage();
  app.use((req, res, next) => {
    const debut = performance.now();
    const compte = { sql: 0 };
    res.once('finish', () => {
      console.log('[mesure]', req.method, req.route?.path ?? 'inconnue', res.statusCode,
        Math.round(performance.now() - debut), 'ms', compte.sql, 'appels pool.query');
    });
    contexte.run(compte, next);
  });
  return new Proxy(pool, {
    get(cible, propriete) {
      if (propriete === 'query') return (...args) => {
        const compte = contexte.getStore();
        if (compte) compte.sql++;
        return cible.query(...args);
      };
      const valeur = cible[propriete];
      return typeof valeur === 'function' ? valeur.bind(cible) : valeur;
    },
  });
}
