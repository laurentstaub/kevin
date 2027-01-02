/* global document, window */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createApp } from '../../src/app.js';
import { chargerBase } from '../integration/base.js';

const url = process.env.TEST_DATABASE_URL;
describe('Parcours Chrome', { skip: !url && 'TEST_DATABASE_URL absent' }, () => {
  let pool, serveur, navigateur, origine;
  before(async () => {
    pool = new pg.Pool({ connectionString: url });
    await chargerBase(pool);
    serveur = createApp(pool).listen(0, '127.0.0.1');
    await once(serveur, 'listening');
    origine = 'http://127.0.0.1:' + serveur.address().port;
    navigateur = await chromium.launch({ channel: 'chrome' });
  });

  after(async () => {
    await navigateur?.close();
    serveur?.close();
    await pool?.end();
  });

  async function ouvrir(test, options = {}) {
    const page = await navigateur.newPage({ baseURL: origine, ...options });
    page.setDefaultTimeout(8000);
    const erreurs = [];
    page.on('pageerror', err => erreurs.push(err.message));
    test.after(async () => {
      await page.close();
      assert.deepEqual(erreurs, []);
    });
    return page;
  }

  it('recherche par nom, compteur documentaire et filtre du RCP', async test => {
    const page = await ouvrir(test);
    await page.goto('/');
    const recherche = page.locator('.search-input');
    await recherche.fill('aspirine');
    await recherche.press('Enter');
    const compteur = page.locator('#results .filtre-ailleurs .filtre-compte');
    await compteur.waitFor();
    assert.equal(await compteur.innerText(), await page.locator('[data-apercu] .groupe-titre .compte').innerText());
    await page.locator('.resultat-produit a[href^="/product/61111111"]').first().click();
    const filtre = page.locator('#filtre-doc');
    await filtre.fill('aspartam');
    await page.locator('#rcp-7 mark.filtre').first().waitFor();
    await filtre.press('Escape');
    await page.locator('mark.filtre').first().waitFor({ state: 'detached' });
    assert.equal(await filtre.inputValue(), '');
  });

  it('propose le CRAT même sans occurrence et réagit à la saisie et à Échap sur mobile', async test => {
    const page = await ouvrir(test, { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
    const appels = [];
    page.on('request', req => { if (req.url().includes('lecrat.fr')) appels.push(req.url()); });
    await page.goto('/product/61111114');
    const champ = page.locator('#filtre-doc');
    const liens = page.locator('.barre .crat a:visible');
    assert.equal(await liens.count(), 0);
    for (const [texte, id] of [['allaitement', 4167], ['tératogène', 4165]]) {
      await champ.fill(texte);
      await page.locator('.barre .crat a[href$="/' + id + '/"]').waitFor();
      assert.equal(await liens.count(), 1);
      assert.equal(await page.locator('mark.filtre').count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    }
    await champ.press('Escape');
    await page.locator('.barre .crat').waitFor({ state: 'hidden' });
    assert.deepEqual(appels, []);
  });

  it('ouvre une rubrique imbriquée sur écran étroit', async test => {
    const page = await ouvrir(test, { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
    await page.goto('/product/61111111');
    const plan = page.locator('select.sommaire-rcp');
    await plan.selectOption('rcp-5');
    await page.locator('#rcp-5 > .rubrique-corps').waitFor();
    assert.match(await page.locator('#rcp-5').innerText(), /Anticoagulants oraux/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  });

  it('affiche les produits et les occurrences sans JavaScript', async test => {
    const page = await ouvrir(test, { javaScriptEnabled: false });
    await page.goto('/search?q=aspirine');
    await page.locator('.resultat-produit').first().waitFor();
    await page.locator('[data-apercu] .trouvaille').first().waitFor();
  });
});
