// Relay Max: the Studio, the one screen that runs a show (docs/relay-pro/ONE-SCREEN.md). It is the
// full Switcher (the page at /obs/, in a frame: components/desk/DeskSwitcher.tsx) with Relay's own
// controls around it: one slim bar over it (the show's state, Test mode, Go live, Record) and a dock
// beside it (overlays, chat, where the show goes, the cameras: DeskDock.tsx). The page is as high as
// the window and never scrolls.
//
// The other view, "Simple view", is Relay's own: Preview, Program, the scenes, what is in them and
// the sound, for someone who only runs the show, and on a phone, where the full Switcher has no room.
// There the screens stay on top and the rest are tabs under them; a tab that is not chosen is
// hidden, not taken away: the chat keeps its place and what was typed.
//
// Never reached in Relay Pro, which keeps its dashboard.

import { useEffect, useState } from 'react';
import type { ServerObsStatus } from '@shared/server-obs';
import type { SessionState } from '@shared/types';
import { SWITCHER } from '@shared/words';
import { api } from '../api';
import { Button } from '../components/Button';
import { AddToScene, type AddTab } from '../components/desk/AddToScene';
import { DeskDock } from '../components/desk/DeskDock';
import { DeskItems, DeskScenes } from '../components/desk/DeskScenes';
import { DeskScreens } from '../components/desk/DeskScreens';
import { DeskSide } from '../components/desk/DeskSide';
import { DeskSound } from '../components/desk/DeskSound';
import { DeskSwitcher } from '../components/desk/DeskSwitcher';
import { DeskVideoNotice } from '../components/desk/DeskVideoNotice';
import { useDesk, type Desk } from '../components/desk/use-desk';
import { IssuesStrip } from '../components/Issues';
import { restartServerObs, useFedStatus, useProfileName } from '../components/ServerObsCard';
import { panelId, tabId, Tabs } from '../components/Tabs';
import { cx } from '../components/utils';
import { useAuth } from '../state/auth';
import { DOCK_OPEN_FROM_PX, DOCK_WIDTH, useDeskPrefs, type DeskView } from '../state/desk-view';
import { useLiveActions, useOpenIssues, useSession } from '../state/live';
import { useProfileContext, useProfileId } from '../state/profile';
import { refreshServerObs, SERVER_OBS_POLL_MS, useServerObs } from '../state/server-obs';
import { StatusCard } from './DashboardPage';
import { switcherWait } from './SwitcherPage';
import '../components/desk/desk.css';

const PHONE = '(max-width: 759.98px)';
const ROOM_FOR_DOCK = `(min-width: ${DOCK_OPEN_FROM_PX}px)`;
export type DeskTab = 'scenes' | 'sound' | 'side';
const TABS: readonly { id: DeskTab; label: string }[] = [
  { id: 'scenes', label: 'Scenes' },
  { id: 'sound', label: 'Sound' },
  { id: 'side', label: 'Overlays, chat' },
];

function useMedia(media: string): boolean {
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(media).matches;
  const [matches, setMatches] = useState(read);
  useEffect(() => {
    const query = window.matchMedia(media);
    const update = () => setMatches(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, [media]);
  return matches;
}

export default function StudioDeskPage() {
  const session = useSession();
  const { seedSession } = useLiveActions();
  const { isAdmin } = useAuth();
  const profileId = useProfileId();
  const issues = useOpenIssues();
  const snap = useServerObs();
  const wait = switcherWait(snap);
  const phone = useMedia(PHONE);
  const roomForDock = useMedia(ROOM_FOR_DOCK);
  const [prefs, setPrefs] = useDeskPrefs();
  const view: DeskView = phone ? (prefs.phoneView ?? 'simple') : (prefs.view ?? 'full');
  const simple = view === 'simple';
  // The full Switcher reads its scenes itself.
  const desk = useDesk(simple && wait === 'back');
  const fedStatus = useFedStatus(snap.data?.enabled ? (snap.data.profileId ?? null) : null);

  // As on the dashboard: the session over REST until the socket has said it.
  const hasSession = session !== null;
  useEffect(() => {
    if (!hasSession) api.session(profileId).then(seedSession, () => undefined);
  }, [seedSession]);
  // The shared status is not read again once it says off (nothing else needs it then); this page
  // waits for exactly that to change.
  useEffect(() => {
    if (wait !== 'off') return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void refreshServerObs();
    }, SERVER_OBS_POLL_MS);
    return () => clearInterval(timer);
  }, [wait]);

  // The scenes can't be read: the reason may be video itself, whose state is otherwise up to 5 s old.
  useEffect(() => {
    if (desk.error) void refreshServerObs();
  }, [desk.error]);

  const works = wait === 'back' && (!simple || desk.state !== null);
  const notice = works ? null : <DeskVideoNotice wait={wait} snap={snap} error={desk.error} isAdmin={isAdmin} fedStatus={fedStatus} onRestart={() => void restartServerObs()} />;
  return (
    <div className={cx('desk', phone ? 'is-phone' : 'is-wide', simple ? 'is-simple' : 'is-full')} data-testid="studio-desk" data-view={view}>
      <h1 className="sr-only">Studio</h1>
      <div className="desk-bar">
        <StatusCard session={session} bar />
        <DeskViewSwitch view={view} onView={(v) => setPrefs(phone ? { phoneView: v } : { view: v })} />
      </div>
      <div className="desk-notes">
        <OtherProfile video={snap.data} />
        <IssuesStrip issues={issues} compact />
      </div>
      <div className="desk-room">
        <div className="desk-work">
          {simple ? <DeskColumns desk={desk} phone={phone} session={session} fed={snap.data?.enabled === true && snap.data.profileId === profileId} profileId={profileId} notice={notice} /> : (notice ?? <DeskSwitcher />)}
        </div>
        {!phone && <DeskDock open={prefs.dockOpen ?? roomForDock} width={prefs.dockWidth ?? DOCK_WIDTH.start} onOpen={(dockOpen) => setPrefs({ dockOpen })} onWidth={(dockWidth) => setPrefs({ dockWidth })} />}
      </div>
    </div>
  );
}

/** The two ways to work here. */
export function DeskViewSwitch({ view, onView }: { view: DeskView; onView: (view: DeskView) => void }) {
  return (
    <div className="desk-views" role="group" aria-label="View">
      <button type="button" aria-pressed={view === 'full'} title={`The ${SWITCHER} with everything it can do`} onClick={() => onView('full')}>
        Full {SWITCHER}
      </button>
      <button type="button" aria-pressed={view === 'simple'} title="Preview, Program, scenes and sound" onClick={() => onView('simple')}>
        Simple view
      </button>
    </div>
  );
}

/** Go live, the chat and the destinations are the profile's on screen; the picture is that of the one the Switcher feeds. */
function OtherProfile({ video }: { video: ServerObsStatus | null }) {
  const { profileId, current, select } = useProfileContext();
  const nameOf = useProfileName();
  const fed = video?.enabled ? video.profileId : null;
  if (!fed || fed === profileId) return null;
  const name = nameOf(fed);
  return (
    <div className="alert alert-warn row-between" role="status">
      <span>
        These scenes are the picture of {name ? `"${name}"` : 'another profile'}. Go live, the chat and the destinations here are those of {current ? `"${current.name}"` : 'the profile you chose'}.
      </span>
      {name && (
        <Button size="sm" onClick={() => select(fed)}>
          Show {name}
        </Button>
      )}
    </div>
  );
}

export interface DeskColumnsProps {
  desk: Desk;
  phone: boolean;
  session: SessionState | null;
  /** The profile on screen is the one the Switcher feeds. */
  fed: boolean;
  profileId: string;
  /** In place of the scenes, the screens and the sound while video can't be worked. */
  notice: React.ReactNode;
}

/** The simple view: the two screens with the docks in a row under them, or on a phone tabs. */
export function DeskColumns({ desk, phone, session, fed, profileId, notice }: DeskColumnsProps) {
  const [tab, setTab] = useState<DeskTab>('scenes');
  const [adding, setAdding] = useState<AddTab | null>(null);
  const { state } = desk;
  const scene = state?.scenes.find((s) => s.id === state.preview) ?? null;
  const landscape = session?.feeds.find((f) => f.feed === 'landscape');
  /** What a column is on this screen: one of the tabs' panels, or a part of the page. */
  const panel = (id: DeskTab, label: string) => (phone ? { id: panelId('desk', id), role: 'tabpanel', 'aria-labelledby': tabId('desk', id), hidden: tab !== id } : { id: panelId('desk', id), role: 'group', 'aria-label': label });
  const works = notice === null && state !== null;
  return (
    <>
      <div className="desk-columns">
        <div className="desk-screens-area">
          {works ? <DeskScreens desk={desk} state={state} live={fed && landscape ? { profileId, feed: landscape } : null} onAddCamera={() => setAdding('camera')} /> : notice}
          {works && desk.error && (
            <p className="alert alert-warn small" role="status">
              {desk.error} Trying again.
            </p>
          )}
        </div>
        {phone && <Tabs className="desk-tabs" tabs={works ? TABS : TABS.filter((t) => t.id === 'side')} value={works ? tab : 'side'} onChange={(t) => setTab(t as DeskTab)} idPrefix="desk" aria-label="Studio" />}
        {works && (
          <div className="desk-left" {...panel('scenes', 'Scenes')}>
            <DeskScenes desk={desk} state={state} />
            <DeskItems desk={desk} state={state} onAdd={setAdding} />
          </div>
        )}
        {works && (
          <div className="desk-sound-area desk-panel" {...panel('sound', 'Sound')}>
            <DeskSound desk={desk} state={state} />
          </div>
        )}
        {/* On a wide window it is the dock beside this view. */}
        {phone && (
          <div className="desk-right" {...panel('side', 'Overlays, chat, destinations and cameras')} {...(!works ? { hidden: false } : {})}>
            <DeskSide />
          </div>
        )}
      </div>
      <AddToScene desk={desk} scene={works ? scene : null} onAir={!!state && state.preview === state.program && !state.changesWait} tab={adding} onTab={setAdding} onClose={() => setAdding(null)} />
    </>
  );
}
