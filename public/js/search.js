// Autocomplétion de la barre de recherche, via /api/suggest (borné, léger) :
// taper ne déclenche jamais la recherche complète.

const form = document.querySelector('.search-form');
const input = form?.querySelector('.search-input');
const dropdown = document.getElementById('suggestions');
const list = dropdown?.querySelector('.suggestions-list');
const loading = document.getElementById('loading');

if (form && input && dropdown && list) {
  if (input.closest('.accueil-colle') && !location.hash
    && window.matchMedia('(hover: hover) and (pointer: fine)').matches
    && document.activeElement === document.body) input.focus({ preventScroll: true });

  const MIN_LENGTH = 3;
  let items = [];
  let cursor = -1;
  let controller = null;

  const show = () => {
    dropdown.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };

  const hide = () => {
    dropdown.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    cursor = -1;
    paint();
  };

  const paint = () => {
    if (cursor < 0) input.removeAttribute('aria-activedescendant');
    else input.setAttribute('aria-activedescendant', list.children[cursor].id);
    [...list.children].forEach((el, i) => {
      el.classList.toggle('selected', i === cursor);
      el.setAttribute('aria-selected', String(i === cursor));
    });
  };

  const render = (suggestions) => {
    list.replaceChildren();
    cursor = -1;

    const cleNom = item => item.name.trim().toLocaleLowerCase('fr');
    suggestions.forEach((item, index) => {
      const row = document.createElement('div');
      row.id = 'suggestion-' + index;
      row.className = 'suggestion-item';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      if (item.holder) row.title = item.holder;

      const name = document.createElement('div');
      name.className = 'suggestion-name';
      name.textContent = item.name;

      // Plusieurs CIS peuvent partager une dénomination : marque et titulaire les distinguent.
      if (item.parallel) {
        const marque = document.createElement('span');
        marque.className = 'marque';
        marque.textContent = 'Importation parallèle';
        name.append(marque);
      }
      row.append(name);

      const homonyme = suggestions.some(autre => autre !== item && cleNom(autre) === cleNom(item)
        && autre.holder !== item.holder);
      const detail = [item.substances, homonyme || item.parallel ? item.holder : null].filter(Boolean).join(' · ');
      if (detail) {
        const sub = document.createElement('div');
        sub.className = 'suggestion-active-ingredients';
        sub.textContent = detail;
        row.append(sub);
      }

      // Une suggestion couvre tout un produit, d'où le nombre de présentations.
      const etendue = [
        item.presentations > 1 ? `${item.presentations} présentations` : null,
        item.variants > 0
          ? `${item.variants} importation${item.variants > 1 ? 's' : ''} parallèle${item.variants > 1 ? 's' : ''}`
          : null,
      ].filter(Boolean);

      if (etendue.length > 0) {
        const autres = document.createElement('div');
        autres.className = 'suggestion-variantes';
        autres.textContent = etendue.join(' · ');
        row.append(autres);
      }

      row.addEventListener('click', () => {
        window.location.href = `/product/${item.id}`;
      });
      row.addEventListener('mouseenter', () => {
        cursor = [...list.children].indexOf(row);
        paint();
      });

      list.append(row);
    });

    show();
    dropdown.scrollTop = 0;
  };

  const fetchSuggestions = async (value) => {
    if (value.length < MIN_LENGTH) return hide();

    controller?.abort();
    controller = new AbortController();
    loading.style.display = 'block';

    try {
      const res = await fetch(`/api/suggest?q=${encodeURIComponent(value)}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(res.statusText);

      const data = await res.json();
      if (input.value.trim() !== value || document.activeElement !== input) return;
      items = data.suggestions ?? [];
      items.length > 0 ? render(items) : hide();
    } catch (err) {
      if (err.name !== 'AbortError') hide();
    } finally {
      loading.style.display = 'none';
    }
  };

  const debounce = (fn, wait) => {
    let timer;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), wait);
    };
  };

  const debounced = debounce(fetchSuggestions, 250);

  input.addEventListener('input', (e) => {
    hide();
    debounced(e.target.value.trim());
  });

  input.addEventListener('keydown', (e) => {
    const count = list.children.length;
    if (dropdown.hidden || count === 0) return;

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        cursor = Math.min(cursor + 1, count - 1);
        paint();
        list.children[cursor].scrollIntoView({ block: 'nearest' });
        break;
      case 'ArrowUp':
        e.preventDefault();
        cursor = Math.max(cursor - 1, -1);
        paint();
        list.children[cursor]?.scrollIntoView({ block: 'nearest' });
        break;
      case 'Enter':
        if (cursor >= 0 && items[cursor]) {
          e.preventDefault();
          window.location.href = `/product/${items[cursor].id}`;
        }
        break;
      case 'Tab':
        hide();
        break;
      case 'Escape':
        hide();
        input.blur();
        break;
    }
  });

  document.addEventListener('click', (e) => {
    if (!form.contains(e.target)) hide();
  });

  form.addEventListener('submit', hide);

  // « / » : la recherche, d'où qu'on soit sur la page, sans souris (convention
  // du web). Pas quand on écrit déjà dans un champ, ni avec une touche de
  // modification (⌘F, Ctrl+F restent la recherche du navigateur).
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    e.preventDefault();
    input.focus();
    input.select();
  });
}

// Les produits arrivent avant l'aperçu. Reprendre son compteur dans le
// filtre sans seconde requête. Sans JS, le total reste lisible sur l'aperçu.
const lienDocuments = document.querySelector('#results .filtre-ailleurs');
const compteDocuments = document.querySelector('#results [data-apercu] .groupe-titre .compte');
if (lienDocuments && compteDocuments && !lienDocuments.querySelector('.filtre-compte')) {
  const compteur = document.createElement('span');
  compteur.className = 'filtre-compte';
  compteur.textContent = compteDocuments.textContent;
  lienDocuments.append(compteur);
}
