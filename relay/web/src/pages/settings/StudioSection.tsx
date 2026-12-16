import { STUDIO_SETTINGS_LINKS, STUDIO_SETTINGS_TITLE } from '@shared/shell';
import { buttonClass } from '../../components/Button';

/**
 * "Overlays and shows" on the Settings page (Relay Pro §9, one interface): the Studio's own
 * Settings and Connections pages are not items of the menu, they are reached from here (full page
 * loads; on them the menu marks Settings). Shown while the Studio is on.
 */
export function StudioSettingsSection() {
  return (
    <section className="settings-studio" aria-labelledby="settings-studio-title">
      <div className="settings-studio-text">
        <h2 id="settings-studio-title">{STUDIO_SETTINGS_TITLE}</h2>
        <p className="muted small">Overlays, templates and shows keep their own settings, and the connections that feed them.</p>
      </div>
      <div className="row">
        {STUDIO_SETTINGS_LINKS.map((link) => (
          <a key={link.id} href={link.href} className={buttonClass('secondary', 'sm')} title={link.help}>
            {link.label}
          </a>
        ))}
      </div>
    </section>
  );
}
