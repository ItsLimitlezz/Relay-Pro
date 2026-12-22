// Saved DJs (Shows → Saved DJs): names kept ahead of any lineup, each with the logo shown in place
// of the name (src/shows/djs.js). The list (GET /api/v1/djs), and one dialog to add or edit: the
// name, and a logo picked from the images in Media or uploaded there and then. A lineup and Acts
// tonight offer them as a name is typed, and the logo comes with the name.
import * as api from '../api.js';
import { confirm, EMPTY_ICONS, emptyState, field, formDialog, h, menu, mount, notice, pageHead, run, toast } from '../dom.js';

const ACCEPT = 'image/png,image/webp,image/jpeg,image/avif,image/gif';
const NO_LOGO = 'No logo (the name shows)';

export async function list(view, ctx) {
  ctx.setTitle('Saved DJs');
  const canWrite = ctx.can('timeline:write');
  const canUpload = ctx.can('media:write');
  const canSeeMedia = ctx.can('overlays:read');
  const body = h('div');
  const add = canWrite ? h('button.btn.primary', { type: 'button', onclick: () => run(add, () => edit()) }, 'Add a DJ') : null;
  let djs = await api.all('/api/v1/djs');

  mount(view,
    pageHead('Saved DJs', { crumbs: [{ label: 'Shows', href: '#/shows' }, { label: 'Saved DJs' }], actions: add ? [add] : [] }),
    h('p.muted', 'Names and logos ready to pick in any lineup. Type the name there and the logo comes with it.'),
    canWrite ? null : notice('You can look at the saved DJs; changing them needs an operator or a higher role.'),
    body);

  // dj: the one to edit, or none for a new one. Its If-Match keeps an edit made elsewhere (H16).
  async function edit(dj) {
    const media = canSeeMedia ? await api.all('/api/v1/media') : [];
    const images = media.filter((m) => m?.status === 'ready' && m.kind === 'image').map((m) => ({ value: m.url, label: m.name || m.url }));
    if (dj?.logo && !images.some((i) => i.value === dj.logo)) images.unshift({ value: dj.logo, label: 'The current logo' });
    const name = h('input', { type: 'text', name: 'name', value: dj?.name || '', maxlength: 80, required: true, autocomplete: 'off', placeholder: 'Eddie Born Ready' });
    const logo = h('select', { name: 'logo' }, h('option', { value: '' }, NO_LOGO), images.map((i) => h('option', { value: i.value }, i.label)));
    logo.value = dj?.logo || '';
    const file = canUpload ? h('input', { type: 'file', name: 'file', accept: ACCEPT }) : null;
    const shown = h('img.thumb.contain', { alt: 'The logo', hidden: true });
    const preview = () => {
      shown.hidden = !logo.value;
      if (logo.value) shown.src = logo.value;
      else shown.removeAttribute('src');
    };
    // Uploaded as soon as it is chosen, so it shows here before saving; it stays in Media whatever
    // is done next, as any upload does.
    let uploading;
    const upload = async (chosen) => {
      const item = await api.post('/api/v1/media', undefined, { raw: chosen, contentType: chosen.type || 'application/octet-stream', query: { name: chosen.name } });
      if (item.kind !== 'image') throw new Error('That file is not an image: choose a PNG or WebP with a transparent background.');
      logo.append(h('option', { value: item.url }, item.name || item.url));
      logo.value = item.url;
      preview();
    };
    file?.addEventListener('change', () => {
      const chosen = file.files?.[0];
      if (!chosen) return;
      uploading = upload(chosen);
      uploading.catch((err) => {
        file.value = '';
        uploading = undefined;
        toast(err);
      });
    });
    logo.addEventListener('change', preview);
    preview();

    const saved = await formDialog({
      title: dj ? `Edit ${dj.name}` : 'Add a DJ',
      body: h('div.stack',
        field('Name', name),
        field('Logo', logo, { hint: images.length || canUpload ? 'Shown on the overlays when this DJ is on.' : 'Upload logos in Media to pick one here.' }),
        file ? field('Or upload one', file, { hint: 'A PNG or WebP with a transparent background looks best.' }) : null,
        shown),
      submitLabel: dj ? 'Save' : 'Add DJ',
      focus: name,
      submit: async () => {
        if (!name.value.trim()) throw Object.assign(new Error('Give the DJ a name.'), { field: name });
        await uploading; // one still going up is waited for
        const next = { name: name.value.trim(), logo: logo.value || null };
        return dj ? api.patch(`/api/v1/djs/${api.seg(dj.id)}`, next, { ifMatch: dj }) : api.post('/api/v1/djs', next);
      },
      onError: async (err, { close }) => {
        if (!dj || (err?.status !== 404 && err?.status !== 412)) return false;
        close();
        toast(err.status === 404 ? `${dj.name} was deleted meanwhile.` : `${dj.name} was changed meanwhile: this is the latest. Make your change again.`, { kind: 'error', ms: 10000 });
        await reload();
        return true;
      },
    });
    if (!saved?.id) return;
    toast(`Saved ${saved.name}`);
    await reload();
  }

  async function remove(dj, more) {
    const yes = await confirm({ title: `Delete ${dj.name}?`, consequence: 'They are no longer saved. Lineups that have them keep the name and logo.', confirmLabel: 'Delete' });
    if (!yes) return;
    await run(more.querySelector('summary'), async () => {
      try {
        await api.del(`/api/v1/djs/${api.seg(dj.id)}`);
      } catch (err) {
        if (err?.status !== 404) throw err; // gone already: as asked
      }
      toast(`Deleted ${dj.name}`);
      await reload();
    });
  }

  function card(dj) {
    const more = canWrite ? menu('⋯', [{ label: 'Delete…', danger: true, onSelect: () => remove(dj, more) }], { buttonClass: 'btn ghost', ariaLabel: `More for ${dj.name}` }) : null;
    const change = canWrite ? h('button.btn', { type: 'button', 'aria-label': `Edit ${dj.name}`, onclick: () => run(change, () => edit(dj)) }, 'Edit') : null;
    return h('section.card.stack',
      dj.logo ? h('img.thumb.contain', { src: dj.logo, alt: '', loading: 'lazy', decoding: 'async' }) : h('div.thumb.icon', h('span.muted', 'No logo')),
      h('h2', dj.name),
      canWrite ? h('div.row', change, more) : null);
  }

  function draw() {
    mount(body, djs.length
      ? h('div.grid', djs.map(card))
      : emptyState({ icon: EMPTY_ICONS.people, title: 'No saved DJs yet', text: 'Save a DJ once, then pick them in any lineup.' }));
  }
  async function reload() {
    djs = await api.all('/api/v1/djs');
    draw();
  }
  draw();
}
