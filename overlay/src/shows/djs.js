// Saved DJs: names kept ahead of any lineup, each with the logo shown in place of the name.
//
//   store collection "djs"   one record per DJ (id dj_…): { name, logo?, actor, createdAt }
//
// A lineup is offered them first (GET /acts, timeline.js), and picking one brings its logo. A slot
// keeps its own copy of the name and logo: changing or deleting a saved DJ changes no lineup, so
// nothing on air moves. One record per name, letter case and spacing aside (actName).
import { newId } from '../ids.js';
import { LOGO, LOGO_CHARS, ShowError } from './registry.js';

export const DJ_LIMIT = 500;
const NAME_CHARS = 80; // a slot's name (registry.js cleanLineup)

// A name as names are told apart: letter case and spacing aside.
export const actName = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();

export function createDjs({ store, now = Date.now }) {
  const view = (doc) => ({ id: doc.id, rev: doc.rev, name: doc.data.name, ...(doc.data.logo ? { logo: doc.data.logo } : {}) });
  const docs = () => store.list('djs', { limit: 1000 });

  function find(id) {
    const doc = typeof id === 'string' ? store.get('djs', id) : undefined;
    if (!doc) throw new ShowError(`There is no saved DJ "${id}".`, 'not-found', 404);
    return doc;
  }

  function cleanName(value, except) {
    const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > NAME_CHARS) throw new ShowError(`"name" is required: text, at most ${NAME_CHARS} characters.`, 'invalid');
    const twin = docs().find((d) => d.id !== except && actName(d.data.name) === actName(name));
    if (twin) throw new ShowError(`"${twin.data.name}" is already saved.`, 'exists', 409);
    return name;
  }

  // null or "" takes the logo off.
  function cleanLogo(value) {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string' || value.length > LOGO_CHARS || !LOGO.test(value)) throw new ShowError(`"logo" must be uploaded media (/media/…) or an https URL, at most ${LOGO_CHARS} characters.`, 'invalid');
    return value;
  }

  return {
    // By name.
    list: () => docs().map(view).sort((a, b) => (actName(a.name) < actName(b.name) ? -1 : 1)),
    get: (id) => view(find(id)),
    add({ name, logo } = {}, { actor } = {}) {
      if (docs().length >= DJ_LIMIT) throw new ShowError(`At most ${DJ_LIMIT} DJs can be saved: delete one first.`, 'limit');
      const data = { name: cleanName(name), logo: cleanLogo(logo), actor, createdAt: new Date(now()).toISOString() };
      return view(store.put('djs', newId('dj'), data, { ifRev: 0 }));
    },
    update(id, patch, { ifRev } = {}) {
      const doc = find(id);
      const data = { ...doc.data };
      if (patch.name !== undefined) data.name = cleanName(patch.name, doc.id);
      if (patch.logo !== undefined) data.logo = cleanLogo(patch.logo);
      return view(store.put('djs', doc.id, data, { ifRev: ifRev ?? doc.rev }));
    },
    remove(id) {
      const doc = find(id);
      store.delete('djs', doc.id);
      return { removed: doc.id };
    },
  };
}
